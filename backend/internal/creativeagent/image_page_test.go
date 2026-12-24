package creativeagent

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/components/tool"
	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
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
	f, doc, run, s := pageFixture(t, map[string]any{"op": "select", "shape": "all"},
		map[string]any{"op": "sample", "x": 1.5, "y": 1.5}, map[string]any{"op": "select", "shape": "none"})
	for i := range 3 {
		p := imageClaim(t, f, doc, "a")
		if p == nil {
			t.Fatal("missing selection")
		}
		in := pageAnswer(p, "a", `{"operations":[]}`)
		var plan struct {
			History []json.RawMessage `json:"history"`
			Context string            `json:"context_id"`
		}
		checkLive(t, json.Unmarshal(p.Input, &plan))
		if i == 1 {
			if len(plan.History) != 0 || plan.Context != "" {
				t.Fatal("sample replayed a tool selection", string(p.Input))
			}
			in = pageAnswer(p, "a", `{"operations":[],"sample_colors":[null]}`)
		} else if i == 2 && (plan.Context == "" || plan.Context != lastTool(s.request(3))["context_id"] ||
			len(plan.History) != 1 || !strings.Contains(string(plan.History[0]), "all")) {
			t.Fatal("sample replaced prior selection context", string(p.Input))
		}
		if r, err := f.service.CompleteImagePage(t.Context(), f.alice, creativeimagedoc.TileUploads{}, p.ID, in); err != nil || r.State != taskSucceeded {
			t.Fatal(err, string(r.Result))
		}
		run = f.resume(run.ID)
	}
	if f.count("creative_image_jobs", "run_id=$1 AND input<>'{}'::jsonb", run.ID) != 0 {
		t.Fatal("successful run retained its editor input")
	}
	if run.State != RunSucceeded || imageRevision(t, f, doc) != 2 || lastTool(s.request(4))["context_id"] != nil ||
		lastTool(s.request(3))["context_id"] == lastTool(s.request(5))["context_id"] {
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

// Use the old tool registry only inside compatibility fixtures. There is
// no deployment setting for issuing old programs. Restore before resuming
// on the current service so registry matching runs against the real defaults.
func legacyImageRegistry(s *Service) func() {
	return testImageRegistry(s, creativeimagedoc.LegacyBrush)
}

func testImageRegistry(s *Service, env creativeimagedoc.BrushEnvironment) func() {
	current := s.definitions
	// These runtimes also predate explicit brush sharing.
	s.definitions = slices.DeleteFunc(slices.Clone(current), func(d agentToolDefinition) bool { return d.entry.Key == shareBrushTool })
	for i, d := range s.definitions {
		if d.entry.Key == editImageDocTool || d.entry.Key == paintImageTool || d.entry.Key == inspectImageTool {
			s.definitions[i].bind = func(h *runtimeHandler) tool.InvokableTool {
				// Tests may switch from P0 to legacy on the same service.
				// The most recent binding wins even when wrappers are nested.
				bound := d.bind(h)
				h.brush = env
				return bound
			}
		}
	}
	return func() { s.definitions = current }
}

// Incompatible predecessors still order all later writes to this document.
func TestFineBrushQueue(t *testing.T) {
	ctx := t.Context()
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	t.Cleanup(testImageRegistry(f.service, creativeimagedoc.FineBrush))
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	args := map[string]any{"document_id": doc, "based_on_revision": "2", "seed": 1, "parameters": []any{}, "coordinate_space": "normalized", "code": "export default () => [{op:'fill',opacity:1,color:0}]", "run_in_background": true}
	background := func(target string) Run {
		t.Helper()
		args["document_id"] = target
		readTarget := sceneCall("read", readImageDocTool, map[string]any{"document_id": target})
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(readTarget), imageTurn(sceneCall("paint", paintImageTool, args))}}
		run := imageRun(t, f, c, target, s)
		if run.State != RunSucceeded || f.count("creative_image_jobs", "run_id=$1 AND state='queued'", run.ID) != 1 {
			t.Fatal(run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
		}
		return run
	}
	newRun := background(doc)
	legacyImageRegistry(f.service)
	delete(args, "coordinate_space")
	oldRun := background(doc)
	if f.count("creative_image_jobs", "run_id=$1 AND expected->'brush_features'=input->'brush_features' AND input->>'version'='3'", newRun.ID) != 1 ||
		f.count("creative_image_jobs", "run_id=$1 AND NOT (input ? 'brush_features') AND input->>'version'='1'", oldRun.ID) != 1 {
		t.Fatal("registries did not freeze separate programs")
	}
	claim := creativeimagedoc.PageClaim{Scope: "account", SessionID: "one", Kinds: []string{paintImageTool}, Render: "composite-v1", Positioning: true}
	take := func() *creativeimagedoc.ClaimedPage {
		t.Helper()
		job, err := creativeimagedoc.ClaimPage(ctx, f.alice, claim)
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	if take() != nil {
		t.Fatal("legacy page skipped a writer")
	}
	active, err := creativeimagedoc.ActivePages(ctx, f.alice, doc)
	if err != nil || len(active) != 2 {
		t.Fatal(active, err)
	}
	for _, job := range active {
		if job.Run == newRun.ID && (len(job.BrushFeatures) != 1 || job.BrushFeatures[0] != "fine-v1") ||
			job.Run == oldRun.ID && len(job.BrushFeatures) != 0 {
			t.Fatal("missing or spurious page requirement", job)
		}
	}
	// The preferred document is blocked. A writer on a different document
	// in the same account is independent and remains eligible.
	other := secondBrushDocument(t, f)
	background(other)
	claim.DocumentID = doc
	if job := take(); job == nil || job.DocumentID != other {
		t.Fatal("unrelated document blocked", job)
	}
	inspect := sceneCall("inspect", inspectImageTool, map[string]any{"document_id": doc, "based_on_revision": "2"})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(inspect)}}
	if run := imageRun(t, f, c, doc, s); run.State != RunWaitingClient {
		t.Fatal(run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
	}
	claim.Kinds = []string{inspectImageTool}
	if job := take(); job == nil || job.Kind != inspectImageTool {
		t.Fatal("inspection blocked by fine task")
	}
	claim.Kinds = []string{paintImageTool}
	claim.BrushFeatures = []string{"fine-v1"}
	claim.Positioning = false
	if take() != nil {
		t.Fatal("fine capability bypassed positioning")
	}
	claim.Positioning = true
	first := take()
	if first == nil || first.Generation != 1 {
		t.Fatal("missing fine task")
	}
	if _, err := f.db.Exec("UPDATE creative_image_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", first.ID); err != nil {
		t.Fatal(err)
	}
	claim.BrushFeatures = []string{}
	if take() != nil {
		t.Fatal("legacy page reclaimed fine task")
	}
	claim.BrushFeatures = []string{"fine-v1"}
	next := take()
	if next == nil || next.ID != first.ID || next.Generation != 2 {
		t.Fatal(next)
	}
	if _, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, first.ID, paintReply(t, f, first, 1)); !errors.Is(err, creativeimagedoc.ErrPageLease) {
		t.Fatal(err)
	}
	if r := finishPaint(t, f, next, 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	claim.BrushFeatures = nil
	if job := take(); job == nil || job.ID == first.ID || strings.Contains(string(job.Input), "brush_features") {
		t.Fatal("legacy successor blocked", job)
	}
}

