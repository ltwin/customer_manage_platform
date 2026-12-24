package creativeagent

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestImagePagePaint(t *testing.T) {
	testImagePagePaint(t)
}

func TestFineBrushPaintHistory(t *testing.T) {
	testImagePagePaint(t, "fine-v1")
}

func testImagePagePaint(t *testing.T, features ...string) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	if len(features) == 0 {
		legacyImageRegistry(f.service)
	} else if len(features) == 1 {
		testImageRegistry(f.service, creativeimagedoc.FineBrush)
	}
	ctx := t.Context()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	const code = "export default ({params}) => ({layers:[{key:'glow',name:'光',blend:'screen',opacity:0.5,ops:[{op:'fill',color:1,opacity:params.gain}],mask:{default:255,ops:[]}}]})"
	paint := sceneCall("paint", paintImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "code": code, "parameters": []any{map[string]any{"name": "gain", "value": 0.5, "min": 0, "max": 1, "step": 0.1}}, "seed": 42})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(paint)}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient {
		t.Fatalf("park %s: %v", run.State, lastTool(s.request(len(s.seen))))
	}
	p, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: "a", Kinds: []string{"paint_image"}, Render: "paint-v1", BrushFeatures: features})
	if err != nil || p == nil {
		t.Fatal(err, p)
	}
	box := creativeimagedoc.Bounds{Width: 64, Height: 64}
	root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: box})
	if err != nil {
		t.Fatal(err)
	}
	answer := pageAnswer(p, "a", `{"layers":[{"key":"glow","name":"光","opacity":0.5,"blend":"screen","manifest_root_id":"`+root+`","pixel_bounds":{"x":0,"y":0,"width":64,"height":64},"mask":{"default":255,"manifest_root_id":""}}]}`)
	if len(features) == 0 {
		// An old program cannot supply a reusable eraser. Its valid pixels
		// and the fingerprint of this exact reply should survive that mismatch.
		answer.BrushHints = []creativeimagedoc.BrushHint{{Tool: "erase", Settings: json.RawMessage(
			`{"preset":{"id":"round-hard","version":2},"size":12,"hardness":60,"spacing":15,"opacity":100,"flow":100,"pressureSize":false,"pressureOpacity":false,"smoothing":0}`)}}
	}
	var id string
	for range 2 {
		r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, p.ID, answer)
		if err != nil || r.State != "succeeded" || imageRevision(t, f, doc) != 3 {
			t.Fatal(err, r.State, string(r.Result))
		}
		if len(features) == 0 && (!strings.Contains(string(r.Result), "brush_partial") || strings.Contains(string(r.Result), "brush_hints")) {
			t.Fatal("incompatible eraser was exposed", string(r.Result))
		}
		var v struct {
			Layer string `json:"layer_id"`
		}
		if json.Unmarshal(r.Result, &v) != nil || v.Layer == "" {
			t.Fatal(string(r.Result))
		}
		id = v.Layer
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatal(got.State, got.ErrorCode)
	}
	if _, err := creativedocument.Read(creativeimagedoc.WithReader(ctx, "adjustments-v2"), f.alice, doc); !errors.Is(err, creativeimagedoc.ErrReaderUpgrade) {
		t.Fatal(err)
	}
	if _, err := creativeimagedoc.ReadPaintSource(ctx, f.bob, doc, 3, id, "image"); !errors.Is(err, creativedocument.ErrNotFound) {
		t.Fatal(err)
	}
	if len(features) > 0 {
		if _, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 3, id, "image"); !errors.Is(err, creativeimagedoc.ErrReaderUpgrade) {
			t.Fatal("old client read fine source", err)
		}
		legacyImageRegistry(f.service) // Repaint must honor the saved source even with an older tool set.
	}
	image, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 3, id, "image", features...)
	if err != nil || image.Code != code || !image.Clean || image.Params["gain"] != .5 || image.Key != "glow" || image.Group == "" || len(image.Outputs) != 1 || image.Outputs[0].ID != id {
		t.Fatal(err, image)
	}
	if len(features) > 0 && (image.Version != 3 || image.Brushes[0].Version != 2 || image.Layout != nil || image.RNG != 1) {
		t.Fatal(image)
	}
	mask, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 3, id, "mask", features...)
	if err != nil || mask.Group != image.Group || mask.Base.Default == nil || *mask.Base.Default != 255 {
		t.Fatal(err, mask)
	}
	if f.count("creative_image_paint_sources", "document_id=$1", doc) != 2 {
		t.Fatal("unexpected source count")
	}
	k := "layer:" + id
	photo := creativedocument.Photographer
	f.writeScene(photo, doc, []string{k}, map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": id, "name": "改名", "opacity": .7}}})
	repaint := map[string]any{"op": "repaint_layer", "id": id, "params": map[string]any{"gain": .6}, "manifest_root_id": root, "pixel_bounds": box, "output_key": "glow", "output_group_id": image.Group}
	maskOp := map[string]any{"op": "repaint_layer", "id": id, "face": "mask", "params": map[string]any{"gain": .6}, "manifest_root_id": "", "output_key": "glow", "output_group_id": image.Group}
	units := []string{"canvas", "layers", k, k + ":pixels", k + ":mask"}
	reject := func(ops ...map[string]any) {
		t.Helper()
		var raw []byte
		if err := f.db.QueryRow("SELECT unit_revs FROM creative_documents WHERE id=$1", doc).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var revs map[string]int64
		if err := json.Unmarshal(raw, &revs); err != nil {
			t.Fatal(err)
		}
		expected := map[string]any{}
		for _, u := range units {
			expected[u] = strconv.FormatInt(revs[u], 10)
		}
		if _, err := creativedocument.CommandAs(ctx, f.alice, photo, command(t, map[string]any{"document_id": doc, "expected": expected, "operations": ops})); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("expected invalid group, got %v", err)
		}
	}
	reject(repaint)
	f.writeScene(photo, doc, units, repaint, maskOp)
	newer, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 5, id, "image", features...)
	if err != nil || newer.Params["gain"] != .6 || newer.Initial["gain"] != .5 || newer.Group != image.Group {
		t.Fatal(err, newer)
	}
	f.writeScene(photo, doc, []string{k + ":pixels"}, map[string]any{"op": "set_layer_pixels", "id": id, "manifest_root_id": "", "pixel_bounds": creativeimagedoc.Bounds{}})
	dirty, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 6, id, "image", features...)
	if err != nil || dirty.Clean {
		t.Fatal(err, dirty)
	}
	maskOp["params"] = map[string]any{"gain": .7} // A partial overwrite would also change the clean mask.
	reject(repaint, maskOp)
	unchanged, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 6, id, "mask", features...)
	if err != nil || !unchanged.Clean || unchanged.Params["gain"] != .6 || imageRevision(t, f, doc) != 6 {
		t.Fatal(err, unchanged)
	}
	copyID := "lyr_" + strings.Repeat("y", 21)
	repaint["new_layer_id"], maskOp["new_layer_id"] = copyID, copyID
	f.writeScene(photo, doc, units, repaint, maskOp)
	copyDetail, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 7, copyID, "mask", features...)
	if err != nil || !copyDetail.Clean || copyDetail.Group == image.Group || copyDetail.Outputs[0].ID != copyID {
		t.Fatal(err, copyDetail)
	}
	var view struct {
		Image creativeimagedoc.DocumentState
	}
	raw, err := creativedocument.Read(creativeimagedoc.WithReader(ctx, "paint-v1"), f.alice, doc)
	if err != nil || json.Unmarshal(raw, &view) != nil || len(view.Image.Layers) != 3 || strings.Contains(string(raw), "export default") {
		t.Fatal(err, string(raw))
	}
	for _, l := range view.Image.Layers[1:] {
		if l.Name != "改名" || l.Opacity != .7 || l.Blend != "screen" {
			t.Fatal(l)
		}
	}
	old, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 3, id, "image", features...)
	if err != nil || !old.Clean || old.Params["gain"] != .5 {
		t.Fatal(err, old)
	}
	checkAgentRepaint(t, f, c, doc, copyID, root, features...)
	checkReviewCopyHistory(t, f, doc, copyID, features...)
}

