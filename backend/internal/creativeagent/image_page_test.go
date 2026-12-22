package creativeagent

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func pageFixture(t *testing.T, ops ...map[string]any) (*fixture, string, Run, *script) {
	t.Helper()
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read)}}
	for i, op := range ops {
		s.turns = append(s.turns, imageTurn(imageCall(string(rune('a'+i)), doc, "2", op)))
	}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient || len(s.seen) != 2 {
		t.Fatalf("park: %s %s %d, %v", run.State, run.ErrorCode, len(s.seen), lastTool(s.request(len(s.seen))))
	}
	return f, doc, run, s
}
func imageClaim(t *testing.T, f *fixture, doc, session string) *creativeimagedoc.ClaimedPage {
	t.Helper()
	in := creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: session, Kinds: []string{editImageDocTool, exportImageTool, inspectImageTool}, Render: "paint-v1"}
	p, err := creativeimagedoc.ClaimPage(t.Context(), f.alice, in)
	if err != nil {
		t.Fatal(err)
	}
	return p
}
func cropOp(discard bool) map[string]any {
	return map[string]any{"op": "crop", "rect": map[string]int{"x": 0, "y": 0, "width": 640, "height": 480}, "discard_pixels": discard}
}

const cropAnswer = `{"operations":[{"op":"resize_canvas","canvas":{"width":640,"height":480,"ppi":72,"color_space":"srgb8"},"shift_x":0,"shift_y":0}]}`

func pageAnswer(p *creativeimagedoc.ClaimedPage, session, result string) creativeimagedoc.PageCompletion {
	return creativeimagedoc.PageCompletion{PageLease: creativeimagedoc.PageLease{SessionID: session, Token: p.Token, Generation: p.Generation}, Result: json.RawMessage(result)}
}

func TestImagePageLease(t *testing.T) {
	f, doc, run, s := pageFixture(t, cropOp(false))
	ctx := t.Context()
	u := creativeimagedoc.TileUploads{}
	a := imageClaim(t, f, doc, "a")
	if a == nil || a.Generation != 1 || imageClaim(t, f, doc, "b") != nil {
		t.Fatalf("double claim: %+v", a)
	}
	jobs, err := creativeimagedoc.ActivePages(ctx, f.alice, doc)
	if err != nil || len(jobs) != 1 || jobs[0].Run != run.ID {
		t.Fatal(jobs, err)
	}
	old := pageAnswer(a, "a", cropAnswer)
	if _, err = creativeimagedoc.RenewPage(ctx, f.bob, a.ID, old.PageLease); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal(err)
	}
	if _, err = creativeimagedoc.RenewPage(ctx, f.alice, a.ID, old.PageLease); err != nil {
		t.Fatal(err)
	}
	if _, err = f.db.Exec("UPDATE creative_image_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.CompleteImagePage(ctx, f.alice, u, a.ID, old); !errors.Is(err, creativeimagedoc.ErrPageLease) {
		t.Fatal(err)
	}
	b := imageClaim(t, f, doc, "b")
	if b == nil || b.Generation != 2 || a.ID != b.ID {
		t.Fatalf("takeover: %+v", b)
	}
	in := pageAnswer(b, "b", cropAnswer)
	for range 2 {
		r, err := f.service.CompleteImagePage(ctx, f.alice, u, a.ID, in)
		if err != nil || r.State != "succeeded" || imageRevision(t, f, doc) != 3 {
			t.Fatal(err, r.State, string(r.Result))
		}
	}
	if _, err = f.service.CompleteImagePage(ctx, f.alice, u, a.ID, old); !errors.Is(err, creativeimagedoc.ErrPageLease) {
		t.Fatal(err)
	}
	in.Result = []byte(`{"operations":[]}`)
	if _, err = f.service.CompleteImagePage(ctx, f.alice, u, a.ID, in); !errors.Is(err, creativeimagedoc.ErrPageLease) {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || lastTool(s.request(3))["written_revision"] != "3" {
		t.Fatal(got.State, got.ErrorCode)
	}
	if f.count("creative_image_actions", "run_id=$1", run.ID) != 1 {
		t.Fatal("repeated action")
	}
}

