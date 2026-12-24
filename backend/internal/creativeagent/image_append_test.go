package creativeagent

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func appendCall(doc, key string, seed int) llmgateway.ToolCall {
	return sceneCall(key, paintImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "parameters": []any{}, "seed": seed, "code": "export default ()=>[{op:'fill',color:1,opacity:1}]"})
}

func paintPair(t *testing.T) (*fixture, string, Run, *script) {
	t.Helper()
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(appendCall(doc, "one", 1), appendCall(doc, "two", 2))}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient {
		t.Fatalf("unexpected %s, code=%s", run.State, run.ErrorCode)
	}
	return f, doc, run, s
}

func paintReply(t *testing.T, f *fixture, job *img.ClaimedPage, n int) img.PageCompletion {
	t.Helper()
	root, err := img.CreateManifest(t.Context(), f.alice, img.ManifestInput{DocumentID: job.DocumentID, Format: "rgba8", Bounds: img.Bounds{Width: 64 + n, Height: 64}})
	if err != nil {
		t.Fatal(err)
	}
	return pageAnswer(job, "one", fmt.Sprintf(`{"layers":[{"key":"default","name":"test%d","opacity":1,"blend":"normal","manifest_root_id":"%s","pixel_bounds":{"x":0,"y":0,"width":%d,"height":64}}]}`, n, root, 64+n))
}

func finishPaint(t *testing.T, f *fixture, job *img.ClaimedPage, n int) img.PageReceipt {
	t.Helper()
	answer := paintReply(t, f, job, n)
	var out img.PageReceipt
	for range 2 {
		r, err := f.service.CompleteImagePage(t.Context(), f.alice, img.TileUploads{}, job.ID, answer)
		if err != nil {
			t.Fatal(err)
		}
		if out.ID != "" && string(out.Result) != string(r.Result) {
			var a, b any
			if json.Unmarshal(out.Result, &a) != nil || json.Unmarshal(r.Result, &b) != nil || !reflect.DeepEqual(a, b) {
				t.Fatal("receipt changed")
			}
		}
		out = r
	}
	return out
}

