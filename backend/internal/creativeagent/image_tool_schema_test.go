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
		readImageDocTool:      {"layer_ids", "非空", "changes_run_id"},
		getImageSelectionTool: {"layer_id", "usage", "reference", "limited", "face", "based_on_revision"},
		inspectImageTool:      {"selection", "coordinate_space", "normalized", "width", "height", "2048", "grid", "measure", "align_to"},
		editImageDocTool:      {"operations", "adjustment", "settings_json", "position", "samples", "repaint", "read_token", "仅改指定字段", "显式设为 null", "可见合成色", "yellows", "5000", "饱和度±100", "gamma×100", "4913"},
		paintImageTool:        {"parameters", "value", "step", "seed", "run_in_background", "2500", "65536", "131072", "coordinate_space", "reference_rect", "anchors", "reuse_layout_from"},
		transformImageTool:    {"pivot", "像素", "rotation_deg", "scale_x"},
		exportImageTool:       {"matte_color", "#RRGGBB", "quality", "source_node_id"},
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

func TestImagePositionCheckpoint(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	m, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: m}, prePositionSchemas: true}
	old, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.prePositionSchemas = false
	cp, err := newRunCheckpoint(h)
	if err != nil || cp.registryDigest == old {
		t.Fatal("expected position schema", err)
	}
	if err = cp.matchOlderRegistry(old); err != nil || !h.prePositionSchemas || h.priorBrushSchemas {
		t.Fatal("lost pixel-only checkpoint", err)
	}
}
func TestImageResetSchemaCheckpoint(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: model}, preResetSchemas: true}
	old, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.preResetSchemas = false
	cp, err := newRunCheckpoint(h)
	if err != nil || cp.registryDigest == old {
		t.Fatal("missing reset help", err)
	}
	if err = cp.matchOlderRegistry(old); err != nil || !h.preResetSchemas || h.prePositionSchemas {
		t.Fatal("old positioning checkpoint", err)
	}
}

func TestImagePositionLabel(t *testing.T) {
	h := &llmgateway.ImageInput{PixelWidth: 1536, PixelHeight: 864}
	label := positionLabel(`{"rendered_revision":"7","width":2048,"height":1152,"rect":{"x":130,"y":34,"width":8306,"height":4672}}`, h)
	for _, k := range []string{"1536", "864", "130", "34", "8306", "4672", "7"} {
		if !strings.Contains(label, k) {
			t.Fatal(label)
		}
	}
	if strings.Contains(label, "2048") {
		t.Fatal(label)
	}
	if !strings.Contains(positionLabel(`{"preview_revision":"7","preview_behind":true,"canvas":{"width":40,"height":30}}`, h), "旧") {
		t.Fatal("stale preview lacks warning")
	}
}