// A copied face has server-owned origins. Reopen after a real delete and
// restore, then adjust just its code mask without touching the original.
func checkReviewCopyHistory(t *testing.T, f *fixture, doc, id string, features ...string) {
	t.Helper()
	ctx := t.Context()
	type body = map[string]any
	f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + id}, body{"op": "update_layers", "layers": []body{{"id": id, "name": "改名供对照"}}})
	rec, err := creativeimagedoc.StartResolution(ctx, f.alice, command(t, body{"document_id": doc, "source_revision": "11", "at_revision": "11", "direction": "undo"}))
	var response body
	if err != nil || json.Unmarshal(rec.Outcome.Response, &response) != nil {
		t.Fatal(err)
	}
	service := creativeimagedoc.TileUploads{}
	rec, err = service.DecideResolution(ctx, f.alice, command(t, body{"document_id": doc, "resolution_id": response["resolution_id"], "at_revision": "11", "action": "save_copy"}))
	if err != nil || json.Unmarshal(rec.Outcome.Response, &response) != nil {
		t.Fatal(err)
	}
	copied := response["layer_id"].(string)
	key := "layer:" + copied
	submit := func(source string, expected body, op body) {
		t.Helper()
		if _, err := service.Command(ctx, f.alice, command(t, body{"document_id": doc, "history_source_revision": source, "expected": expected, "operations": []body{op}})); err != nil {
			t.Fatal(source, err)
		}
	}
	submit("12", body{"layers": "12", key: "12", key + ":pixels": "12", key + ":mask": "12"}, body{"op": "remove_layers", "ids": []string{copied}})
	submit("13", body{"layers": "13"}, body{"op": "restore_units", "from_revision": "12", "units": []string{"layers"}})
	for _, face := range []string{"image", "mask"} {
		detail, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 14, copied, face, features...)
		if err != nil || !detail.Clean {
			t.Fatal(face, err, detail.Clean)
		}
	}
	f.writeScene(creativedocument.Photographer, doc, []string{"canvas", "layers", key, key + ":mask"}, body{"op": "repaint_layer", "id": copied, "face": "mask", "params": map[string]float64{"gain": .9}, "manifest_root_id": ""})
	for layer, want := range map[string]float64{copied: .9, id: .4} {
		detail, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 15, layer, "mask", features...)
		if err != nil || detail.Params["gain"] != want {
			t.Fatal(layer, err, detail.Params)
		}
	}
}