func TestImagePageContext(t *testing.T) {
	f, doc, run, s := pageFixture(t, map[string]any{"op": "select", "shape": "all"}, map[string]any{"op": "select", "shape": "none"})
	for i := range 2 {
		p := imageClaim(t, f, doc, "a")
		if p == nil {
			t.Fatal("missing selection")
		}
		if i == 1 && !strings.Contains(string(p.Input), "all") {
			t.Fatal(string(p.Input))
		}
		in := pageAnswer(p, "a", `{"operations":[]}`)
		if r, err := f.service.CompleteImagePage(t.Context(), f.alice, creativeimagedoc.TileUploads{}, p.ID, in); err != nil || r.State != taskSucceeded {
			t.Fatal(err, string(r.Result))
		}
		run = f.resume(run.ID)
	}
	if f.count("creative_image_jobs", "run_id=$1 AND input<>'{}'::jsonb", run.ID) != 0 {
		t.Fatal("successful run retained its editor input")
	}
	if run.State != RunSucceeded || imageRevision(t, f, doc) != 2 || lastTool(s.request(3))["context_id"] == lastTool(s.request(4))["context_id"] {
		t.Fatal(run.State)
	}
}

func TestImagePageRefusals(t *testing.T) {
	for _, mode := range []string{"revoke", "approve", "cancel", "expire", "conflict", "inject", "rollback"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			approval := mode == "revoke" || mode == "approve"
			f, doc, run, _ := pageFixture(t, cropOp(approval))
			var planID string
			if approval {
				if imageClaim(t, f, doc, "a") != nil {
					t.Fatal("claimed before consent")
				}
				err := f.alice.QueryRow(ctx, "creative_image_edit_plans", "id", "run_id=$2", run.ID).Scan(&planID)
				if err != nil {
					t.Fatal(err)
				}
				_, err = (creativeimagedoc.TileUploads{}).DecideResolution(ctx, f.alice, command(t, map[string]any{"resolution_id": planID, "document_id": doc, "at_revision": "2", "action": "delegate", "run_id": run.ID, "strategy": "apply_destructive"}))
				if err != nil {
					t.Fatal(err)
				}
			}
			if mode == "expire" {
				if _, err := f.db.Exec("UPDATE creative_image_jobs SET deadline_at=now() WHERE run_id=$1", run.ID); err != nil {
					t.Fatal(err)
				}
				if _, err := f.service.FinishDueToolTasks(ctx, f.st, 5); err != nil {
					t.Fatal(err)
				}
				if f.count("creative_image_jobs", "state='expired' AND run_id=$1", run.ID) != 1 || imageRevision(t, f, doc) != 2 {
					t.Fatal("late job")
				}
				return
			}
			p := imageClaim(t, f, doc, "a")
			if p == nil {
				t.Fatal("missing job")
			}
			in := pageAnswer(p, "a", cropAnswer)
			finish := func() (creativeimagedoc.PageReceipt, error) {
				return f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, p.ID, in)
			}
			wantRev, wantState := 2, taskFailed
			switch mode {
			case "revoke":
				if _, err := (creativeimagedoc.TileUploads{}).DecideResolution(ctx, f.alice, command(t, map[string]any{"resolution_id": planID, "document_id": doc, "at_revision": "2", "action": "revoke"})); err != nil {
					t.Fatal(err)
				}
			case "approve":
				wantRev, wantState = 3, taskSucceeded
			case "cancel":
				if _, err := f.service.CancelRun(ctx, f.alice, command(t, map[string]any{"run_id": run.ID})); err != nil {
					t.Fatal(err)
				}
				if _, err := finish(); !errors.Is(err, creativeimagedoc.ErrPageLease) || imageRevision(t, f, doc) != 2 {
					t.Fatal(err)
				}
				return
			case "conflict":
				f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("摄影师"))
				wantRev = 3
			case "inject":
				in.Result = []byte(`{"operations":[{"op":"rename","title":"伪造命令"}]}`)
			case "rollback":
				if _, err := f.db.Exec("ALTER TABLE creative_agent_tool_tasks ADD CONSTRAINT reject_success CHECK (state<>'succeeded')"); err != nil {
					t.Fatal(err)
				}
				if _, err := finish(); err == nil || imageRevision(t, f, doc) != 2 {
					t.Fatal("unreceipted write")
				}
				if _, err := f.db.Exec("ALTER TABLE creative_agent_tool_tasks DROP CONSTRAINT reject_success"); err != nil {
					t.Fatal(err)
				}
				wantRev, wantState = 3, taskSucceeded
			}
			for range 2 {
				r, err := finish()
				if err != nil || r.State != wantState || imageRevision(t, f, doc) != wantRev {
					t.Fatalf("expected %s got %s %s %v", wantState, r.State, r.Result, err)
				}
				if mode == "conflict" && !strings.Contains(string(r.Result), "layer:"+imageHintLayer) {
					t.Fatal(string(r.Result))
				}
			}
			if f.count("creative_image_run_steps", "run_id=$1 AND state='pending'", run.ID) != 0 {
				t.Fatal("orphan")
			}
		})
	}
}

