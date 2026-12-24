package creativeagent

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestImagePositionReuse(t *testing.T) {
	t.Run("v2", func(t *testing.T) { testImagePositionReuse(t, 2) })
	t.Run("v3", func(t *testing.T) { testImagePositionReuse(t, 3) })
}
func testImagePositionReuse(t *testing.T, version int) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	if version == 2 {
		legacyImageRegistry(f.service)
	}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	paint := func(rev, from string) llmgateway.ToolCall {
		args := map[string]any{"document_id": doc, "based_on_revision": rev, "seed": 1, "parameters": []any{}, "code": "export default ({anchors})=>[{op:'stroke',brush:'hard',points:[[anchors.eye.x,anchors.eye.y,1]],color:1,opacity:1,radius:5}]"}
		if from == "" {
			args["coordinate_space"] = "normalized"
			args["reference_rect"] = map[string]int{"x": 4, "y": 7, "width": 100, "height": 80}
			args["anchors"] = []any{map[string]any{"name": "eye", "x": .25, "y": .5}}
		} else {
			args["reuse_layout_from"] = from
		}
		return sceneCall("paint"+rev, paintImageTool, args)
	}
	var anchor string
	for i, rev := range []string{"2", "3", "6"} {
		calls := []llmgateway.ToolCall{paint(rev, anchor)}
		if i == 1 {
			more := paint(rev, anchor)
			more.ID = "sibling"
			more.Arguments = []byte(strings.Replace(string(more.Arguments), `"seed":1`, `"seed":2`, 1))
			calls = append(calls, more)
		}
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(calls...)}}
		run := imageRun(t, f, c, doc, s)
		if i == 2 {
			if run.State != RunSucceeded || f.count("creative_image_jobs", "run_id=$1", run.ID) != 0 || !strings.Contains(lastTool(s.request(3))["message"].(string), "参考图层") {
				t.Fatal("moved source reused", run.State)
			}
			return
		}
		if run.State != RunWaitingClient {
			t.Fatal(run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
		}
		if i == 1 && !strings.Contains(string(mustLayoutJSON(t, lastTool(s.request(2)))), "eye") {
			t.Fatal("read omitted anchors")
		}
		job := claimPositionJob(t, f, doc, "one", paintImageTool)
		var recipe struct {
			Version int
			Layout  struct {
				Anchors []struct {
					Name string
					X, Y float64
				}
			}
		}
		if json.Unmarshal(job.Input, &recipe) != nil || recipe.Version != version || len(recipe.Layout.Anchors) != 1 || recipe.Layout.Anchors[0].X != .25 {
			t.Fatal(string(job.Input))
		}
		result := finishPaint(t, f, job, i+1)
		if result.State != taskSucceeded {
			t.Fatal(string(result.Result))
		}
		if i == 1 {
			next := claimPositionJob(t, f, doc, "one", paintImageTool)
			if r := finishPaint(t, f, next, 3); r.State != taskSucceeded {
				t.Fatal("same-anchor append", string(r.Result))
			}
		}
		if got := f.resume(run.ID); got.State != RunSucceeded {
			t.Fatal(got.State)
		}
		id := lastTool(s.request(3))["layer_id"].(string)
		detail, err := img.ReadPaintSource(img.WithReader(t.Context(), "paint-v1"), f.alice, doc, int64(3+2*i), id, "image", "fine-v1", "studio-v1", "contour-v1")
		if err != nil || detail.Layout == nil || detail.Layout.Rect.X != 4 || detail.Layout.Anchors[0].Name != "eye" {
			t.Fatal(err, detail.Layout)
		}
		if i == 0 {
			anchor = id
			continue
		}
		f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + anchor}, map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": anchor, "offset_x": 12, "offset_y": 0}}})
	}
}