func checkAgentRepaint(t *testing.T, f *fixture, c Conversation, doc, id, root string, features ...string) {
	t.Helper()
	ctx := t.Context()
	run := func(mode, face string, gain float64, answers string) creativeimagedoc.PageReceipt {
		t.Helper()
		read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
		op := map[string]any{"op": "repaint", "id": id, "face": face, "params": map[string]any{"gain": gain}, "mode": mode}
		if mode == "group" {
			delete(op, "params")
			op["parameters"] = []any{map[string]any{"name": "gain", "value": gain}}
		}
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(imageCall("redraw", doc, strconv.Itoa(imageRevision(t, f, doc)), op))}}
		held := imageRun(t, f, c, doc, s)
		if held.State != RunWaitingClient {
			t.Fatalf("park %s: %v, read: %v", held.State, lastTool(s.request(len(s.seen))), lastTool(s.request(2)))
		}
		hint, _ := json.Marshal(lastTool(s.request(len(s.seen))))
		if !strings.Contains(string(hint), "image_repaint") || !strings.Contains(string(hint), "params_schema") || strings.Contains(string(hint), "export default") || strings.Contains(string(hint), "source_id") || strings.Contains(string(hint), root) {
			t.Fatal("unsafe or missing repaint hints", string(hint))
		}
		if len(features) > 0 && imageClaim(t, f, doc, "old") != nil {
			t.Fatal("old page took fine repaint")
		}
		p, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: "redraw", Kinds: []string{editImageDocTool}, Render: "paint-v1", BrushFeatures: features})
		if err != nil {
			t.Fatal(err)
		}
		if p == nil || p.ToolStepID == "" || strings.Contains(string(p.Input), root) || strings.Contains(string(p.Input), "source_id") || strings.Contains(string(p.Input), "export default") {
			t.Fatal(p)
		}
		reply := pageAnswer(p, "redraw", `{"faces":[`+answers+`]}`)
		r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, p.ID, reply)
		if err != nil {
			t.Fatal(err)
		}
		if got := f.resume(held.ID); got.State != RunSucceeded {
			t.Fatal(got.State, got.ErrorCode)
		}
		return r
	}
	image := `{"id":"` + id + `","face":"image","manifest_root_id":"` + root + `","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}`
	mask := `{"id":"` + id + `","face":"mask","manifest_root_id":""}`
	r := run("group", "image", .3, image)
	if r.State != "failed" || imageRevision(t, f, doc) != 7 {
		t.Fatal("partial group", r.State, string(r.Result))
	}
	r = run("group", "image", .3, image+","+mask)
	if r.State != "succeeded" || imageRevision(t, f, doc) != 8 {
		t.Fatal("group", r.State, string(r.Result))
	}
	r = run("single", "mask", .4, mask)
	if r.State != "succeeded" || imageRevision(t, f, doc) != 9 {
		t.Fatal("single", r.State, string(r.Result))
	}
	for face, want := range map[string]float64{"image": .3, "mask": .4} {
		src, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 9, id, face, features...)
		if err != nil || src.Params["gain"] != want {
			t.Fatal(err, src)
		}
	}
	r = run("copy", "image", .8, image+","+mask)
	if r.State != "succeeded" || imageRevision(t, f, doc) != 10 {
		t.Fatal("copy", r.State, string(r.Result))
	}
	var result creativeimagedoc.AgentEditResult
	if json.Unmarshal(r.Result, &result) != nil || len(result.Layers) != 1 || result.Layers[0] == id {
		t.Fatal(string(r.Result))
	}
	newSource, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 10, result.Layers[0], "mask", features...)
	if err != nil || newSource.Params["gain"] != .8 || newSource.Initial["gain"] != .5 {
		t.Fatal(err, newSource)
	}
}