func TestImagePageInspection(t *testing.T) {
	ctx := t.Context()
	f, c, doc, node := setupImageHint(t, true)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	inspect := sceneCall("crop", inspectImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "rect": map[string]int{"x": 3, "y": 5, "width": 800, "height": 600}})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(inspect)}}
	run := imageRun(t, f, c, doc, s)
	p := imageClaim(t, f, doc, "a")
	if p == nil {
		t.Fatalf("missing inspection %s %s", run.State, run.ErrorCode)
	}
	image, upload := stageInspection(t, f, doc, node, p)
	_, unused := stageInspection(t, f, doc, node, p)
	in := pageAnswer(p, "a", `{"upload_id":"`+upload+`"}`)
	r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, p.ID, in)
	if err != nil || r.State != taskSucceeded {
		t.Fatal(err, string(r.Result))
	}
	if f.count("creative_upload_candidates", "upload_id=$1 AND state='discarded' AND content_revision_id IS NULL", unused) != 1 || f.count("creative_image_jobs", "id=$1 AND input='{}'::jsonb AND completion_hash IS NOT NULL", p.ID) != 1 {
		t.Fatal("orphan candidate or retained input")
	}
	if f.count("creative_message_content_refs", "content_revision_id=$1 AND role='result'", image) != 1 || f.count("creative_image_document_previews", "document_id=$1", doc) != 0 {
		t.Fatal("inspection retain/preview")
	}
	got := f.resume(run.ID)
	if got.State != RunSucceeded || len(s.seen) != 3 {
		t.Fatal(got.State, got.ErrorCode)
	}
	for _, msg := range s.request(3).Chat.Messages {
		for _, b := range msg.Blocks {
			if b.Kind == llmgateway.BlockImageInput && b.Image.RevisionID == image {
				return
			}
		}
	}
	t.Fatal("inspection not delivered to model")
}

