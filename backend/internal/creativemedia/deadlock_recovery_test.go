package creativemedia_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

// F-05: A confirmed 40P01 deadlock during upload publication must be retried
// in place and succeed as ready, NEVER landing in permanent publish_failed.
func TestUploadPublishRetriesConfirmedDeadlockInsteadOfPublishFailed(t *testing.T) {
	f := setup(t)
	if _, err := f.db.Exec(`
		CREATE SEQUENCE test_media_publish_attempt;
		CREATE FUNCTION test_media_publish_deadlock_once() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.state = 'ready' AND OLD.state <> 'ready' THEN
				IF nextval('test_media_publish_attempt') = 1 THEN
					RAISE EXCEPTION 'simulated publish deadlock' USING ERRCODE = '40P01';
				END IF;
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_media_publish_deadlock_once BEFORE UPDATE ON creative_uploads
		FOR EACH ROW EXECUTE FUNCTION test_media_publish_deadlock_once();`); err != nil {
		t.Fatal(err)
	}

	png := sample(t, "sample.png")
	got := f.uploadFile(t, f.a, "retry-publish.png", "image/png", "image", png,
		creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "发布死锁重试"}})
	if got.State != "ready" || got.ErrorCode != "" {
		t.Fatalf("upload after publish 40P01: state=%q error=%q", got.State, got.ErrorCode)
	}
	var attempts int
	if err := f.db.QueryRow(`SELECT last_value FROM test_media_publish_attempt`).Scan(&attempts); err != nil || attempts != 2 {
		t.Fatalf("publish attempts=%d err=%v, want 2", attempts, err)
	}
}

// F-05: A confirmed 40P01 deadlock right after CompleteMultipart must retry
// the withEpoch DB transition in place without re-listing/re-completing parts.
func TestUploadCompleteRetriesPostMultipartDeadlockInPlace(t *testing.T) {
	f := setup(t)
	if _, err := f.db.Exec(`
		CREATE SEQUENCE test_media_complete_attempt;
		CREATE FUNCTION test_media_complete_deadlock_once() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.state = 'verifying' AND OLD.state = 'uploading' THEN
				IF nextval('test_media_complete_attempt') = 1 THEN
					RAISE EXCEPTION 'simulated complete deadlock' USING ERRCODE = '40P01';
				END IF;
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_media_complete_deadlock_once BEFORE UPDATE ON creative_uploads
		FOR EACH ROW EXECUTE FUNCTION test_media_complete_deadlock_once();`); err != nil {
		t.Fatal(err)
	}

	png := sample(t, "sample.png")
	got := f.uploadFile(t, f.a, "retry-complete.png", "image/png", "image", png,
		creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "合并后死锁重试"}})
	if got.State != "ready" || got.ErrorCode != "" {
		t.Fatalf("upload after complete 40P01: state=%q error=%q", got.State, got.ErrorCode)
	}
	var attempts int
	if err := f.db.QueryRow(`SELECT last_value FROM test_media_complete_attempt`).Scan(&attempts); err != nil || attempts != 2 {
		t.Fatalf("complete attempts=%d err=%v, want 2", attempts, err)
	}
}

// F-14: When another worker holds a live lease on an upload session, claim must
// return a jobs.DeferredError (snooze) rather than ErrEpoch so River does not
// burn retry attempts while the active worker finishes.
func TestUploadClaimDefersOnLiveLeaseInsteadOfErrEpoch(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	accepted := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{
		FileName: "live-lease.png", Kind: "image", Mime: "image/png", Size: int64(len(png)), Rights: rights(),
		Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "活租约"}},
	})))
	f.drain(t, f.a)
	if _, err := f.db.Exec(`UPDATE creative_uploads SET state='uploading',io_phase='completing',lease_until=now()+interval '2 minutes' WHERE id=$1`, accepted.ID); err != nil {
		t.Fatal(err)
	}

	var workComplete func(context.Context, store.AccountScope, jobs.Request) error
	for _, h := range f.svc.Handlers() {
		if h.Kind == "media.upload_complete" {
			workComplete = h.Work
		}
	}
	raw, _ := json.Marshal(map[string]string{"upload_id": accepted.ID})
	err := workComplete(t.Context(), f.a, jobs.Request{Kind: "media.upload_complete", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw})
	if errors.Is(err, creativemedia.ErrEpoch) {
		t.Fatalf("live lease returned ErrEpoch instead of DeferredError: %v", err)
	}
	var deferred *jobs.DeferredError
	if !errors.As(err, &deferred) || deferred.After <= 0 {
		t.Fatalf("expected positive *jobs.DeferredError, got %T %v", err, err)
	}
}

type signingAdapter struct {
	versionedfs.Adapter
	signedExpires time.Time
}

func (s *signingAdapter) SignVersionRead(_ context.Context, key, version string, expires time.Time) (string, error) {
	s.signedExpires = expires
	return "https://signed.example/" + key + "?v=" + version, nil
}

// F-08: LinkGenerationReference must register its read pin under the shared
// barrier + FOR SHARE blob lock and sign the URL with the exact same expires_at.
func TestLinkGenerationReferenceUnifiedExpiryAndSharedPin(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	got := f.uploadFile(t, f.a, "ref.png", "image/png", "image", png,
		creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "参考图"}})
	if got.State != "ready" {
		t.Fatalf("upload=%+v", got)
	}
	var revID string
	if err := f.db.QueryRow(`SELECT content_revision_id FROM creative_assets WHERE account_id='media-a' LIMIT 1`).Scan(&revID); err != nil {
		t.Fatal(err)
	}

	signing := &signingAdapter{Adapter: f.local}
	svc, err := creativemedia.NewService(f.cfg, signing, creativemedia.NewVerifier(f.cfg), f.key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	var builtRef llmgateway.GenerationReference
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		out, err := svc.GenerationReferencesInTx(t.Context(), tx, []creativemedia.GenerationSource{{RevisionID: revID, Role: "reference"}})
		if err != nil {
			return err
		}
		builtRef = out[0]
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	opener := svc.GenerationReferenceOpenerFor(f.a)
	type linker interface {
		LinkGenerationReference(context.Context, llmgateway.GenerationReference) (string, error)
	}
	link, err := opener.(linker).LinkGenerationReference(t.Context(), builtRef)
	if err != nil || link == "" {
		t.Fatalf("LinkGenerationReference link=%q err=%v", link, err)
	}
	var pinExpires time.Time
	if err := f.db.QueryRow(`SELECT expires_at FROM creative_blob_read_pins WHERE account_id='media-a' ORDER BY created_at DESC LIMIT 1`).Scan(&pinExpires); err != nil {
		t.Fatal(err)
	}
	if !signing.signedExpires.Equal(pinExpires) {
		t.Fatalf("signed expires %v != read pin expires %v", signing.signedExpires, pinExpires)
	}
}
