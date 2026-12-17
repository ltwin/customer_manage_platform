package creativeagent

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func previewUpload(t *testing.T, f *fixture, doc string, revision creativeops.Revision) string {
	t.Helper()
	image := f.mediaRevision(f.alice, "image", "image/png")
	target := creativestaging.ImagePreviewTarget{DocumentID: doc, RenderedRevision: revision}
	raw, err := json.Marshal(map[string]any{"kind": "staged", "image_preview": target})
	if err != nil {
		t.Fatal(err)
	}
	upload := "ccup_" + uuid.NewString()
	_, err = f.db.Exec(`INSERT INTO creative_upload_candidates(id,account_id,upload_id,content_id,content_revision_id,state,reason,target_snapshot,original_name,declared_kind,expires_at)
 SELECT $1,account_id,$2,content_id,id,'pending','staged',$3,'preview.png','image',now()+interval '1 hour'
 FROM creative_content_revisions WHERE account_id=$4 AND id=$5`, "ccuc_"+uuid.NewString(), upload, raw, f.alice.AccountID(), image)
	if err != nil {
		t.Fatal(err)
	}
	return upload
}

func TestImagePreviewRequests(t *testing.T) {
	ctx := t.Context()
	f, doc, run, _ := pageFixture(t, cropOp(false))
	claim := func(session string) *creativeimagedoc.ClaimedPage {
		t.Helper()
		job, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, SessionID: session, Kinds: []string{"refresh_preview"}, Render: "paint-v1"})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	if claim("other") != nil {
		t.Fatal("manual creation requested a refresh")
	}
	crop := imageClaim(t, f, doc, "a")
	if _, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, crop.ID, pageAnswer(crop, "a", cropAnswer)); err != nil {
		t.Fatal(err)
	}
	a := claim("a")
	if a == nil || a.Revision != 3 || a.Generation != 1 || claim("b") != nil {
		t.Fatal(a)
	}
	answer := pageAnswer(a, "a", previewAnswer(t, f, doc, 3))
	if _, err := creativeimagedoc.RenewPage(ctx, f.alice, a.ID, answer.PageLease); err != nil {
		t.Fatal(err)
	}
	if _, err := creativeimagedoc.CompletePreviewPage(ctx, f.bob, a.ID, answer); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal(err)
	}
	actor := creativedocument.Actor{Kind: "agent", RunID: &run.ID}
	for _, name := range []string{"v4", "v5"} {
		f.writeScene(actor, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer(name))
	}
	if claim("b") != nil {
		t.Fatal("merging a newer target lost lease")
	}
	for range 2 {
		r, err := creativeimagedoc.CompletePreviewPage(ctx, f.alice, a.ID, answer)
		if err != nil || r.State != "succeeded" {
			t.Fatal(err, r)
		}
	}
	b := claim("b")
	if b == nil || b.ID != a.ID || b.Generation != 2 || b.Revision != 5 {
		t.Fatal(b)
	}
	exercisePreviewRetries(t, f, doc, run.ID, b, claim)
}

func exercisePreviewRetries(t *testing.T, f *fixture, doc, runID string, b *creativeimagedoc.ClaimedPage, claim func(string) *creativeimagedoc.ClaimedPage) {
	t.Helper()
	ctx := t.Context()
	if _, err := f.db.Exec("UPDATE creative_image_preview_requests SET lease_until=now()-interval '1 second' WHERE document_id=$1", doc); err != nil {
		t.Fatal(err)
	}
	sweep := func() {
		t.Helper()
		if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error { return tx.SweepImagePreviews(ctx) }); err != nil {
			t.Fatal(err)
		}
	}
	sweep()
	c := claim("c")
	if c == nil || c.Generation != 3 {
		t.Fatal(c)
	}
	stale := pageAnswer(b, "b", previewAnswer(t, f, doc, 5))
	if _, err := creativeimagedoc.CompletePreviewPage(ctx, f.alice, b.ID, stale); !errors.Is(err, creativeimagedoc.ErrPageLease) {
		t.Fatal(err)
	}
	failed := pageAnswer(c, "c", "")
	failed.Result = nil
	failed.Error = &creativeimagedoc.PageFailure{Code: "render_failed", Message: "测试失败"}
	if _, err := creativeimagedoc.CompletePreviewPage(ctx, f.alice, c.ID, failed); err != nil || claim("d") != nil {
		t.Fatal("backoff", err)
	}
	if _, err := f.db.Exec("UPDATE creative_image_preview_requests SET retry_at=now()-interval '1 second' WHERE document_id=$1", doc); err != nil {
		t.Fatal(err)
	}
	sweep()
	d := claim("d")
	if d == nil || d.Generation != 4 {
		t.Fatal(d)
	}
	wrong := pageAnswer(d, "d", previewAnswer(t, f, doc, 3))
	if _, err := creativeimagedoc.CompletePreviewPage(ctx, f.alice, d.ID, wrong); !errors.Is(err, creativestaging.ErrUnavailable) {
		t.Fatal(err)
	}
	done := pageAnswer(d, "d", string(stale.Result))
	for range 2 {
		r, err := creativeimagedoc.CompletePreviewPage(ctx, f.alice, d.ID, done)
		if err != nil || r.State != "succeeded" || claim("a") != nil {
			t.Fatal(r, err)
		}
	}
	if f.count("creative_image_document_previews", "document_id=$1 AND rendered_revision=5", doc) != 1 || imageRevision(t, f, doc) != 5 || f.count("creative_agent_tool_tasks", "source_run_id=$1", runID) != 1 {
		t.Fatal("preview updated history or assistant")
	}
	if _, err := f.db.Exec("UPDATE creative_image_preview_receipts SET expires_at=now()-interval '1 second' WHERE document_id=$1", doc); err != nil {
		t.Fatal(err)
	}
	sweep()
	if f.count("creative_image_preview_receipts", "document_id=$1", doc) != 0 {
		t.Fatal("expired receipts")
	}
}

