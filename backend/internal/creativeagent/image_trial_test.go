package creativeagent

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/cloudwego/eino/schema"
	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type stagedTrial struct {
	*syntheticImage
	doc, root, id string
	run           Run
	job           *creativeimagedoc.ClaimedPage
	answer        creativeimagedoc.PageCompletion
	script        *script
}

func stageTrial(t *testing.T, edit bool) stagedTrial {
	t.Helper()
	return stageOnPage(t, edit, false)
}

func stageOnPage(t *testing.T, edit, attached bool) stagedTrial {
	return stageWithClaim(t, edit, attached, "", false)
}
func stageWithClaim(t *testing.T, edit, attached bool, editor string, reclaim bool) stagedTrial {
	t.Helper()
	x, c := newBrushFixture(t, t.TempDir())
	f, doc := x.fixture, x.doc
	f.service.EnableImagePages()
	call := sceneCall("trial", paintImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "code": "export default () => [{op:'fill',color:1,opacity:1}]", "parameters": []any{}, "seed": 42, "trial": true})
	if edit {
		call = sceneCall("trial", editImageDocTool, map[string]any{"document_id": doc, "based_on_revision": "2", "trial": true, "operations": []any{map[string]any{"op": "brush", "id": imageHintLayer, "face": "image", "color": "#FFFFFF", "settings": map[string]any{"size": 6}, "points": []any{map[string]any{"x": 12, "y": 14}}}}})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})), imageTurn(call)}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient {
		t.Fatalf("not queued %v %v", run.State, lastTool(s.request(len(s.seen))))
	}
	ctx := t.Context()
	claim := creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: "studio", Kinds: []string{paintImageTool, editImageDocTool}, Render: "paint-v1", BrushFeatures: []string{"fine-v1", "studio-v1", "contour-v1"}}
	claim.EditorSessionID = editor
	if attached {
		claim.CanvasID, claim.Scope, claim.Render = "", "account", "composite-v1"
	}
	p, err := creativeimagedoc.ClaimPage(ctx, f.alice, claim)
	if err != nil || p == nil {
		t.Fatal(err, p)
	}
	if reclaim {
		_, err = f.db.Exec("UPDATE creative_image_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", p.ID)
		checkLive(t, err)
		claim.SessionID, claim.EditorSessionID, claim.DocumentID = "other", "", ""
		p, err = creativeimagedoc.ClaimPage(ctx, f.alice, claim)
		if err != nil || p == nil || p.Generation != 2 {
			t.Fatal(err, p)
		}
	}
	pixels := make([]byte, 64*64*4)
	pixels[0], pixels[3] = 220, 255
	root := x.root(t, "rgba8", creativeimagedoc.Bounds{Width: 64, Height: 64}, pixels)
	result := `{"layers":[{"key":"default","name":"临时墨迹","opacity":1,"blend":"normal","manifest_root_id":"` + root + `","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}]}`
	if edit {
		result = `{"operations":[{"op":"set_layer_pixels","id":"` + imageHintLayer + `","manifest_root_id":"` + root + `","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}]}`
	}
	answer := pageAnswer(p, claim.SessionID, result)
	var id string
	for range 2 {
		r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, p.ID, answer)
		if err != nil || r.State != "succeeded" || imageRevision(t, f, doc) != 2 {
			t.Fatal(err, r.State, string(r.Result))
		}
		var v map[string]any
		if json.Unmarshal(r.Result, &v) != nil || v["document_id"] != doc || v["base_revision"] != "2" || v["written_revision"] != nil || strings.Contains(string(r.Result), root) {
			t.Fatal(string(r.Result))
		}
		got, _ := v["trial_id"].(string)
		if !strings.HasPrefix(got, "trial_") || id != "" && id != got {
			t.Fatal(v)
		}
		id = got
	}
	return stagedTrial{x, doc, root, id, run, p, answer, s}
}

func TestStudioTrialStage(t *testing.T) {
	for _, edit := range []bool{false, true} {
		x := stageTrial(t, edit)
		var held, steps, hist int
		err := x.db.QueryRow(`SELECT
  (SELECT count(*) FROM creative_image_held_manifests WHERE manifest_id=$1),
  (SELECT count(*) FROM creative_image_run_steps WHERE run_id=$2 AND state='pending'),
  (SELECT count(*) FROM creative_image_jobs WHERE run_id=$2 AND input<>'{}'::jsonb)`, x.root, x.run.ID).Scan(&held, &steps, &hist)
		if err != nil || held != 1 || steps != 0 || hist != 0 {
			t.Fatal(err, held, steps, hist)
		}
	}
}