// pgx prepares scoped SQL on each connection. Count executions (including
// repeated calls of the same statement), not distinct statement texts.
// Keep both measurements on one transaction connection and below cache size.
func TestImagePageBatchReads(t *testing.T) {
	f, doc, run, _ := pageFixture(t, cropOp(false))
	ctx := t.Context()
	if _, err := f.db.Exec(`CREATE VIEW image_query_probe AS SELECT a.id AS account_id,
 (SELECT COALESCE(SUM(generic_plans+custom_plans),0)::bigint FROM pg_prepared_statements) AS executions
 FROM accounts a`); err != nil {
		t.Fatal(err)
	}
	measure := func() int {
		var before, after int
		if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
				return err
			}
			probe := func(out *int) error { return tx.QueryRow(ctx, "image_query_probe", "executions", "").Scan(out) }
			if err := probe(&before); err != nil {
				return err
			}
			_, err := creativeimagedoc.AgentReadInTx(ctx, tx, creativeimagedoc.RunStep{DocumentID: doc, RunID: run.ID}, nil, true, 1<<20)
			if err != nil {
				return err
			}
			return probe(&after)
		}); err != nil {
			t.Fatal(err)
		}
		return after - before
	}
	small := measure()
	var layers []creativeimagedoc.Layer
	for i := 1; i <= 63; i++ {
		layers = append(layers, creativeimagedoc.Layer{ID: fmt.Sprintf("lyr_%021d", i), Kind: "pixel", Name: "参考", Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Visible: true, Order: i})
	}
	f.writeScene(creativedocument.Photographer, doc, []string{"layers"}, map[string]any{"op": "add_layers", "layers": layers})
	large := measure()
	t.Logf("read_image_doc SQL executions including probe: 1 layer %d, 64 layers %d", small, large)
	if small < 5 || large != small {
		t.Fatal(small, large)
	}
}

func stageInspection(t *testing.T, f *fixture, doc, node string, p *creativeimagedoc.ClaimedPage) (string, string) {
	t.Helper()
	return stagePageMedia(t, f, doc, node, p, 800, 600, "image/png")
}

func stagePageMedia(t *testing.T, f *fixture, doc, node string, p *creativeimagedoc.ClaimedPage, width, height int, mime string) (string, string) {
	t.Helper()
	image := f.sizedMediaRevision(f.alice, "image", mime, width, height)
	target := creativestaging.ImageExportTarget{CanvasID: f.canvasID, DocumentID: doc, DocumentNodeID: node, JobID: p.ID, JobKind: p.Kind, Generation: p.Generation, RenderedRevision: p.Revision, OutputWidth: width, OutputHeight: height, ExpectedMime: mime}
	raw, err := json.Marshal(map[string]any{"kind": "staged", "image_export": target})
	if err != nil {
		t.Fatal(err)
	}
	upload := "ccup_" + uuid.NewString()
	_, err = f.db.Exec(`INSERT INTO creative_upload_candidates(id,account_id,upload_id,content_id,content_revision_id,state,reason,target_snapshot,original_name,declared_kind,expires_at)
 SELECT $1,account_id,$2,content_id,id,'pending','staged',$3,'crop.png','image',now()+interval '1 hour'
 FROM creative_content_revisions WHERE account_id=$4 AND id=$5`, "ccuc_"+uuid.NewString(), upload, raw, f.alice.AccountID(), image)
	if err != nil {
		t.Fatal(err)
	}

	return image, upload
}

func TestImageJobPurge(t *testing.T) {
	ctx := t.Context()
	f, doc, run, _ := pageFixture(t, cropOp(false))
	job := imageClaim(t, f, doc, "lost")
	if job == nil {
		t.Fatal("claim")
	}
	target := map[string]string{"document_id": doc}
	if _, err := creativedocument.Trash(ctx, f.alice, command(t, target)); err != nil {
		t.Fatal(err)
	}
	if _, err := creativedocument.Purge(ctx, f.alice, command(t, target)); err != nil {
		t.Fatal(err)
	}
	if f.count("creative_image_jobs", "document_id=$1", doc) != 0 || f.count("creative_image_run_steps", "document_id=$1", doc) != 0 {
		t.Fatal("dangling job")
	}
	if _, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, pageAnswer(job, "lost", cropAnswer)); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal(err)
	}
	if f.count("creative_agent_tool_tasks", "source_run_id=$1 AND next_check_at<=clock_timestamp()", run.ID) != 1 {
		t.Fatal("finisher not woken")
	}
}