func secondBrushDocument(t *testing.T, f *fixture) string {
	t.Helper()
	node := "cwnode_" + uuid.NewString()
	if _, err := creativecanvas.AddNode(t.Context(), f.alice, command(t, creativecanvas.AddNodeInput{CanvasID: f.canvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, Title: "第二张图", ExpectedTopologyRevision: 2})); err != nil {
		t.Fatal(err)
	}
	var doc string
	if err := f.alice.QueryRow(t.Context(), "creative_nodes", "document_id", "id=$2", node).Scan(&doc); err != nil {
		t.Fatal(err)
	}
	layer := creativeimagedoc.Layer{ID: imageHintLayer, Kind: "pixel", Name: "底图", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}
	f.writeScene(creativedocument.Photographer, doc, []string{"layers"}, map[string]any{"op": "add_layers", "layers": []creativeimagedoc.Layer{layer}})
	return doc
}

// Resume both vintages on a normal service. The saved tool definitions
// determine the version of a paint requested after a parked read.
func TestFineBrushResume(t *testing.T) {
	for _, version := range []int{1, 3} {
		t.Run(fmt.Sprintf("v%d", version), func(t *testing.T) {
			f, c, doc, _ := setupImageHint(t, false)
			f.service.EnableImagePages()
			env := creativeimagedoc.FineBrush
			if version == 1 {
				env = creativeimagedoc.LegacyBrush
			}
			restore := testImageRegistry(f.service, env)
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
			clearSelection := imageCall("clear", doc, "2", map[string]any{"op": "select", "shape": "none"})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(clearSelection), imageTurn(appendCall(doc, "paint", 1))}}
			run := imageRun(t, f, c, doc, s)
			if run.State != RunWaitingClient {
				t.Fatal(run.State, run.ErrorCode)
			}
			first := imageClaim(t, f, doc, "legacy")
			if first == nil {
				t.Fatal("ordinary selection required a fine brush")
			}
			restore()
			if r, err := f.service.CompleteImagePage(t.Context(), f.alice, creativeimagedoc.TileUploads{}, first.ID, pageAnswer(first, "legacy", `{"operations":[]}`)); err != nil || r.State != taskSucceeded {
				t.Fatal(err, string(r.Result))
			}
			if got := f.resume(run.ID); got.State != RunWaitingClient {
				t.Fatal(got.State, got.ErrorCode, lastTool(s.request(len(s.seen))))
			}
			claim := creativeimagedoc.PageClaim{Scope: "account", SessionID: "one", Kinds: []string{paintImageTool}, Render: "composite-v1", BrushFeatures: []string{"fine-v1"}}
			job, err := creativeimagedoc.ClaimPage(t.Context(), f.alice, claim)
			var input struct{ Version int }
			if err != nil || job == nil || json.Unmarshal(job.Input, &input) != nil || input.Version != version {
				t.Fatal("reinterpreted parked run", job, err)
			}
			if r := finishPaint(t, f, job, 1); r.State != taskSucceeded {
				t.Fatal(string(r.Result))
			}
			if got := f.resume(run.ID); got.State != RunSucceeded {
				t.Fatal(got.State, got.ErrorCode)
			}
		})
	}
}