func TestStudioTrialEndsWithAuthority(t *testing.T) {
	for _, end := range []string{"cancel", "revoke", "succeeded"} {
		t.Run(end, func(t *testing.T) {
			x := stageTrial(t, false)
			if _, err := x.db.Exec("DELETE FROM creative_image_jobs WHERE id=$1", x.job.ID); err == nil {
				t.Fatal("unpinned render")
			}
			switch end {
			case "cancel":
				_, err := x.service.CancelRun(t.Context(), x.alice, command(t, map[string]any{"run_id": x.run.ID}))
				checkLive(t, err)
			case "revoke":
				x.withdraw(x.alice)
			default:
				if got := x.resume(x.run.ID); got.State != RunSucceeded {
					t.Fatal(got.State)
				}
			}
			if x.count("creative_image_paint_trials", "id=$1", x.id) != 0 || x.count("creative_image_held_manifests", "manifest_id=$1", x.root) != 0 {
				t.Fatal("trial still held")
			}
			_, err := x.service.CompleteImagePage(t.Context(), x.alice, creativeimagedoc.TileUploads{}, x.job.ID, x.answer)
			if end != "revoke" {
				checkLive(t, err)
			}
			if x.count("creative_image_paint_trials", "id=$1", x.id) != 0 || imageRevision(t, x.fixture, x.doc) != 2 {
				t.Fatal("late reply resurrected trial")
			}
		})
	}
}

func TestStudioTrialExpiry(t *testing.T) {
	ctx := t.Context()
	x := stageTrial(t, true)
	sql, err := os.ReadFile("../platform/store/migrations/0107_creative_image_paint_trials.down.sql")
	checkLive(t, err)
	tx, err := x.db.Begin()
	checkLive(t, err)
	_, err = tx.Exec(string(sql))
	if err == nil || !strings.Contains(err.Error(), "while image paint trials exist") {
		t.Fatal("unsafe downgrade", err)
	}
	checkLive(t, tx.Rollback())
	_, err = x.db.Exec("UPDATE creative_image_paint_trials SET expires_at=clock_timestamp()+interval '1 minute'")
	checkLive(t, err)
	hold := func() error {
		return x.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			return creativeimagedoc.HoldTrialsForChoiceInTx(ctx, tx, x.run.ID, x.run.DeadlineAt)
		})
	}
	checkLive(t, hold())
	var until time.Time
	checkLive(t, x.db.QueryRow("SELECT expires_at FROM creative_image_paint_trials WHERE id=$1", x.id).Scan(&until))
	if !until.Equal(x.run.DeadlineAt) {
		t.Fatal(until, x.run.DeadlineAt)
	}
	_, err = x.db.Exec("UPDATE creative_image_paint_trials SET expires_at=clock_timestamp()-interval '1 second'")
	checkLive(t, err)
	checkLive(t, hold())
	if x.count("creative_image_paint_trials", "expires_at>clock_timestamp()") != 0 {
		t.Fatal("revived")
	}
	// Hold the decision lock while GC scans the expired row.
	pending, err := x.db.Begin()
	checkLive(t, err)
	defer func() { _ = pending.Rollback() }()
	_, err = pending.Exec("SELECT FROM creative_image_paint_trials FOR UPDATE")
	checkLive(t, err)
	sweep := func() {
		_, err := x.uploads.Media.CollectGarbage(ctx, x.alice, creativemedia.GCDelete)
		checkLive(t, err)
	}
	sweep()
	if x.count("creative_image_held_manifests", "manifest_id=$1", x.root) != 1 {
		t.Fatal("raced decision")
	}
	checkLive(t, pending.Rollback())
	sweep()
	if x.count("creative_image_held_manifests", "manifest_id=$1", x.root) != 0 {
		t.Fatal("leaked edges")
	}
}