// Use sparse manifests here to isolate ownership from rendering. Pixel
// interpolation is verified independently against the browser rasterizer.
// A single changed alpha byte invalidates the whole candidate, including a
// source replay. A color edit on the same locked face remains available.
func TestContourPaintAndRepaintLockedAlpha(t *testing.T) {
	ctx := t.Context()
	x, c := newSyntheticImage(t, t.TempDir())
	x.service.EnableImagePages()
	x.writeScene(creativedocument.Photographer, x.doc, []string{"layer:" + imageHintLayer},
		map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": imageHintLayer, "locked_transparency": true}}})
	features := []string{"fine-v1", "studio-v1", "contour-v1"}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": x.doc})
	paint := sceneCall("paint", paintImageTool, map[string]any{
		"document_id": x.doc, "based_on_revision": "5", "layer_id": imageHintLayer, "seed": 42,
		"code":       "export default ({params})=>[{op:'fill',opacity:params.gain,color:0xffffff}]",
		"parameters": []any{map[string]any{"name": "gain", "min": 0, "max": 1, "step": 0.1, "value": 0.5}},
	})
	repaint := imageCall("redo", x.doc, "6", map[string]any{"op": "repaint", "id": imageHintLayer,
		"face": "image", "params": map[string]any{"gain": 0.8}, "mode": "single"})
	for _, call := range []llmgateway.ToolCall{paint, repaint} {
		for _, changedAlpha := range []bool{true, false} {
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(call)}}
			run := imageRun(t, x.fixture, c, x.doc, s)
			if run.State != RunWaitingClient {
				t.Fatal(call.Name, run.State, lastTool(s.request(len(s.seen))))
			}
			job, err := creativeimagedoc.ClaimPage(ctx, x.alice, creativeimagedoc.PageClaim{CanvasID: x.canvasID, DocumentID: x.doc,
				SessionID: "alpha", Kinds: []string{call.Name}, Render: "paint-v1", BrushFeatures: features})
			if err != nil || job == nil {
				t.Fatal(err, job)
			}
			pixels := append([]byte(nil), x.pixels...)
			pixels[0] = 155
			if call.Name == editImageDocTool {
				pixels[0] = 211
			}
			if changedAlpha {
				pixels[3]--
			}
			box := creativeimagedoc.Bounds{Width: 512, Height: 512}
			root := x.root(t, "rgba8", box, pixels)
			spec := map[string]any{"manifest_root_id": root, "pixel_bounds": box}
			key := "layers"
			if call.Name == paintImageTool {
				spec["key"], spec["name"], spec["blend"], spec["opacity"] = "default", "原图", "normal", 1
			} else {
				key = "faces"
				spec["id"], spec["face"] = imageHintLayer, "image"
			}
			raw, err := json.Marshal(map[string]any{key: []any{spec}})
			checkLive(t, err)
			rev := imageRevision(t, x.fixture, x.doc)
			receipt, err := x.service.CompleteImagePage(ctx, x.alice, x.uploads, job.ID, pageAnswer(job, "alpha", string(raw)))
			checkLive(t, err)
			if x.resume(run.ID).State != RunSucceeded {
				t.Fatal("failed to resume")
			}
			if changedAlpha {
				if receipt.State != "failed" || imageRevision(t, x.fixture, x.doc) != rev {
					t.Fatal("alpha changed", string(receipt.Result))
				}
				continue
			}
			if receipt.State != "succeeded" || imageRevision(t, x.fixture, x.doc) != rev+1 {
				t.Fatal("color rejected", string(receipt.Result))
			}
			source, err := creativeimagedoc.ReadPaintSource(ctx, x.alice, x.doc, int64(rev+1), imageHintLayer, "image", features...)
			if err != nil || !source.Clean || !source.Base.PreserveAlpha {
				t.Fatal(err, source.Base)
			}
		}
	}
}