func TestFineBrushCheckpoint(t *testing.T) {
	f := setup(t)
	f.service.EnableImagePages()
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	h := &runtimeHandler{service: f.service, held: claim{Model: model}}
	legacy, err := registryDigest(h)
	if err != nil {
		t.Fatal(err)
	}
	h.brush = creativeimagedoc.FineBrush
	current, err := newRunCheckpoint(h)
	if err != nil || current.registryDigest == legacy {
		t.Fatal("missing new registry", err)
	}
	fine := current.registryDigest
	studio := &runtimeHandler{service: f.service, held: h.held, brush: creativeimagedoc.StudioBrush}
	snapshot, err := newRunCheckpoint(studio)
	if err != nil || snapshot.registryDigest == fine || snapshot.registryDigest == legacy {
		t.Fatal("studio registry not distinct", err)
	}
	for name, fields := range map[string][]string{
		editImageDocTool: {"aspect", "angle_deg", "follow"},
		paintImageTool:   {"path.cubic", "path.section", "path.at", "dynamics.colors", "1048576", "524288", "usage", "不能与 run_in_background=true 同用"},
	} {
		info, err := (&imageDocumentTool{name: name, h: studio}).Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defs, err := llmgateway.EinoToolDefinitions([]*schema.ToolInfo{info})
		if err != nil {
			t.Fatal(err)
		}
		raw := string(defs[0].InputSchema)
		for _, field := range fields {
			if !strings.Contains(raw, field) {
				t.Fatalf("missing %s in %s", field, name)
			}
		}
		if strings.Contains(raw, "brush_features") {
			t.Fatal("leaked page capabilities")
		}
	}
	contour := &runtimeHandler{service: f.service, held: h.held, brush: creativeimagedoc.ContourBrush}
	latest, err := newRunCheckpoint(contour)
	if err != nil || latest.registryDigest == snapshot.registryDigest {
		t.Fatal("missing contour registry", err)
	}
	info, err := (&imageDocumentTool{name: paintImageTool, h: contour}).Info(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	params, err := info.ToJSONSchema()
	if err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(params)
	for _, word := range []string{"path.chain", "hardness", "interpolation", "blur_px", "erase", "自动分批", "重合点避免除零"} {
		if !strings.Contains(string(body), word) {
			t.Fatal("missing contour field", word)
		}
	}
	scheduled, err := registryDigest(&runtimeHandler{service: f.service, held: h.held, brush: creativeimagedoc.ContourBrush, contourSchema: contourScheduled})
	if err != nil || scheduled == latest.registryDigest || latest.matchOlderRegistry(scheduled) != nil || contour.contourSchema != contourScheduled {
		t.Fatal("scheduled registry not restored", err)
	}
	parked, err := (&imageDocumentTool{name: paintImageTool, h: contour}).Info(t.Context())
	if err != nil || !strings.Contains(parked.Desc, "op:fill") {
		t.Fatal("parked definition changed", err)
	}
	previousContour, err := registryDigest(&runtimeHandler{service: f.service, held: h.held, brush: creativeimagedoc.ContourBrush, contourSchema: contourOriginal})
	if err != nil || previousContour == latest.registryDigest || latest.matchOlderRegistry(previousContour) != nil || contour.contourSchema != contourOriginal || contour.brush != creativeimagedoc.ContourBrush {
		t.Fatal("pre-scheduling contour registry not restored", err)
	}
	if latest.matchOlderRegistry(snapshot.registryDigest) != nil || contour.brush != creativeimagedoc.StudioBrush {
		t.Fatal("pre-contour registry not restored")
	}
	previousStudio, err := registryDigest(&runtimeHandler{service: f.service, held: h.held, brush: creativeimagedoc.StudioBrush, priorPaintLimits: true})
	if err != nil || previousStudio == snapshot.registryDigest || snapshot.matchOlderRegistry(previousStudio) != nil || !studio.priorPaintLimits || studio.priorStudioHints {
		t.Fatal("pre-capacity studio registry not restored", err)
	}
	oldStudio, err := registryDigest(&runtimeHandler{service: f.service, held: h.held, brush: creativeimagedoc.StudioBrush, priorStudioHints: true})
	if err != nil || oldStudio == snapshot.registryDigest || snapshot.matchOlderRegistry(oldStudio) != nil || !studio.priorStudioHints || studio.brush != creativeimagedoc.StudioBrush {
		t.Fatal("initial studio registry not restored", err)
	}
	if err = snapshot.matchOlderRegistry(fine); err != nil || studio.brush != creativeimagedoc.FineBrush || studio.originalFineHints {
		t.Fatal("P0 registry drift", err)
	}
	previous := runtimeHandler{service: f.service, held: h.held, brush: creativeimagedoc.FineBrush}
	previous.originalFineHints = true
	oldFine, err := registryDigest(&previous)
	if err != nil || oldFine == fine {
		t.Fatal("missing previous fine schema", err)
	}
	prior := &runtimeHandler{service: f.service, held: h.held}
	restore, err := newRunCheckpoint(prior)
	if err != nil || restore.matchOlderRegistry(oldFine) != nil || prior.brush != creativeimagedoc.FineBrush || !prior.originalFineHints {
		t.Fatal("previous fine schema not restored", err)
	}
	for _, tc := range []struct {
		name   string
		fields []string
	}{
		{editImageDocTool, []string{"dynamics", "min_width_px", "start_px", "end_px", "width", "opacity", "pressureSize", "pressureOpacity", "dodge、burn 用整数 1"}},
		{paintImageTool, []string{"width_px", "radius", "pressure_size", "pressure_opacity", "262144", "16384", "131072", "512 MiB"}},
	} {
		info, err := (&imageDocumentTool{name: tc.name, h: h}).Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defs, err := llmgateway.EinoToolDefinitions([]*schema.ToolInfo{info})
		if err != nil {
			t.Fatal(err)
		}
		raw := string(defs[0].InputSchema)
		for _, field := range tc.fields {
			if !strings.Contains(raw, field) {
				t.Errorf("%s missing %s", tc.name, field)
			}
		}
		if strings.Contains(raw, "brush_features") || strings.Contains(raw, "stroke_groups") || strings.Contains(raw, "source_id") {
			t.Fatal("transport metadata exposed", raw)
		}
	}
	if err := current.matchOlderRegistry(legacy); err != nil || h.brush != creativeimagedoc.LegacyBrush || h.preContinuity {
		t.Fatal("changed old registry", err)
	}
	if got, err := registryDigest(h); err != nil || got != legacy {
		t.Fatal("old digest", got, err)
	}
	paused, err := newRunCheckpoint(h)
	if err != nil {
		t.Fatal(err)
	}
	if err := paused.matchOlderRegistry(fine); err != nil || h.brush != creativeimagedoc.FineBrush || h.preContinuity {
		t.Fatal("lost in-flight registry", err)
	}
	if got, err := registryDigest(h); err != nil || got != fine {
		t.Fatal("new digest", got, err)
	}
}

func TestBrushOpenTool(t *testing.T) {
	h := &runtimeHandler{brush: creativeimagedoc.ContourBrush}
	info, err := (&imageDocumentTool{name: paintImageTool, h: h}).Info(t.Context())
	checkLive(t, err)
	defs, err := llmgateway.EinoToolDefinitions([]*schema.ToolInfo{info})
	checkLive(t, err)
	raw := string(defs[0].InputSchema)
	text := info.Desc + " " + raw
	t.Logf("schema bytes=%d", len(text))
	for _, bad := range []string{"op:fill", "绘后重读并局部核对", "不必逐片描边", "软硬交替", "发束", "leftEye", "params_schema"} {
		if strings.Contains(text, bad) {
			t.Errorf("unexpected current instruction %q", bad)
		}
	}
	for _, want := range []string{"export default", "parameters", "seed", "random()", "linear_dodge", "path.chain", "dynamics", "pressure_size", "pressure_opacity", "min_width_px", "start_px", "end_px", "width_px", "radius", "65536", "524288", "1048576", "4096", "anchors", "normalized", "trial", "blur_px", "opacity", "color", "follow", "usage", "run_in_background"} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %s", want)
		}
	}
}