func TestStudioTrialInspection(t *testing.T) {
	for _, edit := range []bool{false, true} {
		x := stageTrial(t, edit)
		ctx := t.Context()
		check := sceneCall("see", inspectImageTool, map[string]any{"trial_id": x.id, "backdrop": "light", "document_id": x.doc, "view": "composite", "based_on_revision": "2", "rect": map[string]int{"x": 3, "y": 5, "width": 800, "height": 600}})
		x.script.turns = append(x.script.turns, imageTurn(check))
		got := x.resume(x.run.ID)
		if got.State != RunWaitingClient {
			t.Fatal(got.State, got.ErrorCode, lastTool(x.script.request(len(x.script.seen))))
		}
		if imageClaim(t, x.fixture, x.doc, "old") != nil {
			t.Fatal("legacy page claimed a trial")
		}
		p, err := creativeimagedoc.ClaimPage(ctx, x.alice, creativeimagedoc.PageClaim{CanvasID: x.canvasID, DocumentID: x.doc, SessionID: "latest", Kinds: []string{inspectImageTool}, Render: "paint-v1", BrushFeatures: []string{"fine-v1", "studio-v1"}})
		if err != nil || p == nil || !strings.Contains(string(p.Input), x.root) || strings.Contains(string(p.Input), "export default") {
			t.Fatal(err, p)
		}
		image, upload := stageInspection(t, x.fixture, x.doc, x.node, p)
		r, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, p.ID, pageAnswer(p, "latest", `{"upload_id":"`+upload+`"}`))
		if err != nil || r.State != "succeeded" || !strings.Contains(string(r.Result), x.id) || !strings.Contains(string(r.Result), "light") {
			t.Fatal(err, string(r.Result))
		}
		if x.count("creative_image_document_previews", "document_id=$1", x.doc) != 0 || imageRevision(t, x.fixture, x.doc) != 2 {
			t.Fatal("inspection published")
		}
		if x.count("creative_agent_tool_tasks", "source_run_id=$1 AND result->>'trial_id'=$2", x.run.ID, x.id) != 2 {
			t.Fatal("trial missing from task projection")
		}
		if done := x.resume(x.run.ID); done.State != RunSucceeded {
			t.Fatal(done)
		}
		seen := false
		for _, msg := range x.script.request(4).Chat.Messages {
			for _, b := range msg.Blocks {
				if b.Kind == llmgateway.BlockImageInput && b.Image.RevisionID == image {
					seen = true
				}
			}
		}
		if !seen {
			t.Fatal("model did not receive the trial observation")
		}
	}
}

func TestStudioTrialDecision(t *testing.T) {
	for _, edit := range []bool{true, false} {
		for _, op := range []string{"apply_trial", "discard_trial"} {
			t.Run(op, func(t *testing.T) {
				x := stageTrial(t, edit)
				decide := imageCall("choose", x.doc, "2", map[string]any{"op": op, "trial_id": x.id})
				x.script.turns = append(x.script.turns, imageTurn(decide))
				got := x.resume(x.run.ID)
				if got.State != RunSucceeded {
					t.Fatal(got.State, got.ErrorCode)
				}
				last := lastTool(x.script.request(4))
				if op == "apply_trial" {
					if last["written_revision"] != "3" || imageRevision(t, x.fixture, x.doc) != 3 || x.count("creative_image_document_manifests", "manifest_id=$1 AND revision=3", x.root) != 1 || x.count("creative_image_actions", "run_id=$1", x.run.ID) != 1 {
						t.Fatal("missing original result", last)
					}
					if !edit && x.count("creative_image_paint_sources", "document_id=$1", x.doc) != 1 {
						t.Fatal("missing definition")
					}
				} else if last["discarded"] != true || last["trial_id"] != x.id || imageRevision(t, x.fixture, x.doc) != 2 {
					t.Fatal("not discarded", last)
				}
				if x.count("creative_image_paint_trials", "id=$1", x.id) != 0 || x.count("creative_image_jobs", "run_id=$1", x.run.ID) != 1 {
					t.Fatal("candidate leaked or replayed")
				}
			})
		}
	}
}

func TestStudioTrialRecheck(t *testing.T) {
	for _, edit := range []bool{false, true} {
		x := stageTrial(t, edit)
		box := creativeimagedoc.Bounds{Width: 16, Height: 16}
		data := make([]byte, 16*16*4)
		data[1], data[3] = 233, 255
		manual := x.syntheticImage.root(t, "rgba8", box, data)
		x.writeScene(creativedocument.Photographer, x.doc, []string{"layer:" + imageHintLayer + ":pixels"}, map[string]any{"op": "set_layer_pixels", "id": imageHintLayer, "manifest_root_id": manual, "pixel_bounds": box})
		reread := sceneCall("new", readImageDocTool, map[string]any{"document_id": x.doc})
		choose := imageCall("adopt", x.doc, "3", map[string]any{"op": "apply_trial", "trial_id": x.id})
		x.script.turns = append(x.script.turns, imageTurn(reread), imageTurn(choose))
		if r := x.resume(x.run.ID); r.State != RunSucceeded {
			t.Fatal(r.State)
		}
		last := lastTool(x.script.request(5))
		rev := imageRevision(t, x.fixture, x.doc)
		if edit {
			if rev != 3 || last["status"] != "conflict" {
				t.Fatal("hand edit replaced", rev, last)
			}
		} else if rev != 4 || last["written_revision"] != "4" {
			t.Fatal("unrelated target blocked", rev, last)
		}
		if x.count("creative_image_document_manifests", "manifest_id=$1 AND revision=$2", manual, rev) != 1 {
			t.Fatal("missing manual pixels")
		}
	}
}