func TestFineBrushQueueSelection(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	session := uuid.NewString()
	payload := imageHintPayload(c, doc)
	hint := payload["image_context"].(map[string]any)
	hint["selection_snapshot"] = session + ":" + uuid.NewString()
	hint["selection_bounds"] = creativeimagedoc.Bounds{Width: 16, Height: 16}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	bg := sceneCall("paint", paintImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "seed": 1, "parameters": []any{}, "code": "export default () => [{op:'fill',opacity:1,color:0}]", "run_in_background": true})
	fetch := sceneCall("fetch", getImageSelectionTool, map[string]any{"document_id": doc, "based_on_revision": "2", "layer_id": imageHintLayer})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(bg), imageTurn(fetch)}}
	f.vendor.script = (*localScript)(s).answer
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, payload))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	if run = f.resume(run.ID); run.State != RunWaitingClient || f.count("creative_image_jobs", "run_id=$1 AND state='queued'", run.ID) != 2 {
		t.Fatal(run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
	}
	claim := creativeimagedoc.PageClaim{Scope: "account", SessionID: uuid.NewString(), Kinds: []string{getImageSelectionTool}, Render: "composite-v1", BrushFeatures: []string{"fine-v1"}}
	if job, err := creativeimagedoc.ClaimPage(t.Context(), f.alice, claim); err != nil || job != nil {
		t.Fatal("snapshot left original page", job, err)
	}
	claim.SessionID, claim.BrushFeatures = session, nil
	if job, err := creativeimagedoc.ClaimPage(t.Context(), f.alice, claim); err != nil || job == nil || job.Kind != getImageSelectionTool {
		t.Fatal("snapshot blocked behind fine writer", job, err)
	}
}

