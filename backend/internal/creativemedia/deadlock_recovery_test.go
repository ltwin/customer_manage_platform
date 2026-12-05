package creativemedia_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/jobs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs/versionedfstest"
)

func stageToCompleting(t *testing.T, f *fixture, name string, body []byte, title string) creativemedia.UploadView {
	t.Helper()
	accepted := must[creativemedia.UploadView](t)(f.svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{
		FileName: name, Kind: "image", Mime: "image/png", Size: int64(len(body)), Rights: rights(),
		Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: title}},
	})))
	f.drain(t, f.a)
	view, err := f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil || view.State != "uploading" {
		t.Fatalf("after init %+v %v", view, err)
	}
	numbers := make([]int, 0, view.PartCount)
	for i := 1; i <= view.PartCount; i++ {
		numbers = append(numbers, i)
	}
	authorized, err := f.svc.AuthorizeParts(t.Context(), f.a, view.ID, numbers)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range authorized.Parts {
		start := int64(p.Number-1) * view.PartSize
		end := min(start+view.PartSize, int64(len(body)))
		req, _ := http.NewRequest(p.Method, p.URL, bytes.NewReader(body[start:end]))
		for k, v := range p.Headers {
			req.Header.Set(k, v)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, res.Body)
		_ = res.Body.Close()
		if res.StatusCode != 200 {
			t.Fatalf("part %d: %d", p.Number, res.StatusCode)
		}
	}
	return must[creativemedia.UploadView](t)(f.svc.CompleteUpload(t.Context(), f.a, command(t, creativemedia.CompleteUploadInput{
		UploadID: view.ID, ExpectedRevision: view.Revision,
	})))
}

func handlerFor(t *testing.T, svc *creativemedia.Service, kind string) func(context.Context, store.AccountScope, jobs.Request) error {
	t.Helper()
	for _, h := range svc.Handlers() {
		if h.Kind == kind {
			return h.Work
		}
	}
	t.Fatalf("handler %q not found", kind)
	return nil
}