func TestStudioTrialSharedRoots(t *testing.T) {
	x := stageTrial(t, true)
	second := sceneCall("other", paintImageTool, map[string]any{"document_id": x.doc, "based_on_revision": "2", "code": "export default () => []", "parameters": []any{}, "seed": 2, "trial": true})
	x.script.turns = append(x.script.turns, imageTurn(second))
	if r := x.resume(x.run.ID); r.State != RunWaitingClient {
		t.Fatal(r.State)
	}
	p, err := creativeimagedoc.ClaimPage(t.Context(), x.alice, creativeimagedoc.PageClaim{CanvasID: x.canvasID, DocumentID: x.doc, SessionID: "other", Kinds: []string{paintImageTool}, Render: "paint-v1", BrushFeatures: []string{"fine-v1", "studio-v1", "contour-v1"}})
	if err != nil || p == nil {
		t.Fatal(err, p)
	}
	// Two separate outputs and the first trial use the same immutable raster.
	layer := `{"key":"left","name":"左","opacity":1,"blend":"normal","manifest_root_id":"` + x.root + `","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}`
	r, err := x.service.CompleteImagePage(t.Context(), x.alice, x.uploads, p.ID, pageAnswer(p, "other", `{"layers":[`+layer+","+strings.Replace(layer, "left", "right", 1)+"]}"))
	if err != nil || r.State != "succeeded" {
		t.Fatal(err, string(r.Result))
	}
	other := stringArgument(string(r.Result), "trial_id")
	if x.id == other || other == "" || x.count("creative_image_held_manifests", "manifest_id=$1", x.root) != 2 {
		t.Fatal("independent owners")
	}
	// Releasing one choice may not drop the other one, even after staging expires.
	_, err = x.db.Exec("UPDATE creative_image_tiles SET staged_expires_at=clock_timestamp()-interval '1 second'")
	checkLive(t, err)
	x.script.turns = append(x.script.turns, imageTurn(imageCall("drop", x.doc, "2", map[string]any{"op": "discard_trial", "trial_id": x.id})),
		imageTurn(imageCall("keep", x.doc, "2", map[string]any{"op": "apply_trial", "trial_id": other})))
	if done := x.resume(x.run.ID); done.State != RunSucceeded {
		t.Fatal(done.State)
	}
	if imageRevision(t, x.fixture, x.doc) != 3 || x.count("creative_image_document_manifests", "manifest_id=$1 AND revision=3", x.root) != 2 {
		t.Fatal("failed ownership transfer", lastTool(x.script.request(len(x.script.seen))))
	}
}

func TestStudioTrialObservationIdentity(t *testing.T) {
	raw := `{"document_id":"doc","rendered_revision":"4","trial_id":"trial_A","backdrop":"light","rect":{"width":100,"height":10}}`
	source, rect := documentViewSource(inspectImageTool, raw, "{}")
	for _, other := range []string{strings.Replace(raw, "trial_A", "trial_B", 1), strings.Replace(raw, "light", "dark", 1)} {
		label, _ := documentViewSource(inspectImageTool, other, "{}")
		if rect == nil || source == label {
			t.Fatal(label)
		}
	}
	if coversFinal(&schema.Message{Content: raw}, inspectImageTool, "{}", batchReview{Doc: "doc", Revision: "4"}, nil) {
		t.Fatal("marked temporary pixels as saved")
	}
}