func TestImageAppendOrder(t *testing.T) {
	f, doc, run, _ := paintPair(t)
	ctx := t.Context()
	first := claimPainting(t, f, doc, "one")
	var in struct{ Seed int }
	if json.Unmarshal(first.Input, &in) != nil || in.Seed != 1 {
		t.Fatal(string(first.Input))
	}
	claim := img.PageClaim{Scope: "account", SessionID: "other", Kinds: []string{paintImageTool}, Render: "paint-v1", BrushFeatures: []string{"fine-v1", "studio-v1", "contour-v1"}}
	if other, err := img.ClaimPage(ctx, f.alice, claim); err != nil || other != nil {
		t.Fatal("second tab overtook first", err)
	}
	if r := finishPaint(t, f, first, 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	second := claimPainting(t, f, doc, "one")
	if second.Revision != 2 {
		t.Fatal("frozen input changed")
	}
	if r := finishPaint(t, f, second, 2); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 4 {
		t.Fatal(got.State, got.ErrorCode)
	}
	checkPaintLayers(t, f, doc, "原图", "test1", "test2")
	plan, err := img.RunChanges(ctx, f.alice, doc, run.ID, "", "", "")
	if err != nil || plan.UndoAll == nil || len(plan.UndoAll.Keys) != 2 {
		t.Fatal(err, plan)
	}
	revertPaint(t, f, plan)
	checkPaintLayers(t, f, doc, "原图")
}

func checkPaintLayers(t *testing.T, f *fixture, doc string, want ...string) {
	t.Helper()
	raw, err := creativedocument.Read(img.WithReader(t.Context(), "paint-v1"), f.alice, doc)
	var current struct{ Image img.DocumentState }
	if err != nil || json.Unmarshal(raw, &current) != nil || len(current.Image.Layers) != len(want) {
		t.Fatalf("layers: %v, %d", err, len(current.Image.Layers))
	}
	for i, l := range current.Image.Layers {
		if l.Name != want[i] || i > 0 && (l.Paint == nil || !l.Paint.Clean || l.Order <= current.Image.Layers[i-1].Order) {
			t.Fatal(i, l)
		}
	}
}

func revertPaint(t *testing.T, f *fixture, p img.RunChangesPage) {
	t.Helper()
	_, err := img.DecideRun(t.Context(), f.alice, command(t, map[string]any{"document_id": p.DocumentID, "run_id": p.RunID, "scope": "run", "action": "revert", "at_revision": p.Current, "event_seq": p.Seq, "plan_id": p.PlanID, "keys": p.UndoAll.Keys}))
	if err != nil {
		t.Fatal(err)
	}
}

func TestImageAppendManualBarrier(t *testing.T) {
	f, doc, run, s := paintPair(t)
	first := claimPainting(t, f, doc, "one")
	if r := finishPaint(t, f, first, 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	second := claimPainting(t, f, doc, "one")
	f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("手动改名"))
	r := finishPaint(t, f, second, 2)
	if r.State != taskFailed {
		t.Fatal(string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatal(got.State)
	}
	out := lastTool(s.request(3))
	if out["status"] != "conflict" || out["based_on_revision"] != "2" || out["revision"] != "4" || out["changes"] == nil || !strings.Contains(fmt.Sprint(out), "read_image_doc") || !strings.Contains(fmt.Sprint(out), imageHintLayer) {
		t.Fatal(out)
	}
	if !strings.Contains(fmt.Sprint(out), "name") || strings.Contains(fmt.Sprint(out), "手动改名") {
		t.Fatal("expected field names only", out)
	}
	checkPaintLayers(t, f, doc, "手动改名", "test1")
}

func TestImageAppendThenSyncEdit(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(appendCall(doc, "one", 1), imageCall("rename", doc, "2", imageRenameLayer("后改名"))),
		imageTurn(sceneCall("reread", readImageDocTool, map[string]any{"document_id": doc})),
		imageTurn(imageCall("retry", doc, "3", imageRenameLayer("后改名")))}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient || imageRevision(t, f, doc) != 2 {
		t.Fatal("synchronous edit overtook paint", run.State)
	}
	if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 4 {
		t.Fatal(got.State, got.ErrorCode, lastTool(s.request(3)))
	}
	if v := lastTool(s.request(3)); v["status"] != "conflict" || v["revision"] != "3" {
		t.Fatal(v)
	}
	checkPaintLayers(t, f, doc, "后改名", "test1")
}

func TestImageAppendLateAfterRevert(t *testing.T) {
	f, doc, run, _ := paintPair(t)
	ctx := t.Context()
	if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	second := claimPainting(t, f, doc, "one")
	answer := paintReply(t, f, second, 2)
	plan, err := img.RunChanges(ctx, f.alice, doc, run.ID, "", "", "")
	if err != nil || plan.UndoAll == nil || len(plan.UndoAll.Keys) != 1 {
		t.Fatal(err, plan)
	}
	revertPaint(t, f, plan)
	r, err := f.service.CompleteImagePage(ctx, f.alice, img.TileUploads{}, second.ID, answer)
	if !errors.Is(err, img.ErrPageLease) && (err != nil || r.State != taskFailed) {
		t.Fatal(err, string(r.Result))
	}
	checkPaintLayers(t, f, doc, "原图")
}

func TestImageAppendPageDependencies(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	selectShape := func(shape string) llmgateway.ToolCall {
		return imageCall(shape, doc, "2", map[string]any{"op": "select", "shape": shape})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(selectShape("all"), selectShape("none"))}}
	run := imageRun(t, f, c, doc, s)
	for i := range 2 {
		if run.State != RunWaitingClient || f.count("creative_image_jobs", "run_id=$1", run.ID) != i+1 {
			t.Fatal(i, run.State, run.ErrorCode)
		}
		job := imageClaim(t, f, doc, "a")
		if job == nil || (i == 1 && !strings.Contains(string(job.Input), "all")) {
			t.Fatal("previous selection missing", job)
		}
		r, err := f.service.CompleteImagePage(t.Context(), f.alice, img.TileUploads{}, job.ID, pageAnswer(job, "a", `{"operations":[]}`))
		if err != nil || r.State != taskSucceeded {
			t.Fatal(err, string(r.Result))
		}
		run = f.resume(run.ID)
	}
	if run.State != RunSucceeded || imageRevision(t, f, doc) != 2 {
		t.Fatal(run.State, run.ErrorCode)
	}
}