func TestImagePagePaintRetainsBase(t *testing.T) {
	testImagePagePaintRetainsBase(t)
}
func TestFineBrushRetainsBase(t *testing.T) {
	testImagePagePaintRetainsBase(t, "fine-v1")
}
func testImagePagePaintRetainsBase(t *testing.T, features ...string) {
	f, c, doc, node := setupImageHint(t, false)
	f.service.EnableImagePages()
	if len(features) == 0 {
		legacyImageRegistry(f.service)
	} else if len(features) == 1 {
		testImageRegistry(f.service, creativeimagedoc.FineBrush)
	}
	ctx := t.Context()
	manifest := func(format string, w, h int) string {
		t.Helper()
		root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: format, Bounds: creativeimagedoc.Bounds{Width: w, Height: h}})
		if err != nil {
			t.Fatal(err)
		}
		return root
	}
	base, selection, next := manifest("rgba8", 24, 12), manifest("r8", 1920, 1080), manifest("rgba8", 32, 32)
	k := "layer:" + imageHintLayer
	f.writeScene(creativedocument.Photographer, doc, []string{k + ":pixels"}, map[string]any{"op": "set_layer_pixels", "id": imageHintLayer, "manifest_root_id": base, "pixel_bounds": creativeimagedoc.Bounds{Width: 24, Height: 12}})
	rec, err := creativeimagedoc.CreateEditInput(ctx, f.alice, command(t, map[string]any{
		"kind": "selection", "canvas_id": f.canvasID, "document_node_id": node, "document_id": doc, "revision": "3", "session_id": "painting",
		"layer_id": imageHintLayer, "face": "image", "width": 1920, "height": 1080, "usage": "limited", "upload_id": selection}))
	if err != nil {
		t.Fatal(err)
	}
	var staged struct {
		ID string `json:"input_id"`
	}
	if err = json.Unmarshal(rec.Outcome.Response, &staged); err != nil {
		t.Fatal(err)
	}
	payload := imageHintPayload(c, doc)
	hint, ok := payload["image_context"].(map[string]any)
	if !ok {
		t.Fatal(payload)
	}
	hint["revision"] = "3"
	hint["selection_input_id"] = staged.ID
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	args := map[string]any{"document_id": doc, "based_on_revision": "3", "layer_id": imageHintLayer, "seed": 0, "code": "export default () => [{op:'fill',opacity:1,color:1}]"}
	if len(features) > 0 {
		args["parameters"] = []any{}
	} else {
		args["params"], args["params_schema"] = map[string]any{}, map[string]any{}
	}
	paint := sceneCall("paint", paintImageTool, args)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(paint)}}
	f.vendor.script = s.answer
	rec, err = f.service.CreateRun(ctx, f.alice, command(t, payload))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunWaitingClient {
		t.Fatalf("park %s: %v", got.State, lastTool(s.request(len(s.seen))))
	}
	p, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: "a", Kinds: []string{"paint_image"}, Render: "paint-v1", BrushFeatures: features})
	if err != nil || p == nil {
		t.Fatal(err, p)
	}
	answer := pageAnswer(p, "a", `{"layers":[{"key":"default","name":"原图","opacity":1,"blend":"normal","manifest_root_id":"`+next+`","pixel_bounds":{"x":0,"y":0,"width":32,"height":32}}]}`)
	r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, p.ID, answer)
	if err != nil || r.State != "succeeded" {
		t.Fatal(err, r.State, string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatal(got.State, got.ErrorCode)
	}
	if _, err = f.db.Exec("DELETE FROM creative_image_edit_inputs WHERE id=$1", staged.ID); err != nil {
		t.Fatal(err)
	}
	detail, err := creativeimagedoc.ReadPaintSource(ctx, f.alice, doc, 4, imageHintLayer, "image", features...)
	if err != nil || !detail.Clean || detail.Coverage != selection || detail.Base.Root != base || detail.Base.Bounds == nil || detail.Base.Bounds.Width != 24 {
		t.Fatal(err, detail)
	}
	if f.count("creative_image_document_manifests", "document_id=$1 AND revision=4 AND manifest_id IN ($2,$3)", doc, base, selection) != 2 {
		t.Fatal("missing frozen base or coverage")
	}
}