func previewAnswer(t *testing.T, f *fixture, doc string, revision creativeops.Revision) string {
	t.Helper()
	return `{"upload_id":"` + previewUpload(t, f, doc, revision) + `"}`
}

func TestImagePreviewManualAndTrash(t *testing.T) {
	ctx := t.Context()
	f, doc, run, _ := pageFixture(t, cropOp(false))
	actor := creativedocument.Actor{Kind: "agent", RunID: &run.ID}
	write := func(name string) *creativeimagedoc.ClaimedPage {
		t.Helper()
		f.writeScene(actor, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer(name))
		p, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, SessionID: "a", Kinds: []string{"refresh_preview"}, Render: "paint-v1"})
		if err != nil || p == nil {
			t.Fatal(p, err)
		}
		return p
	}
	late := write("later")
	answer := pageAnswer(late, "a", previewAnswer(t, f, doc, late.Revision))
	manual := creativeimagedoc.PreviewInput{DocumentID: doc, UploadID: previewUpload(t, f, doc, late.Revision), Revision: late.Revision}
	if _, err := creativeimagedoc.Preview(ctx, f.alice, command(t, manual)); err != nil {
		t.Fatal(err)
	}
	if f.count("creative_image_preview_requests", "document_id=$1", doc) != 0 {
		t.Fatal("editor already posted this preview")
	}
	if _, err := creativeimagedoc.CompletePreviewPage(ctx, f.alice, late.ID, answer); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal(err)
	}
	next := write("next")
	if _, err := creativedocument.Trash(ctx, f.alice, command(t, map[string]string{"document_id": doc})); err != nil {
		t.Fatal(err)
	}
	if _, err := creativeimagedoc.RenewPage(ctx, f.alice, next.ID, pageAnswer(next, "a", "").PageLease); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal(err)
	}
	if f.count("creative_image_preview_requests", "document_id=$1", doc) != 0 {
		t.Fatal("trashed preview")
	}
}

func TestImagePreviewStopsUntilExplicitRetryOrNewVersion(t *testing.T) {
	ctx := t.Context()
	f, doc, run, _ := pageFixture(t, cropOp(false))
	write := func(name string) {
		f.writeScene(creativedocument.Actor{Kind: "agent", RunID: &run.ID}, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer(name))
	}
	write("initial")
	claim := func(target string, rev creativeops.Revision) *creativeimagedoc.ClaimedPage {
		t.Helper()
		job, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: target, RetryPreview: rev, SessionID: "a", Kinds: []string{"refresh_preview"}, Render: "paint-v1"})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	fail := func(job *creativeimagedoc.ClaimedPage) {
		t.Helper()
		if job == nil {
			t.Fatal("expected preview claim")
		}
		answer := pageAnswer(job, "a", "")
		answer.Result = nil
		answer.Error = &creativeimagedoc.PageFailure{Code: "render_failed", Message: "测试失败"}
		if _, err := creativeimagedoc.CompletePreviewPage(ctx, f.alice, job.ID, answer); err != nil {
			t.Fatal(err)
		}
		if _, err := f.db.Exec("UPDATE creative_image_preview_requests SET retry_at=now()-interval '1 second' WHERE document_id=$1", doc); err != nil {
			t.Fatal(err)
		}
	}
	for range 3 {
		fail(claim(doc, 0))
	}
	if claim("", 0) != nil || claim(doc, 0) != nil || claim(doc, 2) != nil || claim("another", 3) != nil {
		t.Fatal("ordinary wake or wrong target bypassed limit")
	}
	fail(claim(doc, 3))
	if claim(doc, 0) != nil {
		t.Fatal("manual retry rearmed automatic loop")
	}
	write("updated")
	if next := claim("", 0); next == nil || next.Revision != 4 {
		t.Fatal(next)
	}
}
