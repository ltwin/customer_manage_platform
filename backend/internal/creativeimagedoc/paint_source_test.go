package creativeimagedoc

import (
	"bytes"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestPagePaintInputs(t *testing.T) {
	l := pageLayer(testAgentA, 0)
	p := pageFixture(t, l)
	base := `{"document_id":"cwdoc_a","based_on_revision":"3","layer_id":"@a","params_schema":{"gain":{"min":0,"max":1,"step":0.1}},"params":{"gain":0.3},"code":"export default () => []","seed":4294967295}`
	p.Raw = agentTestInputs(t, base)[0]
	plan, err := preparePaint(p)
	var in paintInput
	if err != nil || json.Unmarshal(plan.Input, &in) != nil || len(in.Brushes) != 2 || in.Brushes[0].ID != "hard" || in.Brushes[1].Hardness != 0 || in.Brushes[0].Spacing != 25 || in.RNG != 1 || in.Version != 1 || !slices.Contains(plan.Touched, "layer:"+testAgentA+":pixels") {
		t.Fatal(err, in, plan)
	}
	for _, pair := range [][2]string{
		{"0.3", "0.31"}, {"0.3", "1.1"}, {"0.3", "null"}, {"0.1", "0"}, {"4294967295", "4294967296"}, {"4294967295", "null"}, {"4294967295", "-1"}, {"gain", "__proto__"}, {"gain", "constructor"}, {"gain", "prototype"}, {"gain", "7other"}, {"@a", "@b"}, {"@a", ""}, {"export default () => []", strings.Repeat("图", 21846)}, {`"seed":`, `"brushes":[],"seed":`},
	} {
		p.Raw = agentTestInputs(t, strings.ReplaceAll(base, pair[0], pair[1]))[0]
		if _, err = preparePaint(p); err == nil {
			t.Errorf("accepted invalid %q", pair[0])
		}
	}
	p.Raw = agentTestInputs(t, base)[0]
	delete(p.Scope.layers, l.ID)
	if _, err = preparePaint(p); err == nil {
		t.Fatal("unread target")
	}
	l.Locked = true
	p.Base = agentTestDoc(t, l)
	p.Base.Revision = 3
	p.Scope.layers[l.ID] = true
	if _, err = preparePaint(p); err == nil {
		t.Fatal("locked target")
	}
}

func TestContourAlphaLock(t *testing.T) {
	l := pageLayer(testAgentA, 0)
	l.TransparencyLocked = true
	p := pageFixture(t, l)
	p.Raw = agentTestInputs(t, `{"document_id":"cwdoc_a","based_on_revision":"3","layer_id":"@a","params_schema":{},"params":{},"code":"export default () => []","seed":1}`)[0]
	if _, err := preparePaint(p); err == nil {
		t.Fatal("legacy program cannot guarantee alpha")
	}
	p.Brush = ContourBrush
	if _, err := preparePaint(p); err != nil {
		t.Fatal("locked alpha must still permit colour work", err)
	}
	l.PixelsLocked = true
	p.Base = agentTestDoc(t, l)
	p.Base.Revision = 3
	if _, err := preparePaint(p); err == nil {
		t.Fatal("pixel lock bypass")
	}
}

func TestPagePaintCandidate(t *testing.T) {
	item := `{"key":"glow","name":"光晕","blend":"screen","opacity":0.9,"manifest_root_id":"m2_` + strings.Repeat("a", 64) + `","pixel_bounds":{"x":0,"y":0,"width":2,"height":2},"mask":{"default":0,"manifest_root_id":""}}`
	parse := func(items, target string) error {
		_, err := paintResult([]byte(`{"layers":[`+items+`]}`), target)
		return err
	}
	if err := parse(item, ""); err != nil {
		t.Fatal(err)
	}
	if parse(item, testAgentA) == nil {
		t.Fatal("layer output on existing image")
	}
	for _, bad := range []string{"", item + "," + item, strings.Replace(item, `"glow"`, `"__proto__"`, 1), strings.Replace(item, "0.9", "2", 1), strings.Replace(item, "screen", "pass_through", 1), strings.Replace(item, `"default":0`, `"default":123`, 1), strings.Replace(item, `"mask":`, `"paint_source":{},"mask":`, 1)} {
		if !errors.Is(parse(bad, ""), creativeops.ErrValidation) {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestPagePaintFaceIsolation(t *testing.T) {
	ctx := WithReader(t.Context(), "paint-v1")
	a := pageLayer(testAgentA, 0)
	a.Paint = &PaintSource{ID: "image-src", Clean: true, Params: paintParams{"x": 1}}
	a.Mask = &LayerMask{Default: "white", Density: 1, Enabled: true, Paint: &PaintSource{ID: "mask-src", Clean: true, Params: paintParams{}}}
	old := agentTestDoc(t, a)
	px := "layer:" + a.ID + ":pixels"
	mask := "layer:" + a.ID + ":mask"
	doc, _, changes, err := runOps(ctx, old, agentTestInputs(t, `{"op":"set_mask_pixels","id":"@a","manifest_root_id":"m2_`+strings.Repeat("c", 64)+`"}`))
	if err != nil || !slices.Equal(changes.Changed, []string{mask}) || doc.Layers[0].Mask.Paint.Clean || !doc.Layers[0].Paint.Clean {
		t.Fatal(err, changes, doc)
	}
	cur := agentTestDoc(t, doc.Layers...)
	restored, _, _, err := restoreUnits(old, cur, []string{mask})
	if err != nil || !reflect.DeepEqual(restored.Layers[0], a) {
		t.Fatal(err, restored)
	}
	d, _, changes, err := runOps(ctx, cur, agentTestInputs(t, `{"op":"set_layer_pixels","id":"@a","manifest_root_id":"","pixel_bounds":{"x":0,"y":0,"width":0,"height":0}}`))
	if err != nil || !slices.Equal(changes.Changed, []string{px}) || d.Layers[0].Paint.Clean || d.Layers[0].Mask.Paint.Clean {
		t.Fatal(err, changes)
	}
	for _, op := range []string{
		`{"op":"set_layer_mask","id":"@a","mask":{"enabled":true,"density":1,"feather":0,"default_fill":"white","paint_source":{"source_id":"other","clean":true,"params":{}}}}`,
		`{"op":"add_layers","layers":[{"kind":"pixel","id":"@b","name":"副本","blend_mode":"normal","opacity":1,"fill_opacity":1,"order":1,"color_tag":"none","paint_source":{"source_id":"other","clean":true,"params":{}}}]}`,
		paintOp,
	} {
		if _, _, _, err = runOps(ctx, old, agentTestInputs(t, op)); err == nil {
			t.Fatalf("accepted injection %s", op)
		}
	}
	for _, unit := range []string{px, mask} {
		img := imageType{}
		raw, err := img.View(ctx, store.ReadTxAccountScope{}, old, []string{unit})
		if err != nil || !bytes.Contains(raw, []byte("paint_source")) {
			t.Fatal(err, string(raw))
		}
		if _, err = img.View(WithReader(ctx, "adjustments-v2"), store.ReadTxAccountScope{}, old, []string{unit}); !errors.Is(err, ErrReaderUpgrade) {
			t.Fatal(err)
		}
	}
	projection, err := json.Marshal(agentLayer(a, true))
	if err != nil || bytes.Contains(projection, []byte("src")) {
		t.Fatal(err, string(projection))
	}
	request := creativecanvas.ImageExportParams{}
	with := fingerprint(restored, request)
	restored.Layers[0].Paint = nil
	restored.Layers[0].Mask.Paint = nil
	if fingerprint(restored, request) != with {
		t.Fatal("source metadata changed export")
	}
}

func TestPagePaintGroupShape(t *testing.T) {
	first := repaintFace{repaint: repaint{Group: "group", ID: testAgentA, Key: "glow", Face: "image"}}
	first.source.Outputs = []paintOutput{{Key: "glow", ID: testAgentA, Mask: true}, {Key: "ray", ID: testAgentB}}
	mask := first
	mask.Face = "mask"
	ray := first
	ray.ID = testAgentB
	ray.Key = "ray"
	if !completeRepaint([]repaintFace{first, mask, ray}) {
		t.Fatal("complete group refused")
	}
	for _, bad := range [][]repaintFace{{first}, {first, ray}, {first, mask, mask}, {first, ray, mask}, {first, mask, ray, ray}} {
		if completeRepaint(bad) {
			t.Fatal("partial or reordered group")
		}
	}
}

func TestPagePaintMaskRetention(t *testing.T) {
	r := paintRetention{face: "mask", base: paintBase{Root: "mask"}, coverage: "soft"}
	var roots []string
	if err := r.hold("layer:m:paint:mask", func(_ string, root, format string, _ *Bounds) error {
		if format != "r8" {
			t.Fatalf("mask or coverage requested as %q", format)
		}
		roots = append(roots, root)
		return nil
	}); err != nil || !slices.Equal(roots, []string{"mask", "soft"}) {
		t.Fatal(err, roots)
	}
}

func TestPageBrushBoundsAndDiagnostics(t *testing.T) {
	for _, v := range []string{"0", "1", "1400", "5000", "5001", "1.5"} {
		if brushSetting("size", json.RawMessage(v)) != (v == "1" || v == "1400" || v == "5000") {
			t.Fatal(v)
		}
	}
	var op pageOp
	var field *creativeops.FieldError
	err := op.parse(json.RawMessage(`{"op":"brush","settings":{"size":5001},"points":[{"x":1,"y":2}]}`))
	if !errors.As(err, &field) || field.Path != "settings.size" || field.Reason != "invalid_brush_size" {
		t.Fatal(err)
	}
	for _, reason := range []string{"paint_radius", "bogus"} {
		r := renderFailure("paint_image", &PageFailure{Code: reason, Message: "unsafe", Field: "layers[1].ops[1].unsafe"})
		b, _ := json.Marshal(r)
		if strings.Contains(string(b), "unsafe") || strings.Contains(string(b), "页面") {
			t.Fatal(string(b))
		}
	}
}

func TestPagePaintLayout(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	base := `{"document_id":"cwdoc_a","based_on_revision":"3","params_schema":{},"params":{},"code":"export default ()=>[]","seed":1,"coordinate_space":"normalized","reference_rect":{"x":7,"y":9,"width":30,"height":20},"anchors":[{"name":"leftEye","x":0.5,"y":0.2}]}`
	p.Raw = []byte(base)
	plan, err := preparePaint(p)
	if err != nil || !strings.Contains(string(plan.Input), `"version":2`) || !strings.Contains(string(plan.Input), "leftEye") {
		t.Fatal(err, string(plan.Input))
	}
	for _, pair := range [][2]string{{"normalized", "pixel"}, {"normalized", "world"}, {"leftEye", "constructor"}, {"0.5", "1.1"}, {"0.2", "null"}, {"0.5", "-0.1"}, {`"width":30`, `"width":99999`}, {`"x":7`, `"x":-1`}, {`"x":0.5,`, ""}, {`"name"`, `"unknown"`}, {`"seed":1`, `"seed":1,"reuse_layout_from":"other"`}, {`"anchors":[`, `"anchors":[{"name":"leftEye","x":0,"y":1},`}} {
		p.Raw = []byte(strings.Replace(base, pair[0], pair[1], 1))
		if _, err = preparePaint(p); err == nil {
			t.Error("accepted", pair)
		}
	}
}

func TestPagePaintFrozenVersions(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	// The module text never selects the environment. Both environments may
	// contain the string width_px and the same legacy radius command.
	const module = `{"document_id":"cwdoc_a","based_on_revision":"3","params_schema":{},"params":{},"code":"export default () => [] // width_px","seed":1`
	for _, tc := range []struct {
		fine, positioned bool
		version          int
	}{
		{false, false, 1}, {false, true, 2}, {true, false, 3}, {true, true, 3},
	} {
		p.Brush = LegacyBrush
		if tc.fine {
			p.Brush = FineBrush
		}
		args := module
		if tc.positioned {
			args += `,"coordinate_space":"normalized"`
		}
		p.Raw = []byte(args + "}")
		plan, err := preparePaint(p)
		var in paintInput
		if err != nil || json.Unmarshal(plan.Input, &in) != nil || !in.supported() || in.Version != tc.version || (in.Layout != nil) != tc.positioned || plan.RequiresPositioning != tc.positioned {
			t.Fatalf("wrong environment %+v: %s %v", tc, plan.Input, err)
		}
		if !slices.Equal(plan.BrushFeatures, in.BrushFeatures) || in.canRender(nil) == tc.fine || !in.canRender([]string{"fine-v1"}) {
			t.Fatal("wrong capabilities", tc, plan.BrushFeatures, string(plan.Input))
		}
		for _, wrong := range []int{0, 4} {
			bad := in
			bad.Version = wrong
			if bad.canRender([]string{"fine-v1"}) {
				t.Fatal("unknown source", wrong)
			}
		}
		if tc.fine {
			for _, badFeatures := range [][]string{nil, {}, {"next"}, {"fine-v1", "fine-v1"}} {
				bad := in
				bad.BrushFeatures = badFeatures
				if bad.supported() {
					t.Fatal("invalid capabilities", badFeatures)
				}
			}
			in.Brushes[0].Version = 1
			if in.supported() {
				t.Fatal("wrong frozen tip")
			}
		}
	}
	for _, field := range []string{`"version":3`, `"brush_features":["fine-v1"]`, `"source_id":"fake"`, `"rng_version":1`} {
		p.Raw = []byte(module + "," + field + "}")
		if _, err := parsePaint(p); err == nil {
			t.Fatal("accepted model supplied environment", field)
		}
	}
}

func TestStudioProgramEnvironment(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	p.Brush = StudioBrush
	p.Raw = []byte(`{"document_id":"cwdoc_a","based_on_revision":"3","params_schema":{},"params":{},"code":"export default ()=>[]","seed":42}`)
	plan, err := preparePaint(p)
	var in paintInput
	if err != nil || json.Unmarshal(plan.Input, &in) != nil || !in.supported() || in.Version != 3 ||
		!slices.Equal(in.BrushFeatures, []string{"fine-v1", "studio-v1"}) || in.canRender([]string{"fine-v1"}) ||
		!in.canRender([]string{"studio-v1", "fine-v1"}) {
		t.Fatal(err, string(plan.Input))
	}
	for _, bad := range [][]string{{"studio-v1"}, {"fine-v1", "studio-v1", "other"}, {"studio-v1", "studio-v1"}} {
		if validBrushFeatures(bad) {
			t.Fatal("invalid feature set", bad)
		}
	}
	j := pageJob{PageRequest: PageRequest{Kind: "paint_image"}, frozenPage: frozenPage{PagePlan: plan}}
	if err := j.checkBrushFeatures(); err != nil || j.Brush != StudioBrush {
		t.Fatal("lost studio environment", err)
	}
	j.BrushFeatures = FineBrush.features()
	if j.checkBrushFeatures() == nil {
		t.Fatal("accepted downgraded input")
	}
}

func TestContourSourcePinned(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	p.Raw = []byte(`{"document_id":"cwdoc_a","based_on_revision":"3","params_schema":{},"params":{},"code":"export default ()=>[]","seed":1}`)
	p.Brush = ContourBrush
	plan, err := preparePaint(p)
	var in paintInput
	if err != nil || json.Unmarshal(plan.Input, &in) != nil || !in.supported() || in.canRender(StudioBrush.features()) ||
		!in.canRender(ContourBrush.features()) || !slices.Equal(in.BrushFeatures, ContourBrush.features()) {
		t.Fatal("lost contour environment", err)
	}
	for _, invalid := range [][]string{{"fine-v1", "contour-v1"}, {"contour-v1"}, {"fine-v1", "fine-v1", "contour-v1"}} {
		if validBrushFeatures(invalid) {
			t.Fatal("mixed feature set", invalid)
		}
	}
}