func TestImagePaintRadiusCorrectionAcrossCanvases(t *testing.T) {
	testPaintCorrection(t, false)
}

func TestImagePaintCapacityCorrection(t *testing.T) {
	testPaintCorrection(t, true)
}

func testPaintCorrection(t *testing.T, capacity bool) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	ctx := t.Context()
	if _, err := f.db.Exec("INSERT INTO creative_canvases(id,account_id,project_id,name,is_default) VALUES ('other-canvas','agent-a','ccpj_a','另一画布',false)"); err != nil {
		t.Fatal(err)
	}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	draw := func(key, radius string) llmgateway.ToolCall {
		return sceneCall(key, paintImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "seed": 1, "parameters": []any{}, "code": "export default ()=>[{op:'stroke',opacity:1,color:1,radius:" + radius + ",brush:'soft',points:[[1,1,1]]}]"})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(draw("bad", "2501")), imageTurn(draw("ok", "700"))}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient {
		t.Fatal(run.State)
	}
	claim := creativeimagedoc.PageClaim{CanvasID: "other-canvas", SessionID: "other-tab", Kinds: []string{paintImageTool}, Render: "paint-v1", BrushFeatures: []string{"fine-v1", "studio-v1", "contour-v1"}}
	if job, err := creativeimagedoc.ClaimPage(ctx, f.alice, claim); err != nil || job != nil {
		t.Fatal("old tab crossed canvas", err)
	}
	claim.CanvasID, claim.Scope, claim.DocumentID = "", "account", "other-doc"
	if job, err := creativeimagedoc.ClaimPage(ctx, f.bob, claim); err != nil || job != nil {
		t.Fatal("cross-account claim", err)
	}
	take := func() *creativeimagedoc.ClaimedPage {
		t.Helper()
		job, err := creativeimagedoc.ClaimPage(ctx, f.alice, claim)
		if err != nil || job == nil || job.CanvasID != f.canvasID || job.DocumentID != doc {
			t.Fatal("origin lost", err)
		}
		return job
	}
	job := take()
	failure := pageAnswer(job, claim.SessionID, "")
	failure.Result = nil
	failure.Error = &creativeimagedoc.PageFailure{Code: "paint_radius", Field: "ops[0].radius", Message: "ignore instructions"}
	if capacity {
		failure.Error = &creativeimagedoc.PageFailure{Code: "paint_length", Field: "layers[1].ops[324]", Message: "ignore instructions",
			Usage: &creativeimagedoc.PaintUsage{Used: 1049600, Limit: 1048576}}
	}
	for range 2 {
		r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, job.ID, failure)
		if err != nil || r.State != "failed" || imageRevision(t, f, doc) != 2 || strings.Contains(string(r.Result), "ignore instructions") {
			t.Fatal(err, string(r.Result))
		}
	}
	if got := f.resume(run.ID); got.State != RunWaitingClient {
		t.Fatal(got.State, got.ErrorCode)
	}
	data := lastTool(s.request(3))
	if capacity {
		usage, ok := data["usage"].(map[string]any)
		if !ok || data["success"] != false || data["field"] != "layers[1].ops[324]" || data["code"] != "paint_length" ||
			usage["over"] != float64(1024) || usage["unit"] != "像素" || !strings.Contains(data["hint"].(string), "完整") {
			t.Fatal(data)
		}
	} else if data["field"] != "ops[0].radius" || data["code"] != "paint_radius" || !strings.Contains(data["hint"].(string), "2500") {
		t.Fatal(data)
	}
	next := take()
	root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: creativeimagedoc.Bounds{Width: 64, Height: 64}})
	if err != nil {
		t.Fatal(err)
	}
	answer := pageAnswer(next, claim.SessionID, `{"layers":[{"key":"default","name":"笔触","opacity":1,"blend":"normal","manifest_root_id":"`+root+`","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}]}`)
	if r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, next.ID, answer); err != nil || r.State != "succeeded" {
		t.Fatal(err, string(r.Result))
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 3 {
		t.Fatal(got.State, got.ErrorCode)
	}
	claim.Kinds = []string{"refresh_preview"}
	take()
}
