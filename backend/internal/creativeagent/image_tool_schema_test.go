package creativeagent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestImageInspectionSelfCorrection(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, true)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	args := map[string]any{"document_id": doc, "based_on_revision": "2", "view": "composite", "zoom": 2, "coordinate_space": "pixel", "rect": map[string]any{"x": .55, "y": .12, "width": .4, "height": .25}}
	bad := sceneCall("bad", inspectImageTool, args)
	delete(args, "coordinate_space")
	fixed := sceneCall("good", inspectImageTool, args)
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(bad), imageTurn(fixed)}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient || len(s.seen) != 3 {
		t.Fatal(run.State, run.ErrorCode, len(s.seen))
	}
	result := lastTool(s.request(3))
	canvas, _ := result["canvas"].(map[string]any)
	spaces, _ := result["supported_coordinate_spaces"].([]any)
	if result["success"] != false || result["code"] != "invalid_rect" || canvas["width"] != float64(1920) || canvas["height"] != float64(1080) || len(spaces) != 2 || !strings.Contains(result["message"].(string), "normalized") {
		t.Fatal(result)
	}
	p := imageClaim(t, f, doc, "inspect")
	var plan struct {
		Rect          creativeimagedoc.Bounds
		Width, Height int
	}
	if p == nil || json.Unmarshal(p.Input, &plan) != nil || plan.Rect != (creativeimagedoc.Bounds{X: 1056, Y: 129, Width: 768, Height: 271}) || plan.Width != 1536 || plan.Height != 542 {
		t.Fatal(p, plan)
	}
	if imageRevision(t, f, doc) != 2 || f.count("creative_image_jobs", "run_id=$1", run.ID) != 1 {
		t.Fatal("invalid inspection queued a job or changed the document")
	}
}

func TestImageToolWireSchemas(t *testing.T) {
	checks := map[string][]string{
		readImageDocTool:   {"layer_ids", "非空", "changes_run_id"},
		inspectImageTool:   {"coordinate_space", "normalized", "width", "height", "2048"},
		editImageDocTool:   {"operations", "adjustment", "settings_json", "position", "samples", "repaint", "read_token", "仅改指定字段", "yellows", "5000", "饱和度±100", "gamma×100", "4913"},
		paintImageTool:     {"parameters", "value", "step", "seed", "run_in_background", "2500", "65536", "131072"},
		transformImageTool: {"pivot", "像素", "rotation_deg", "scale_x"},
		exportImageTool:    {"matte_color", "#RRGGBB", "quality", "source_node_id"},
	}
	for name, keys := range checks {
		tool := &imageDocumentTool{name: name}
		info, err := tool.Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defs, err := llmgateway.EinoToolDefinitions([]*schema.ToolInfo{info})
		if err != nil {
			t.Fatal(err)
		}
		raw := string(defs[0].InputSchema)
		t.Logf("%s: %d bytes", name, len(raw)+len(info.Desc))
		for _, k := range keys {
			if !strings.Contains(raw, k) {
				t.Errorf("%s missing %s", name, k)
			}
		}
		if name == inspectImageTool || name == readImageDocTool {
			if strings.Contains(raw, "run_in_background") || strings.Contains(imageRefusal(name, creativeops.ErrValidation).Error(), "写入") {
				t.Fatal(name)
			}
		}
	}
}

func TestImagePriorSchemaCheckpoint(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: model}}
	current, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.legacyImageSchemas = true
	old, err := registryDigest(h)
	if err != nil || current == old {
		t.Fatal(err, current, old)
	}
	h.legacyImageSchemas = false
	c := runCheckpoint{runtime: h, registryDigest: current}
	if err := c.matchOlderRegistry(old); err != nil || !h.legacyImageSchemas || h.preImageTools || c.registryDigest != old {
		t.Fatal(err)
	}
	info, err := (&imageDocumentTool{name: inspectImageTool, h: h}).Info(t.Context())
	if err != nil || !strings.Contains(info.Desc, "按画幅内的矩形") {
		t.Fatal(info, err)
	}
}

func TestImageAdjustmentSelfCorrection(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	request := func(key string, sat int) llmgateway.ToolCall {
		return imageCall(key, doc, "2", imageRenameLayer("底图"), map[string]any{"op": "add_layers", "layers": []any{
			map[string]any{"kind": "adjustment", "name": "对比", "adjustment": map[string]any{"type": "brightness_contrast", "settings": map[string]any{"contrast": 12}}},
			map[string]any{"kind": "adjustment", "name": "去黄", "adjustment": map[string]any{"type": "hue_saturation", "version": 1, "settings": map[string]any{"yellows": []int{0, sat, 0}}}},
		}})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(request("bad", -120)), imageTurn(request("good", -22))}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || len(s.seen) != 4 {
		t.Fatal(run.State, run.ErrorCode, len(s.seen))
	}
	got := lastTool(s.request(3))
	if got["code"] != "invalid_adjustment" || got["field"] != "operations[1].layers[1].adjustment.settings.yellows" || !strings.Contains(got["message"].(string), "±100") {
		t.Fatal(got)
	}
	if res := lastTool(s.request(4)); res["written_revision"] != "3" || imageRevision(t, f, doc) != 3 {
		t.Fatal(res)
	}
}

func TestImageAdjustmentCheckpoint(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: model}}
	current, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.fullAdjustmentSchemas = true
	old, err := registryDigest(h)
	if err != nil || current == old {
		t.Fatal(err)
	}
	h.fullAdjustmentSchemas = false
	cp := runCheckpoint{runtime: h, registryDigest: current}
	if err := cp.matchOlderRegistry(old); err != nil || !h.fullAdjustmentSchemas || h.legacyImageSchemas || h.preImageTools {
		t.Fatal(err)
	}
}

func TestImagePriorBrushCheckpoint(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: model}, priorBrushSchemas: true}
	old, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.priorBrushSchemas = false
	cp, err := newRunCheckpoint(h)
	if err != nil || cp.registryDigest == old {
		t.Fatal("expected changed brush schema", err)
	}
	if err := cp.matchOlderRegistry(old); err != nil || !h.priorBrushSchemas || h.fullAdjustmentSchemas || h.legacyImageSchemas {
		t.Fatal("lost previous tool schema", err)
	}
}