func TestStudioTrialEditorCheck(t *testing.T) {
	for _, manual := range []bool{true, false} {
		x := stageOnPage(t, true, true)
		choose := imageCall("adopt", x.doc, "2", map[string]any{"op": "apply_trial", "trial_id": x.id})
		x.script.turns = append(x.script.turns, imageTurn(choose))
		if r := x.resume(x.run.ID); r.State != RunWaitingClient {
			t.Fatal(r.State, lastTool(x.script.request(len(x.script.seen))))
		}
		claim := creativeimagedoc.PageClaim{SessionID: "other", DocumentID: x.doc, Scope: "account", Render: "composite-v1", Kinds: []string{editImageDocTool}, BrushFeatures: []string{"fine-v1", "studio-v1"}}
		ctx := t.Context()
		if p, err := creativeimagedoc.ClaimPage(ctx, x.alice, claim); err != nil || p != nil {
			t.Fatal("wrong tab", p, err)
		}
		claim.SessionID = "studio"
		p, err := creativeimagedoc.ClaimPage(ctx, x.alice, claim)
		if err != nil || p == nil || stringArgument(string(p.Input), "trial_ready") != x.id || strings.Contains(string(p.Input), "operations") {
			t.Fatal("expected a readiness check", p, err)
		}
		if manual {
			x.writeScene(creativedocument.Photographer, x.doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("新稿"))
		}
		answer := pageAnswer(p, "studio", `{"trial_ready":"`+x.id+`"}`)
		for range 2 {
			r, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, p.ID, answer)
			if err != nil || (r.State == "succeeded") == manual || imageRevision(t, x.fixture, x.doc) != 3 {
				t.Fatal(err, r.State, string(r.Result))
			}
		}
		n := x.count("creative_image_paint_trials", "id=$1", x.id)
		if (n == 1) != manual {
			t.Fatal(n)
		}
	}
}

// Two alternatives share the same 8K document and mask. Reopen one and
// undo it before replaying a lost completion of the exact adoption.
func TestStudioTrialBrowser(t *testing.T) {
	if os.Getenv("BRUSH_BROWSER_REHEARSAL") != "1" {
		t.Skip("local WebGPU rehearsal")
	}
	ctx := t.Context()
	x, c := newBrushFixture(t, t.TempDir())
	x.service.EnableImagePages()
	units := []string{"canvas", "layers", "layer:" + imageHintLayer}
	x.writeScene(creativedocument.Photographer, x.doc, units, map[string]any{"op": "resize_canvas", "canvas": creativeimagedoc.Canvas{Width: 8192, Height: 8192, PPI: 300, ColorSpace: "srgb8"}})
	x.writeScene(creativedocument.Photographer, x.doc, units, map[string]any{"op": "set_layer_mask", "id": imageHintLayer, "mask": map[string]any{"enabled": true, "default_fill": "white", "density": 1, "feather": 0}})
	var ops []map[string]any
	brushNode(t, "--ops", nil, &ops)
	for _, op := range ops {
		op["id"] = imageHintLayer
	}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read)}}
	for _, color := range []string{"#228bad", "#cd6699"} {
		for _, op := range ops {
			if op["op"] == "brush" && op["face"] == "image" {
				op["color"] = color
			}
		}
		s.turns = append(s.turns, imageTurn(sceneCall("try"+color[1:], editImageDocTool, map[string]any{"document_id": x.doc, "based_on_revision": "4", "operations": ops, "trial": true})))
	}
	run := imageRun(t, x.fixture, c, x.doc, s)
	claim := creativeimagedoc.PageClaim{Scope: "account", SessionID: "brush", DocumentID: x.doc, Kinds: []string{editImageDocTool}, Render: "composite-v1", BrushFeatures: []string{"fine-v1", "studio-v1"}}
	x.wires = map[string][]byte{}
	var picks []string
	var last brushBrowserResult
	for range 2 {
		if run.State != RunWaitingClient {
			t.Fatal(run.State, lastTool(s.request(len(s.seen))))
		}
		p, err := creativeimagedoc.ClaimPage(ctx, x.alice, claim)
		checkLive(t, err)
		if p == nil {
			t.Fatal("missing trial")
		}
		last = brushBrowserResult{}
		req, err := json.Marshal(map[string]any{"input": p.Input, "revision": p.Revision, "image": x.brushImageAt(t, 4)})
		checkLive(t, err)
		brushNode(t, "--adopt", req, &last)
		t.Logf("trial %d, %s", len(picks)+1, last.Report)
		r, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, p.ID, last.upload(t, x, p))
		checkLive(t, err)
		id := stringArgument(string(r.Result), "trial_id")
		if id == "" || imageRevision(t, x.fixture, x.doc) != 4 {
			t.Fatal(string(r.Result))
		}
		picks = append(picks, id)
		if len(picks) == 2 {
			if x.count("creative_image_paint_trial_manifests", "trial_id=ANY($1)", picks) != 4 {
				t.Fatal("did not hold all four faces")
			}
			s.turns = append(s.turns, imageTurn(imageCall("adopt", x.doc, "4", map[string]any{"op": "apply_trial", "trial_id": id})))
		}
		run = x.resume(run.ID)
	}
	p, err := creativeimagedoc.ClaimPage(ctx, x.alice, claim)
	checkLive(t, err)
	if p == nil || stringArgument(string(p.Input), "trial_ready") != picks[1] {
		t.Fatal("missing adoption check", run.State, lastTool(s.request(len(s.seen))))
	}
	answer := pageAnswer(p, "brush", `{"trial_ready":"`+picks[1]+`"}`)
	receipt, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, p.ID, answer)
	checkLive(t, err)
	if done := x.resume(run.ID); done.State != RunSucceeded || receipt.State != "succeeded" || imageRevision(t, x.fixture, x.doc) != 5 {
		t.Fatal(done.State, string(receipt.Result))
	}
	var saved creativeimagedoc.DocumentState
	checkLive(t, json.Unmarshal(x.brushImageAt(t, 5), &saved))
	if len(saved.Layers) != 1 || saved.Layers[0].Root != last.Reply.Operations[0]["manifest_root_id"] || saved.Layers[0].Mask.Root != last.Reply.Operations[1]["manifest_root_id"] {
		t.Fatal("other trial adopted")
	}
	x.checkBrushReopen(t, saved)
	undoAndReplayTrial(t, x, run.ID, p, answer)
}