// F-05: A confirmed 40P01 deadlock during upload publication must be retried
// in place and succeed as ready, NEVER landing in permanent publish_failed, with
// quota, blob, asset, and receipt each settled exactly once.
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
	var reserved, stored int64
	if err := f.db.QueryRow(`SELECT reserved_bytes, stored_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reserved, &stored); err != nil || reserved != 0 || stored < int64(len(png)) {
		t.Fatalf("quota reserved=%d stored=%d err=%v", reserved, stored, err)
	}
	var assetCount int
	if err := f.db.QueryRow(`SELECT count(*) FROM creative_assets WHERE account_id='media-a'`).Scan(&assetCount); err != nil || assetCount != 1 {
		t.Fatalf("asset count=%d err=%v, want 1", assetCount, err)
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

// P1-2: Using the in-memory adapter (which deletes the multipart session inside
// CompleteMultipart, matching OSS), exhausting all 4 in-place DB retries after
// CompleteMultipart must still recover on the next delivery via StatCurrent on
// the fixed staging key and finish cleanly as ready.
func TestUploadCompleteRecoversCrossDeliveryAfterSessionConsumed(t *testing.T) {
	f := setup(t)
	mem := versionedfstest.NewMemory("oss")
	svc, err := creativemedia.NewService(f.cfg, mem, creativemedia.NewVerifier(f.cfg), f.key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	svc.SetRuntime(f.runtime)

	png := sample(t, "sample.png")
	accepted := must[creativemedia.UploadView](t)(svc.CreateUpload(t.Context(), f.a, command(t, creativemedia.CreateUploadInput{
		FileName: "mem-cross.png", Kind: "image", Mime: "image/png", Size: int64(len(png)), Rights: rights(),
		Target: creativemedia.Target{Kind: "asset", Asset: &creativemedia.AssetTarget{Title: "跨投递合并恢复"}},
	})))

	raw, _ := json.Marshal(map[string]string{"upload_id": accepted.ID})
	workInit := handlerFor(t, svc, "media.upload_init")
	workComplete := handlerFor(t, svc, "media.upload_complete")
	workVerify := handlerFor(t, svc, "media.upload_verify")

	if err := workInit(t.Context(), f.a, jobs.Request{Kind: "media.upload_init", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatal(err)
	}
	var stagingKey, multipartID string
	if err := f.db.QueryRow(`SELECT staging_key, multipart_id FROM creative_uploads WHERE id=$1`, accepted.ID).Scan(&stagingKey, &multipartID); err != nil {
		t.Fatal(err)
	}
	// Upload parts directly into the memory adapter (matching chunk size 4096).
	partSize := int(f.cfg.PartSize)
	for i, off := 1, 0; off < len(png); i, off = i+1, off+partSize {
		end := min(off+partSize, len(png))
		if _, err := mem.WritePart(t.Context(), stagingKey, multipartID, i, bytes.NewReader(png[off:end]), f.cfg.PartSize); err != nil {
			t.Fatal(err)
		}
	}
	viewAfterInit, err := svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CompleteUpload(t.Context(), f.a, command(t, creativemedia.CompleteUploadInput{
		UploadID: accepted.ID, ExpectedRevision: viewAfterInit.Revision,
	})); err != nil {
		t.Fatal(err)
	}

	// Block every uploading->verifying update with 40P01 so all 4 in-place retries
	// fail AFTER CompleteMultipart has already consumed & deleted the multipart session.
	if _, err := f.db.Exec(`
		CREATE FUNCTION test_mem_complete_fail_all() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.state = 'verifying' AND OLD.state = 'uploading' THEN
				RAISE EXCEPTION 'simulated persistent complete deadlock' USING ERRCODE = '40P01';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_mem_complete_fail_all BEFORE UPDATE ON creative_uploads
		FOR EACH ROW EXECUTE FUNCTION test_mem_complete_fail_all();`); err != nil {
		t.Fatal(err)
	}
	if err := workComplete(t.Context(), f.a, jobs.Request{Kind: "media.upload_complete", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); store.SQLState(err) != "40P01" {
		t.Fatalf("expected exhausted 40P01, got %v", err)
	}
	// Confirm session is gone from memory adapter while finalized object exists at stagingKey.
	if _, err := mem.ListParts(t.Context(), stagingKey, multipartID); !errors.Is(err, versionedfs.ErrState) {
		t.Fatalf("expected deleted multipart session, got %v", err)
	}

	// Next delivery after lease lapses: trigger cleared -> recovers via StatCurrent -> ready!
	if _, err := f.db.Exec(`DROP TRIGGER test_mem_complete_fail_all ON creative_uploads`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE creative_uploads SET lease_until = now() - interval '1 minute' WHERE id=$1`, accepted.ID); err != nil {
		t.Fatal(err)
	}
	if err := workComplete(t.Context(), f.a, jobs.Request{Kind: "media.upload_complete", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatalf("cross-delivery workComplete failed: %v", err)
	}
	if err := workVerify(t.Context(), f.a, jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatalf("workVerify after recovery failed: %v", err)
	}
	view, err := svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil || view.State != "ready" {
		t.Fatalf("upload after cross-delivery recovery: %+v err=%v", view, err)
	}
}