// Exercise the whole local model adapter, including the original indices in
// refusals, the lease body and a failed observation after successful adoption.
func TestFineBrushEditDispatch(t *testing.T) {
	for _, grouped := range []bool{false, true} {
		t.Run(fmt.Sprintf("grouped=%v", grouped), func(t *testing.T) {
			ctx := t.Context()
			f, c, doc, _ := setupImageHint(t, true)
			f.service.EnableImagePages()
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
			brush := map[string]any{"op": "brush", "id": imageHintLayer, "color": "#FFFFFF",
				"settings": map[string]any{"size": 40, "pressureSize": true, "preset": map[string]any{"id": "round-hard", "version": 2}},
				"samples":  []map[string]any{{"x": 10, "y": 10, "pressure": 1}, {"x": 60, "y": 10, "pressure": 0}}}
			erase := map[string]any{"op": "erase", "id": imageHintLayer}
			missing := imageCall("missing", doc, "2", brush, erase)
			erase["points"] = []map[string]int{{"x": 5, "y": 9}, {"x": 6, "y": 9}}
			erase["dynamics"] = map[string]any{"width": [][]float64{{0, 2}, {0, 1}}}
			bad := imageCall("bad", doc, "2", brush, erase)
			erase["dynamics"] = map[string]any{"width": [][]float64{{0, 2}, {1, 0}}}
			ops := []map[string]any{brush}
			if grouped {
				ops = append(ops, erase)
			}
			write := imageCall("write", doc, "2", ops...)
			readAgain := sceneCall("again", readImageDocTool, map[string]any{"document_id": doc})
			look := sceneCall("look", inspectImageTool, map[string]any{"document_id": doc, "based_on_revision": "3"})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(missing), imageTurn(bad), imageTurn(write), imageTurn(readAgain), imageTurn(look)}}
			run := imageRun(t, f, c, doc, s)
			if run.State != RunWaitingClient || len(s.seen) != 4 || imageRevision(t, f, doc) != 2 || f.count("creative_image_jobs", "run_id=$1", run.ID) != 1 {
				t.Fatal(run.State, run.ErrorCode, len(s.seen), lastTool(s.request(len(s.seen))))
			}
			for i, path := range []string{"operations[1].points", "operations[1].dynamics.width"} {
				if result := lastTool(s.request(i + 3)); result["success"] != false || result["field"] != path || result["effect"] != "none" {
					t.Fatal(path, result)
				}
			}
			if imageClaim(t, f, doc, "old") != nil {
				t.Fatal("old page took fine edit")
			}
			job, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{Scope: "account", SessionID: "fine", Kinds: []string{editImageDocTool}, Render: "composite-v1", BrushFeatures: []string{"fine-v1"}})
			if err != nil || job == nil || strings.Contains(string(job.Input), "stroke_groups") != grouped {
				t.Fatal(err, job)
			}
			box := creativeimagedoc.Bounds{Width: 64, Height: 64}
			root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: box})
			if err != nil {
				t.Fatal(err)
			}
			answer := pageAnswer(job, "fine", fmt.Sprintf(`{"operations":[{"op":"set_layer_pixels","id":%q,"manifest_root_id":%q,"pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}]}`, imageHintLayer, root))
			for range 2 {
				r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, answer)
				if err != nil || r.State != taskSucceeded {
					t.Fatal(err, string(r.Result))
				}
			}
			if got := f.resume(run.ID); got.State != RunWaitingClient {
				t.Fatal(got.State, got.ErrorCode, lastTool(s.request(len(s.seen))))
			}
			inspect := imageClaim(t, f, doc, "old")
			if inspect == nil || inspect.Kind != inspectImageTool {
				t.Fatal("missing read-only follow-up")
			}
			failed := pageAnswer(inspect, "old", "")
			failed.Result = nil
			failed.Error = &creativeimagedoc.PageFailure{Code: "render", Message: "unavailable"}
			if r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, inspect.ID, failed); err != nil || r.State != taskFailed {
				t.Fatal(err, r.State)
			}
			if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 3 || f.count("creative_image_actions", "run_id=$1", run.ID) != 1 {
				t.Fatal(got.State, got.ErrorCode)
			}
		})
	}
}