func undoAndReplayTrial(t *testing.T, x *syntheticImage, run string, p *creativeimagedoc.ClaimedPage, answer creativeimagedoc.PageCompletion) {
	ctx := t.Context()
	plan, err := creativeimagedoc.RunChanges(ctx, x.alice, x.doc, run, "", "", "")
	checkLive(t, err)
	if plan.Pending != 0 || len(plan.Entries) != 1 {
		t.Fatal("unexpected trial in history", plan)
	}
	_, err = creativeimagedoc.DecideRun(ctx, x.alice, command(t, map[string]any{"document_id": x.doc, "run_id": run, "action": "revert", "scope": "entries", "at_revision": plan.Current, "event_seq": plan.Seq, "plan_id": plan.PlanID, "keys": []string{plan.Entries[0].Key}}))
	checkLive(t, err)
	old, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, p.ID, answer)
	checkLive(t, err)
	if stringArgument(string(old.Result), "written_revision") != "5" || imageRevision(t, x.fixture, x.doc) != 6 {
		t.Fatal("undo overwritten", string(old.Result))
	}
	var reverted creativeimagedoc.DocumentState
	checkLive(t, json.Unmarshal(x.brushImageAt(t, 6), &reverted))
	if reverted.Layers[0].Root != "" || reverted.Layers[0].Mask.Root != "" {
		t.Fatal("resurrected old pixels")
	}
}

func TestStudioTrialInspectOriginalAfterManualSave(t *testing.T) {
	x := stageTrial(t, true)
	ctx := t.Context()
	x.writeScene(creativedocument.Photographer, x.doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("后来的手改"))
	read := sceneCall("current", readImageDocTool, map[string]any{"document_id": x.doc})
	see := sceneCall("original", inspectImageTool, map[string]any{"document_id": x.doc, "based_on_revision": "3", "trial_id": x.id, "rect": map[string]int{"x": 3, "y": 5, "width": 800, "height": 600}})
	x.script.turns = append(x.script.turns, imageTurn(read), imageTurn(see))
	if r := x.resume(x.run.ID); r.State != RunWaitingClient {
		t.Fatal(r.State, lastTool(x.script.request(len(x.script.seen))))
	}
	p, err := creativeimagedoc.ClaimPage(ctx, x.alice, creativeimagedoc.PageClaim{Scope: "account", SessionID: "inspector", Render: "composite-v1", Kinds: []string{inspectImageTool}, BrushFeatures: []string{"fine-v1", "studio-v1"}})
	if err != nil || p == nil || p.Revision != 2 || strings.Contains(string(p.Input), "后来的手改") {
		t.Fatal(err, p)
	}
	_, upload := stageInspection(t, x.fixture, x.doc, x.node, p)
	r, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, p.ID, pageAnswer(p, "inspector", `{"upload_id":"`+upload+`"}`))
	if err != nil || r.State != "succeeded" || stringArgument(string(r.Result), "rendered_revision") != "2" || imageRevision(t, x.fixture, x.doc) != 3 {
		t.Fatal(err, string(r.Result))
	}
}