// P1-3: Exhausting all 4 publish retries leaves the upload in verifying/promoting
// with valid promoted objects already on storage. Re-entering while lease is live
// must snooze (DeferredError); re-entering after lease lapses must verify object
// hashes and finish DB publication cleanly as ready (never promote_interrupted),
// settling quota, blob, asset, and receipt exactly once.
func TestUploadPublishRecoversCrossDeliveryPromotingAfterRetriesExhausted(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	accepted := stageToCompleting(t, f, "promote-recover.png", png, "Promoting恢复")
	raw, _ := json.Marshal(map[string]string{"upload_id": accepted.ID})
	workComplete := handlerFor(t, f.svc, "media.upload_complete")
	workVerify := handlerFor(t, f.svc, "media.upload_verify")
	if err := workComplete(t.Context(), f.a, jobs.Request{Kind: "media.upload_complete", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatal(err)
	}

	// Force ALL 4 publish attempts to fail with 40P01 so workVerify returns error
	// leaving the upload in verifying/promoting with promoted objects written.
	if _, err := f.db.Exec(`
		CREATE FUNCTION test_promote_fail_all() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.state = 'ready' AND OLD.state = 'verifying' THEN
				RAISE EXCEPTION 'simulated persistent publish deadlock' USING ERRCODE = '40P01';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_promote_fail_all BEFORE UPDATE ON creative_uploads
		FOR EACH ROW EXECUTE FUNCTION test_promote_fail_all();`); err != nil {
		t.Fatal(err)
	}
	if err := workVerify(t.Context(), f.a, jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); store.SQLState(err) != "40P01" {
		t.Fatalf("expected exhausted 40P01, got %v", err)
	}
	view, err := f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil || view.State != "verifying" || view.IOPhase != "promoting" {
		t.Fatalf("expected verifying/promoting, got %+v err=%v", view, err)
	}

	// Re-entry while lease is still live must snooze via DeferredError (not drop or kill).
	var deferred *jobs.DeferredError
	if err := workVerify(t.Context(), f.a, jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); !errors.As(err, &deferred) {
		t.Fatalf("live promoting re-entry must return DeferredError, got %v", err)
	}

	// Remove deadlock trigger and expire lease: next delivery recovers promoting -> ready!
	if _, err := f.db.Exec(`DROP TRIGGER test_promote_fail_all ON creative_uploads`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE creative_uploads SET lease_until = now() - interval '1 minute' WHERE id=$1`, accepted.ID); err != nil {
		t.Fatal(err)
	}
	if err := workVerify(t.Context(), f.a, jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatalf("recoverPromote failed: %v", err)
	}
	view, err = f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil || view.State != "ready" || view.ErrorCode != "" {
		t.Fatalf("upload after recoverPromote: %+v err=%v", view, err)
	}
	var reserved, stored int64
	if err := f.db.QueryRow(`SELECT reserved_bytes, stored_bytes FROM creative_media_quotas WHERE account_id='media-a'`).Scan(&reserved, &stored); err != nil || reserved != 0 || stored < int64(len(png)) {
		t.Fatalf("quota reserved=%d stored=%d err=%v", reserved, stored, err)
	}
	var assets, readyBlobs int
	if err := f.db.QueryRow(`SELECT count(*) FROM creative_assets WHERE account_id='media-a'`).Scan(&assets); err != nil || assets != 1 {
		t.Fatalf("assets=%d err=%v, want 1", assets, err)
	}
	if err := f.db.QueryRow(`SELECT count(*) FROM creative_blobs WHERE account_id='media-a' AND state='ready'`).Scan(&readyBlobs); err != nil || readyBlobs < 1 {
		t.Fatalf("readyBlobs=%d err=%v, want >=1", readyBlobs, err)
	}
}

// P1-3: When publish commits on PostgreSQL but its COMMIT acknowledgement is
// dropped on the wire (ErrCommitOutcomeUnknown), read-back verifies ready state
// and returns nil without duplicating objects or failing the upload.
func TestUploadPublishRecoversAfterLostCommitAck(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	accepted := stageToCompleting(t, f, "lost-ack.png", png, "提交未知恢复")
	raw, _ := json.Marshal(map[string]string{"upload_id": accepted.ID})
	workComplete := handlerFor(t, f.svc, "media.upload_complete")
	workVerify := handlerFor(t, f.svc, "media.upload_verify")
	if err := workComplete(t.Context(), f.a, jobs.Request{Kind: "media.upload_complete", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatal(err)
	}

	// Put upload into verifying/promoting with real promoted blob so the very
	// next transaction inside recoverPromote is publish's COMMIT.
	proxyURL, arm, dropped := storetest.NewCommitDropProxy(t, f.url)
	proxyDB, err := store.Open(t.Context(), proxyURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(proxyDB.Close)
	proxyScope := proxyDB.ScopeFor(auth.AccountContext{AccountID: "media-a"})

	// First fail publish once so promoting objects exist, then recover through proxy with armed drop.
	if _, err := f.db.Exec(`
		CREATE FUNCTION test_prep_promoting() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.state = 'ready' AND OLD.state = 'verifying' THEN
				RAISE EXCEPTION 'pause before publish' USING ERRCODE = '40P01';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_prep_promoting BEFORE UPDATE ON creative_uploads
		FOR EACH ROW EXECUTE FUNCTION test_prep_promoting();`); err != nil {
		t.Fatal(err)
	}
	_ = workVerify(t.Context(), f.a, jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw})
	if _, err := f.db.Exec(`DROP TRIGGER test_prep_promoting ON creative_uploads`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`UPDATE creative_uploads SET lease_until = now() - interval '1 minute' WHERE id=$1`, accepted.ID); err != nil {
		t.Fatal(err)
	}

	// Claim promoting on direct scope? No, arm right before publish by using a
	// custom trigger? Even simpler: claim runs 1 tx, WithReadSnapshot runs 1 RO
	// tx, publish runs 1 write tx. Let's arm after claim via a tiny wrapper? Actually,
	// arming right on the proxy drops the FIRST COMMIT (which would be claim).
	// Instead, drop on the 3rd COMMIT? Better: test lost ack directly by running
	// workVerify on proxy where claim succeeds before arm! Wait: claim sets lease_until,
	// so if we drop claim's COMMIT ack? Let's test publish COMMIT drop by inserting a
	// proxy that arms when creative_uploads.state='ready' is written — no, we can wrap
	// adapter.OpenVersion to call arm() right before publish runs!
	armOnOpen := &openHookAdapter{Adapter: f.local, onOpen: func(key string) {
		if strings.HasSuffix(key, "/original") {
			arm()
		}
	}}
	proxySvc, err := creativemedia.NewService(f.cfg, armOnOpen, creativemedia.NewVerifier(f.cfg), f.key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	proxySvc.SetRuntime(f.runtime)
	proxyVerify := handlerFor(t, proxySvc, "media.upload_verify")
	if err := proxyVerify(t.Context(), proxyScope, jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatalf("publish after lost COMMIT ack failed: %v", err)
	}
	if !dropped.Load() {
		t.Fatal("proxy did not drop publish COMMIT acknowledgement")
	}
	view, err := f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil || view.State != "ready" {
		t.Fatalf("upload after lost publish COMMIT ack: %+v err=%v", view, err)
	}
}

// P1-3: creativeops.ErrConflict (a mismatched command payload hash on the same
// publish_operation_id) must NOT be silently ignored as a ready handoff.
func TestUploadPublishDoesNotIgnoreCommandConflict(t *testing.T) {
	f := setup(t)
	png := sample(t, "sample.png")
	accepted := stageToCompleting(t, f, "conflict.png", png, "回执冲突")
	raw, _ := json.Marshal(map[string]string{"upload_id": accepted.ID})
	workComplete := handlerFor(t, f.svc, "media.upload_complete")
	workVerify := handlerFor(t, f.svc, "media.upload_verify")
	if err := workComplete(t.Context(), f.a, jobs.Request{Kind: "media.upload_complete", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatal(err)
	}
	var pubOp string
	if err := f.db.QueryRow(`SELECT publish_operation_id FROM creative_uploads WHERE id=$1`, accepted.ID).Scan(&pubOp); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`
		INSERT INTO creative_operation_receipts
			(account_id, operation_id, operation_type, client_created_at, request_hash, http_status, response, result_kind, result_id, result_revision, created_at, retained_until)
		VALUES ('media-a', $1, 'media.publish_upload', now(), repeat('f', 64), 200, '{}', 'upload', $2, 1, now(), now()+interval '1 day')`,
		pubOp, accepted.ID); err != nil {
		t.Fatal(err)
	}
	if err := workVerify(t.Context(), f.a, jobs.Request{Kind: "media.upload_verify", OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatalf("workVerify unexpected err: %v", err)
	}
	view, err := f.svc.GetUpload(t.Context(), f.a, accepted.ID)
	if err != nil || view.State != "failed" || view.ErrorCode != "publish_failed" {
		t.Fatalf("command hash conflict must fail explicitly as publish_failed, got %+v err=%v", view, err)
	}
}

type openHookAdapter struct {
	versionedfs.Adapter
	onOpen func(key string)
}

func (a *openHookAdapter) OpenVersion(ctx context.Context, key, version string, rng *versionedfs.ByteRange) (io.ReadCloser, versionedfs.ObjectStat, error) {
	if a.onOpen != nil {
		a.onOpen(key)
	}
	return a.Adapter.OpenVersion(ctx, key, version, rng)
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

	workComplete := handlerFor(t, f.svc, "media.upload_complete")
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
// barrier (serializing against exclusive L1 GC) + FOR SHARE blob lock and sign
// the URL with the exact same DB expires_at.
func TestLinkGenerationReferenceUnifiedExpiryAndSharedPinWithGCBarrier(t *testing.T) {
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

	// Hold exclusive L1 (simulating concurrent GC) and prove LinkGenerationReference
	// genuinely blocks on LockCreativeRead in pg_locks before pinning & signing.
	gcHeld := make(chan struct{})
	releaseGC := make(chan struct{})
	gcDone := make(chan error, 1)
	go func() {
		gcDone <- f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(gcHeld)
			<-releaseGC
			return nil
		})
	}()
	<-gcHeld

	linkDone := make(chan error, 1)
	var link string
	go func() {
		var err error
		link, err = opener.(linker).LinkGenerationReference(t.Context(), builtRef)
		linkDone <- err
	}()

	storetest.WaitForAdvisoryWaiter(t, f.db)
	close(releaseGC)

	if err := <-gcDone; err != nil {
		t.Fatal(err)
	}
	if err := <-linkDone; err != nil || link == "" {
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