func TestImageAppendOtherDocument(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	node := "cwnode_" + uuid.NewString()
	_, err := creativecanvas.AddNode(t.Context(), f.alice, command(t, creativecanvas.AddNodeInput{CanvasID: f.canvasID, NodeID: node, TypeKey: img.NodeTypeKey, Title: "图二", ExpectedTopologyRevision: 2}))
	if err != nil {
		t.Fatal(err)
	}
	var other string
	if err = f.alice.QueryRow(t.Context(), "creative_nodes", "document_id", "id=$2", node).Scan(&other); err != nil {
		t.Fatal(err)
	}
	f.writeScene(creativedocument.Photographer, other, []string{"meta"}, map[string]any{"op": "rename", "title": "图二新名称"})
	read := func(d string) llmgateway.ToolCall {
		return sceneCall(d, readImageDocTool, map[string]any{"document_id": d})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read(doc), read(other)), imageTurn(appendCall(doc, "one", 1), appendCall(doc, "two", 2), appendCall(other, "other", 3)),
	}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient {
		t.Fatal(run.State, run.ErrorCode)
	}
	first := claimPainting(t, f, doc, "one")
	parallel := claimPainting(t, f, doc, "one")
	if first.DocumentID != doc || parallel.DocumentID != other {
		t.Fatal("per-document order or concurrency lost")
	}
	if r := finishPaint(t, f, parallel, 3); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	if r := finishPaint(t, f, first, 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), 2); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, other) != 3 {
		t.Fatal(got.State)
	}
}

func TestImageAppendSameValueProtection(t *testing.T) {
	f, doc, _, _ := paintPair(t)
	if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	second := claimPainting(t, f, doc, "one")
	op := uuid.NewString()
	coverage := []byte{0, 0, 0, 0, 1, 0}
	proof, err := img.CreateEditInput(t.Context(), f.alice, command(t, map[string]any{
		"document_id": doc, "kind": "evidence", "revision": "3", "read_revision": "3", "session_id": "brush", "layer_id": imageHintLayer,
		"face": "image", "target_operation_id": op, "coverage": coverage, "upload_id": fmt.Sprintf("cov_%x", sha256.Sum256(coverage)),
	}))
	if err != nil {
		t.Fatal(err)
	}
	var input struct {
		ID string `json:"input_id"`
	}
	if err = json.Unmarshal(proof.Outcome.Response, &input); err != nil {
		t.Fatal(err)
	}
	c := command(t, map[string]any{"document_id": doc, "layer_id": imageHintLayer, "face": "image", "revision": "3", "evidence_id": input.ID})
	c.OperationID = op
	if _, err = img.ProtectStroke(t.Context(), f.alice, c); err != nil {
		t.Fatal(err)
	}
	if r := finishPaint(t, f, second, 2); r.State != taskFailed || !strings.Contains(string(r.Result), "protection") {
		t.Fatal(string(r.Result))
	}
	if imageRevision(t, f, doc) != 3 {
		t.Fatal("same-value protection did not survive")
	}
	checkPaintLayers(t, f, doc, "原图", "test1")
}

func TestImageAppendAfterBackground(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	bg := sceneCall("bg", paintImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "parameters": []any{}, "seed": 1, "code": "export default ()=>[{op:'fill',color:1,opacity:1}]", "run_in_background": true})
	rename := imageCall("title", doc, "2", map[string]any{"op": "rename", "title": "绘画完成"})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(bg, rename)}}
	run := imageRun(t, f, c, doc, s)
	sweep := func() {
		if err := f.service.sweepRun(t.Context(), f.alice, run.ID); err != nil {
			t.Fatal(err)
		}
	}
	sweep()
	if run.State != RunWaitingClient || imageRevision(t, f, doc) != 2 || f.count("creative_agent_runs", "id=$1 AND state='waiting_client'", run.ID) != 1 {
		t.Fatal("did not wait for background paint", run.State)
	}
	if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), 1); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	sweep()
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 4 {
		t.Fatal(got.State, got.ErrorCode, lastTool(s.request(3)))
	}
}