func TestStudioTrialNoStructuralSideEffects(t *testing.T) {
	x, c := newBrushFixture(t, t.TempDir())
	f := x.fixture
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
	build := func(ops ...map[string]any) map[string]any {
		return map[string]any{"document_id": x.doc, "based_on_revision": "2", "trial": true, "operations": ops}
	}
	brush := map[string]any{"id": imageHintLayer, "op": "brush", "points": []any{map[string]any{"x": 6, "y": 3}}}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read)}}
	for n, op := range []map[string]any{
		build(imageRenameLayer("不应生效")), build(brush, imageRenameLayer("整批拒绝")),
		build(map[string]any{"op": "set_context", "tool": "brush", "ids": []string{imageHintLayer}}),
		build(map[string]any{"op": "erase", "id": imageHintLayer}),
		{"document_id": x.doc, "based_on_revision": "2", "trial": "false", "operations": []any{brush}},
	} {
		s.turns = append(s.turns, imageTurn(sceneCall(string(rune('a'+n)), editImageDocTool, op)))
	}
	run := imageRun(t, f, c, x.doc, s)
	if run.State != RunSucceeded || imageRevision(t, f, x.doc) != 2 || f.count("creative_image_jobs", "run_id=$1", run.ID) != 0 || len(s.seen) != 7 {
		t.Fatal(run.State, len(s.seen))
	}
	for i := 3; i <= 7; i++ {
		if msg := lastTool(s.request(i)); msg["success"] != false {
			t.Fatal(i, msg)
		}
	}
}

func TestStudioTrialLaterReference(t *testing.T) {
	for _, usage := range []string{"reference", "limited"} {
		t.Run(usage, func(t *testing.T) { checkTrialSelection(t, usage) })
	}
}

func checkTrialSelection(t *testing.T, usage string) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	ctx := t.Context()
	x, c := newSyntheticImage(t, t.TempDir())
	f, doc := x.fixture, x.doc
	f.service.EnableImagePages()
	tab := uuid.NewString()
	key := tab + ":" + uuid.NewString()
	p := imageHintPayload(c, doc)
	hint := p["image_context"].(map[string]any)
	hint["revision"] = "4"
	hint["materials_version"] = 1
	hint["selection_bounds"] = creativeimagedoc.Bounds{Width: 512, Height: 512}
	hint["selection_snapshot"] = key
	read := sceneCall("read", readImageDocTool, materialArgs{"document_id": doc})
	paint := sceneCall("draw", paintImageTool, materialArgs{"document_id": doc, "based_on_revision": "4", "parameters": []any{}, "trial": true, "seed": 1, "code": "export default ()=>[{op:'fill',color:1,opacity:1}]"})
	selection := sceneCall("fetch", getImageSelectionTool, materialArgs{"document_id": doc, "based_on_revision": "4", "layer_id": imageHintLayer, "usage": usage})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(paint), imageTurn(selection)}}
	f.vendor.script = (*localScript)(s).answer
	rec, err := f.service.CreateRun(ctx, f.alice, command(t, p))
	checkLive(t, err)
	var run Run
	checkLive(t, json.Unmarshal(rec.Outcome.Response, &run))
	claim := func(kind string) *creativeimagedoc.ClaimedPage {
		run = f.resume(run.ID)
		job, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: tab, Kinds: []string{kind}, Render: "composite-v1", BrushFeatures: []string{"fine-v1", "studio-v1", "contour-v1"}})
		checkLive(t, err)
		if job == nil {
			t.Fatalf("no %s state %s %v", kind, run.State, lastTool(s.request(len(s.seen))))
		}
		return job
	}
	job := claim(paintImageTool)
	pixels := make([]byte, 64*64*4)
	pixels[0], pixels[3] = 220, 255
	root := x.root(t, "rgba8", creativeimagedoc.Bounds{Width: 64, Height: 64}, pixels)
	result := `{"layers":[{"key":"default","name":"临时墨迹","opacity":1,"blend":"normal","manifest_root_id":"` + root + `","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}]}`
	got, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, pageAnswer(job, tab, result))
	checkLive(t, err)
	if got.State != "succeeded" {
		t.Fatal("stage trial", string(got.Result))
	}
	id := stringArgument(string(got.Result), "trial_id")
	job = claim(getImageSelectionTool)
	mask := x.root(t, "r8", creativeimagedoc.Bounds{Width: 512, Height: 512}, x.mask)
	staged, err := creativeimagedoc.CreateEditInput(ctx, f.alice, command(t, materialArgs{"kind": "selection", "canvas_id": f.canvasID, "document_node_id": x.node, "document_id": doc, "revision": "4", "session_id": key, "layer_id": imageHintLayer, "face": "image", "width": 512, "height": 512, "usage": usage, "upload_id": mask}))
	checkLive(t, err)
	sid := stringArgument(string(staged.Outcome.Response), "input_id")
	got, err = f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, pageAnswer(job, tab, `{"input_id":"`+sid+`"}`))
	checkLive(t, err)
	if got.State != "succeeded" {
		t.Fatal("get reference", string(got.Result))
	}

	s.turns = append(s.turns, imageTurn(sceneCall("refresh", readImageDocTool, materialArgs{"document_id": doc})), imageTurn(imageCall("apply", doc, "4", materialArgs{"op": "apply_trial", "trial_id": id})))
	run = f.resume(run.ID)

	if usage == "limited" {
		if imageRevision(t, f, doc) != 4 || lastTool(s.request(len(s.seen)))["success"] != false {
			t.Fatal("a newly binding selection cannot silently widen the original intent")
		}
		return
	}
	if run.State != RunSucceeded || imageRevision(t, f, doc) != 5 {
		t.Error("unused reference invalidated old trial")
	}
}