func TestImageSampleColors(t *testing.T) {
	for _, mode := range []string{"read", "mixed", "legacy", "empty"} {
		t.Run(mode, func(t *testing.T) {
			f, c, doc, _ := setupImageHint(t, false)
			f.service.EnableImagePages()
			ops := []map[string]any{{"op": "sample", "x": 1, "y": 0}, {"op": "sample", "x": 10, "y": 13}}
			raw := `{"operations":[],"sample":"#def089","sample_colors":["#123abc","#def089"]}`
			expected, pending := 2, 0
			switch mode {
			case "legacy":
				raw = `{"operations":[],"sample":"#def089"}`
			case "empty":
				raw = `{"operations":[],"sample_colors":["#123abc",null]}`
			case "mixed":
				ops = append(ops, cropOp(false))
				raw = strings.TrimSuffix(cropAnswer, "}") + `,"sample":"#def089","sample_colors":["#123abc","#def089"]}`
				expected, pending = 3, 1
			}
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(imageCall("pick", doc, "2", ops...))}}
			run := imageRun(t, f, c, doc, s)
			job := imageClaim(t, f, doc, "sample")
			var fields struct {
				Count int  `json:"sample_count"`
				Only  bool `json:"samples_only"`
			}
			if job == nil || json.Unmarshal(job.Input, &fields) != nil || fields.Count != 2 || fields.Only != (mode != "mixed") {
				t.Fatal("multi-sample job missing", run.State)
			}
			if steps := f.count("creative_image_run_steps", "run_id=$1 AND state='pending'", run.ID); steps != pending {
				t.Fatal("unexpected write steps", steps)
			}
			receipt, err := f.service.CompleteImagePage(t.Context(), f.alice, creativeimagedoc.TileUploads{}, job.ID, pageAnswer(job, "sample", raw))
			checkLive(t, err)
			if receipt.State != taskSucceeded || f.resume(run.ID).State != RunSucceeded || imageRevision(t, f, doc) != expected {
				t.Fatal(receipt.State, string(receipt.Result))
			}
			reply := lastTool(s.request(3))
			if fields.Only && (reply["context_id"] != nil || f.count("creative_image_jobs", "id=$1 AND input ? 'history'", job.ID) != 0) {
				t.Fatal("pure observation changed the editing context", reply)
			}
			if mode == "empty" {
				if reply["sample"] != nil || fmt.Sprint(reply["sample_colors"]) != "[#123abc <nil>]" || reply["sample_note"] == nil {
					t.Fatal(reply)
				}
				return
			}
			if reply["sample"] != "#def089" {
				t.Fatal(reply)
			}
			if mode == "legacy" {
				if reply["sample_colors"] != nil || reply["sample_note"] == nil {
					t.Fatal(reply)
				}
			} else if fmt.Sprint(reply["sample_colors"]) != "[#123abc #def089]" {
				t.Fatal(reply)
			}
		})
	}
}