func TestImageAppendChain(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(appendCall(doc, "a", 1)), imageTurn(appendCall(doc, "b", 2), appendCall(doc, "c", 3))}}
	run := imageRun(t, f, c, doc, s)
	first := claimPainting(t, f, doc, "one")
	var layers []map[string]any
	names := []string{"原图"}
	for i := 1; i <= 8; i++ {
		var v struct{ Layers []map[string]any }
		if err := json.Unmarshal(paintReply(t, f, first, i).Result, &v); err != nil {
			t.Fatal(err)
		}
		layer := v.Layers[0]
		layer["key"] = fmt.Sprintf("part%d", i)
		names = append(names, fmt.Sprintf("test%d", i))
		layers = append(layers, layer)
	}
	raw, err := json.Marshal(map[string]any{"layers": layers})
	if err != nil {
		t.Fatal(err)
	}
	if r, err := f.service.CompleteImagePage(t.Context(), f.alice, img.TileUploads{}, first.ID, pageAnswer(first, "one", string(raw))); err != nil || r.State != taskSucceeded {
		t.Fatal(err, string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunWaitingClient {
		t.Fatal(got.State, got.ErrorCode, lastTool(s.request(4)))
	}
	for n := 9; n <= 10; n++ {
		if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), n); r.State != taskSucceeded {
			t.Fatal(string(r.Result))
		}
		names = append(names, fmt.Sprintf("test%d", n))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 5 {
		t.Fatal(got.State, got.ErrorCode)
	}
	checkPaintLayers(t, f, doc, names...)
}

func TestImageAppendHumanLayer(t *testing.T) {
	f, doc, run, s := paintPair(t)
	// A later attempt using the stale read must be rejected before rendering.
	s.turns = append(s.turns, imageTurn(appendCall(doc, "stale", 3)))
	first := claimPainting(t, f, doc, "one")
	layer := img.Layer{ID: "lyr_000000000000000000001", Kind: "pixel", Name: "手工图层", Order: 1, Visible: true, Color: "none", Blend: "normal", Fill: 1, Opacity: 1}
	f.writeScene(creativedocument.Photographer, doc, []string{"layers"}, map[string]any{"op": "add_layers", "layers": []img.Layer{layer}})
	for i := 1; i <= 2; i++ {
		job := first
		if i == 2 {
			job = claimPainting(t, f, doc, "one")
		}
		r := finishPaint(t, f, job, i)
		if r.State != taskFailed || !strings.Contains(string(r.Result), layer.ID) {
			t.Fatal(string(r.Result))
		}
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 3 || f.count("creative_image_actions", "run_id=$1", run.ID) != 0 {
		t.Fatal(got.State, got.ErrorCode)
	}
	raw, err := creativedocument.Read(img.WithReader(t.Context(), "paint-v1"), f.alice, doc)
	if err != nil || !strings.Contains(string(raw), layer.Name) {
		t.Fatal("manual layer lost", err)
	}
	out := lastTool(s.request(4))
	if out["status"] != "conflict" || out["revision"] != "3" || !strings.Contains(fmt.Sprint(out), layer.ID) || f.count("creative_image_jobs", "run_id=$1", run.ID) != 2 {
		t.Fatal("expected actionable refusal before job creation", out)
	}
}

func TestImageAppendAfterFailure(t *testing.T) {
	f, doc, run, _ := paintPair(t)
	first := claimPainting(t, f, doc, "one")
	in := img.PageCompletion{PageLease: img.PageLease{SessionID: "one", Token: first.Token, Generation: first.Generation}, Error: &img.PageFailure{Code: "paint_empty", Message: "empty"}}
	if r, err := f.service.CompleteImagePage(t.Context(), f.alice, img.TileUploads{}, first.ID, in); err != nil || r.State != taskFailed {
		t.Fatal(err, string(r.Result))
	}
	if r := finishPaint(t, f, claimPainting(t, f, doc, "one"), 2); r.State != taskSucceeded {
		t.Fatal(string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 3 {
		t.Fatal(got.State, got.ErrorCode)
	}
	checkPaintLayers(t, f, doc, "原图", "test2")
}