func TestStudioTrialRejectBackground(t *testing.T) {
	x, c := newBrushFixture(t, t.TempDir())
	f, doc := x.fixture, x.doc
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, materialArgs{"document_id": doc})
	paint := sceneCall("draw", paintImageTool, materialArgs{"document_id": doc, "based_on_revision": "2", "parameters": []any{}, "trial": true, "run_in_background": true, "seed": 1, "code": "export default ()=>[{op:'fill',color:1,opacity:1}]"})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(paint)}}
	run := imageRun(t, f, c, doc, s)

	last := lastTool(s.request(len(s.seen)))
	if message, _ := last["message"].(string); !strings.Contains(message, "试画") || len(f.sceneTasks(run.ID)) != 0 || f.count("creative_image_jobs", "run_id=$1", run.ID) != 0 {
		t.Fatal("expected actionable refusal before enqueue", last)
	}
}

func TestStudioTrialEditorRecovery(t *testing.T) {
	for _, test := range []string{"reload", "reclaim", "reopen", "lost"} {
		t.Run(test, func(t *testing.T) {
			x := stageWithClaim(t, true, true, "editor-A", test == "reclaim")
			x.script.turns = append(x.script.turns, imageTurn(imageCall("adopt", x.doc, "2", materialArgs{"op": "apply_trial", "trial_id": x.id})))
			run := x.resume(x.run.ID)
			if test == "reclaim" {
				if run.State != RunSucceeded || imageRevision(t, x.fixture, x.doc) != 3 {
					t.Fatal("stale initial render gate", run.State)
				}
				return
			}
			if run.State != RunWaitingClient {
				t.Fatal(run.State)
			}
			claim := creativeimagedoc.PageClaim{Scope: "account", DocumentID: x.doc, SessionID: "new-page", EditorSessionID: "editor-A", Kinds: []string{editImageDocTool}, Render: "composite-v1", BrushFeatures: []string{"fine-v1", "studio-v1"}}
			if test == "reopen" {
				claim.EditorSessionID = "editor-B"
				_, err := x.db.Exec("UPDATE creative_image_jobs SET created_at=created_at-interval '5 seconds' WHERE run_id=$1 AND state='queued'", x.run.ID)
				checkLive(t, err)
			}
			job, err := creativeimagedoc.ClaimPage(t.Context(), x.alice, claim)
			if err != nil || job == nil || stringArgument(string(job.Input), "trial_editor") != "editor-A" {
				t.Fatal("missing guarded recovery", job, err)
			}
			if test == "lost" {
				_, err = x.db.Exec("UPDATE creative_image_jobs SET lease_until=clock_timestamp()-interval '1 second',created_at=created_at-interval '5 seconds' WHERE id=$1", job.ID)
				checkLive(t, err)
				claim.EditorSessionID = "editor-B"
				other, err := creativeimagedoc.ClaimPage(t.Context(), x.alice, claim)
				if err != nil || other != nil {
					t.Fatal("pending editor cannot be replaced", other, err)
				}
				return
			}
			r, err := x.service.CompleteImagePage(t.Context(), x.alice, x.uploads, job.ID, pageAnswer(job, claim.SessionID, `{"trial_ready":"`+x.id+`"}`))
			if err != nil || r.State != "succeeded" || imageRevision(t, x.fixture, x.doc) != 3 {
				t.Fatal(err, r.State, string(r.Result))
			}
		})
	}
}