func mustLayoutJSON(t *testing.T, a any) []byte {
	t.Helper()
	b, err := json.Marshal(a)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

type positionedImages struct{}

func (positionedImages) AgentImage(ctx context.Context, scope store.AccountScope, id string, maxBytes int64) (*llmgateway.ImageInput, error) {
	input, err := (testImageReader{}).AgentImage(ctx, scope, id, maxBytes)
	if err == nil {
		input.PixelWidth, input.PixelHeight = 400, 300
	}
	return input, err
}

func TestImagePositionMeasureAndAlign(t *testing.T) {
	f, c, doc, node := setupImageHint(t, true)
	f.service.SetImageReader(positionedImages{})
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	inspect := sceneCall("check", inspectImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "view": "layer", "layer_id": imageHintLayer,
		"rect": map[string]int{"x": 30, "y": 50, "width": 800, "height": 600}, "grid": true, "align_to": map[string]float64{"x": 240.5, "y": 251}})
	var correction map[string]any
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read), imageTurn(inspect),
		func(req llmgateway.ProviderRequest) llmgateway.Result {
			correction, _ = lastTool(req)["suggested_translation"].(map[string]any)
			return imageTurn(sceneCall("checkHead", readImageDocTool, map[string]any{"document_id": doc}))(req)
		},
		func(req llmgateway.ProviderRequest) llmgateway.Result {
			revision, _ := lastTool(req)["revision"].(string)
			return imageTurn(imageCall("apply", doc, revision, correction))(req)
		},
		imageTurn(sceneCall("confirm", readImageDocTool, map[string]any{"document_id": doc})),
	}}
	run := imageRun(t, f, c, doc, s)
	p := claimPositionJob(t, f, doc, "a", inspectImageTool)
	if p == nil || !strings.Contains(string(p.Input), "measure") {
		t.Fatal(run.State, run.ErrorCode, p)
	}
	_, upload := stageInspection(t, f, doc, node, p)
	answer := pageAnswer(p, "a", `{"upload_id":"`+upload+`","measurement":{"empty":false,"bounds":{"x":220,"y":215,"width":30,"height":50},"centroid":{"x":227.5,"y":258}}}`)
	r, err := f.service.CompleteImagePage(t.Context(), f.alice, img.TileUploads{}, p.ID, answer)
	if err != nil || r.State != taskSucceeded {
		t.Fatal(err, string(r.Result))
	}
	if imageRevision(t, f, doc) != 2 {
		t.Fatal("measurement changed the image")
	}
	if got := f.resume(run.ID); got.State != RunSucceeded || imageRevision(t, f, doc) != 3 {
		t.Fatal(got.State, got.ErrorCode, lastTool(s.request(len(s.seen))))
	}
	if !strings.Contains(string(mustLayoutJSON(t, lastTool(s.request(6)))), `"offset_x":13`) {
		t.Fatal("translation missing", lastTool(s.request(6)))
	}
	plan, err := img.RunChanges(t.Context(), f.alice, doc, run.ID, "", "", "")
	if err != nil || plan.UndoAll == nil || len(plan.UndoAll.Keys) != 1 {
		t.Fatal(err, plan)
	}
	revertPaint(t, f, plan)
	raw, err := creativedocument.Read(img.WithReader(t.Context(), "paint-v1"), f.alice, doc)
	var cur struct{ Image img.DocumentState }
	if err != nil || json.Unmarshal(raw, &cur) != nil || len(cur.Image.Layers) != 1 || cur.Image.Layers[0].X != 0 || cur.Image.Layers[0].Y != 0 {
		t.Fatal("translation did not revert", err)
	}
	var labels string
	for _, msg := range s.request(3).Chat.Messages {
		for _, b := range msg.Blocks {
			if b.Kind == llmgateway.BlockText && strings.Contains(b.Text, "指定范围回看") {
				labels += b.Text
			}
		}
	}
	if !strings.Contains(labels, "400×300") || !strings.Contains(labels, "x=30 y=50") {
		t.Fatal(labels)
	}
	out := lastTool(s.request(3))
	shift, ok := out["suggested_translation"].(map[string]any)
	if !ok || shift["dx"] != float64(13) || shift["dy"] != float64(-7) || out["grid"] != true {
		t.Fatal(out)
	}
}

func claimPositionJob(t *testing.T, f *fixture, doc, session, kind string) *img.ClaimedPage {
	t.Helper()
	c := img.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: session, Kinds: []string{kind}, Render: "paint-v1"}
	if job, err := img.ClaimPage(t.Context(), f.alice, c); err != nil || job != nil {
		t.Fatal("legacy client claimed positioning job", job, err)
	}
	c.Positioning = true
	c.BrushFeatures = []string{"fine-v1", "studio-v1", "contour-v1"}
	job, err := img.ClaimPage(t.Context(), f.alice, c)
	if err != nil || job == nil {
		t.Fatal(err, job)
	}
	return job
}
