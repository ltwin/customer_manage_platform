package creativeimagedoc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func pagePlanFor(t *testing.T, p PageRequest, raw string) (PagePlan, error) {
	t.Helper()
	c, err := newPageCompiler(p)
	if err != nil {
		t.Fatal(err)
	}
	return c.preparePageOps(t.Context(), store.TxAccountScope{}, p, pageEditInput{History: []json.RawMessage{}}, agentTestInputs(t, raw))
}

func TestPageEditCatalog(t *testing.T) {
	l := pageLayer(testAgentA, 0)
	l.Mask = &LayerMask{Default: "white", Enabled: true, Density: 1}
	p := pageFixture(t, l, pageLayer(testAgentB, 1))
	for _, raw := range []string{
		`{"op":"set_context","tool":"dodge","ids":["@a"],"brush":{"exposure":80,"pressureOpacity":false,"protectTones":true}}`,
		`{"op":"select","shape":"rect","rect":{"x":3,"y":4,"width":60,"height":75},"feather":2,"mode":"subtract"}`,
		`{"op":"select","shape":"ellipse","rect":{"x":3,"y":4,"width":60,"height":75},"mode":"intersect"}`,
		`{"op":"select","shape":"lasso","points":[{"x":10,"y":1},{"x":1,"y":15},{"x":5,"y":5}],"mode":"add"}`,
		`{"op":"sample","id":"@a","x":2,"y":9,"size":11,"face":"mask"}`,
		`{"op":"sample","x":0,"y":0}`,
		`{"op":"brush","id":"@a","points":[{"x":1,"y":4}],"settings":{"size":5000}}`,
		`{"op":"bucket","id":"@a","seed":{"x":1,"y":2},"color":"#9933aa","settings":{"contiguous":false,"tolerance":18}}`,
		`{"op":"gradient","id":"@a","line":{"start":{"x":1,"y":1},"end":{"x":19,"y":21}},"settings":{"kind":"radial","colors":[{"at":0,"color":"#ff0033"},{"at":1,"color":"#ff1122"}]}}`,
		`{"op":"invert","id":"@a","face":"mask"}`,
		`{"op":"brush","id":"@b","points":[{"x":5,"y":44}],"settings":{"range":"midtones","size":11}}`,
		`{"op":"erase","id":"@a","samples":[{"x":40,"y":4,"time":44,"pressure":0.4}]}`,
		`{"op":"dodge","id":"@a","points":[{"x":5,"y":1}]},{"op":"burn","id":"@b","points":[{"x":1,"y":5}]}`,
		`{"op":"load_mask","id":"@a"},{"op":"mask","id":"@b","from_selection":true}`,
		`{"op":"copy_selection","id":"@a"}`,
		`{"op":"crop","rect":{"x":-3,"y":0,"width":303,"height":200}}`,
	} {
		if plan, err := pagePlanFor(t, p, raw); err != nil || plan.Approval != "" {
			t.Error(raw, plan, err)
		}
	}
	for _, raw := range []string{`{"op":"apply_mask","id":"@a"}`, `{"op":"crop","rect":{"x":1,"y":0,"width":299,"height":200},"discard_pixels":true}`, `{"op":"merge","ids":["@b"]}`, `{"op":"merge"}`} {
		if plan, err := pagePlanFor(t, p, raw); err != nil || plan.Approval == "" || !slices.Contains(plan.Targets, testAgentA) {
			t.Error(raw, plan, err)
		}
	}
	for _, raw := range []string{
		`{"op":"select","shape":"shared","input_id":"other"}`,
		`{"op":"select","shape":"rect","rect":{"x":1,"y":1,"height":2}}`,
		`{"op":"sample","x":1,"y":2,"size":2}`,
		`{"op":"brush","id":"@a","points":[{"x":1,"y":4}],"settings":{"size":5001}}`,
		`{"op":"load_mask","id":"@b"}`,
		`{"op":"fill","id":"@a","manifest_root_id":"fake"}`,
		`{"op":"fill","id":"@a","settings":{"unknown":1}}`,
		`{"op":"fill","id":"@a","face":"invalid"}`,
		`{"op":"fill","id":"@a"},{"op":"fill","id":"@a"}`,
		`{"op":"crop","rect":{"x":1,"y":0,"width":299,"height":200}},{"op":"invert","id":"@a"}`,
		`{"op":"invert","id":"@b","face":"mask"}`,
		`{"op":"merge","ids":["@a"]}`,
	} {
		if _, err := pagePlanFor(t, p, raw); err == nil {
			t.Error(raw)
		}
	}
}

func TestPageEditTargetAndLocks(t *testing.T) {
	a, b := pageLayer(testAgentA, 0), pageLayer(testAgentB, 1)
	p := pageFixture(t, a, b)
	p.Selection = &AgentSelection{DocumentID: p.DocumentID, LayerID: a.ID, Usage: "limited", ID: "selection", ManifestID: "r8", Face: "image", Revision: 3}
	for _, op := range []string{`{"op":"fill","id":"@b"}`, `{"op":"merge"}`, `{"op":"crop","rect":{"x":0,"y":0,"width":5,"height":5}}`, `{"op":"mask","id":"@a","from_selection":true}`} {
		if _, err := pagePlanFor(t, p, op); err == nil {
			t.Fatal(op)
		}
	}
	plan, err := pagePlanFor(t, p, `{"op":"select","shape":"none"},{"op":"fill","id":"@a","color":"#00bb22"}`)
	if err != nil {
		t.Fatal(err)
	}
	var input pageEditInput
	if err = json.Unmarshal(plan.Input, &input); err != nil || input.Selection == nil || input.Selection.Root != "r8" {
		t.Fatal(err)
	}
	candidate := `{"op":"set_layer_pixels","id":"@a","manifest_root_id":"m2_` + strings.Repeat("9", 64) + `","pixel_bounds":{"x":0,"y":0,"width":3,"height":3}}`
	for _, op := range []string{candidate, strings.Replace(candidate, "@a", "@b", 1), `{"op":"remove_layers","ids":["@a"]}`, candidate + "," + candidate} {
		r := pageEditResult{Ops: agentTestInputs(t, op)}
		batch, err := r.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
		if (err == nil) != (op == candidate) {
			t.Fatalf("%v %s %v", batch, op, err)
		}
	}
	p.Base.UnitRevs["layer:"+a.ID] = 4
	if _, err := pagePlanFor(t, p, `{"op":"fill","id":"@a"}`); !errors.Is(err, ErrResolutionStale) {
		t.Fatal("selection shifted", err)
	}
	b.TransparencyLocked = true
	a.PixelsLocked = true
	p = pageFixture(t, a, b)
	for _, op := range []string{`{"op":"erase","id":"@b","points":[{"x":1,"y":3}]}`, `{"op":"fill","id":"@a"}`, `{"op":"merge"}`} {
		if _, err := pagePlanFor(t, p, op); err == nil {
			t.Fatal(op)
		}
	}
}

func TestPageMergePreservesHidden(t *testing.T) {
	g := agentTestLayer(testAgentGroup, 0)
	g.Kind = "group"
	a, b := pageLayer(testAgentA, 0), pageLayer(testAgentB, 1)
	hidden := pageLayer("lyr_ddddddddddddddddddddd", 2)
	hidden.Visible = false
	a.Parent, b.Parent, hidden.Parent = &g.ID, &g.ID, &g.ID
	d := DocumentState{Layers: []Layer{g, a, b, hidden}}
	m, err := pageMerge(d, nil)
	if err != nil || !slices.Equal(m.ids, []string{a.ID, b.ID}) || m.parent != nil || m.order != 1 {
		t.Fatal(m, err)
	}
}

func TestPageVerifySelectionDelta(t *testing.T) {
	for _, channels := range []int{1, 4} {
		old := pageRaster{m: Manifest{Edge: 256, Bounds: Bounds{X: -12, Y: 3, Width: 512, Height: 1}}, slots: pixelSlots{{0, 0}: "a", {1, 0}: "b"}}
		next := pageRaster{m: Manifest{Edge: 512, Bounds: Bounds{X: -12, Y: 3, Width: 512, Height: 1}}, slots: pixelSlots{{0, 0}: "c"}}
		raw := bytes.Repeat([]byte{255}, channels*512)
		io := PixelAccess{ReadTile: func(_ context.Context, id string, box Bounds, dst []byte) (int, error) {
			for i := range dst {
				dst[i] = 255
			}
			if id == "c" {
				copy(dst, raw)
			}
			return len(dst), nil
		}, review: func(_ context.Context, b Bounds, dst []byte) error {
			clear(dst)
			for i := range dst {
				if b.X+i == 244 {
					dst[i] = 127
				}
			}
			return nil
		}}
		check := func(valid bool) {
			t.Helper()
			err := verifyEditTiles(t.Context(), io, old, next, channels, 0, false)
			if valid && err != nil || !valid && !errors.Is(err, creativeops.ErrValidation) {
				t.Fatal(channels, err)
			}
		}
		raw[256*channels] = 128
		check(true)
		raw[256*channels] = 0
		check(false)
		raw[256*channels] = 255
		raw[255*channels] = 254
		check(false)
		raw[255*channels] = 255
		next.m.Bounds.X++
		check(false)
		next.m.Bounds.X--
		clear(next.slots)
		check(false)
	}
	if editDeltaAllowed([]byte{10, 20, 30, 255}, []byte{10, 20, 30, 0}, nil, 4, true) {
		t.Fatal("alpha lock bypass")
	}
}

func TestPageEditAddPaint(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	raw := `{"op":"add_layers","layers":[{"kind":"pixel","key":"neutral","name":"光影","blend_mode":"soft_light","fill_neutral":true}]},{"op":"brush","id":"$neutral","samples":[{"x":10,"y":12,"pressure":0.3}],"settings":{"pressureSize":true}}`
	if _, err := compileAgentOps(t.Context(), p.Base, agentTestInputs(t, raw), p.Scope.layers); !errors.Is(err, errImagePageRequired) {
		t.Fatal("not dispatched", err)
	}
	plan, err := pagePlanFor(t, p, raw)
	if err != nil {
		t.Fatal(err)
	}
	var input pageEditInput
	if err = json.Unmarshal(plan.Input, &input); err != nil {
		t.Fatal(err)
	}
	var add pageAdd
	if err = json.Unmarshal(input.Operations[0], &add); err != nil || len(add.Neutral) != 1 || len(add.Layers) != 1 || !strings.Contains(string(input.Operations[1]), add.Neutral[0]) {
		t.Fatal(string(plan.Input), err)
	}
	l := add.Layers[0]
	l.Root = "m2_" + strings.Repeat("8", 64)
	l.Bounds = Bounds{Width: 300, Height: 200}
	root := "m2_" + strings.Repeat("9", 64)
	brush, err := json.Marshal(agentCommand{"op": "set_layer_pixels", "id": l.ID, "pixel_bounds": l.Bounds, "manifest_root_id": root})
	if err != nil {
		t.Fatal(err)
	}
	for _, valid := range []bool{true, false} {
		if !valid {
			l.Opacity = 0.1
		}
		a, err := json.Marshal(agentCommand{"op": "add_layers", "layers": []Layer{l}})
		if err != nil {
			t.Fatal(err)
		}
		r := pageEditResult{Ops: []json.RawMessage{a, brush}}
		batch, err := r.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
		if !valid {
			if err == nil {
				t.Fatal("forged properties accepted")
			}
			continue
		}
		if err != nil || len(batch.Ops) != 1 {
			t.Fatalf("%v %s", err, batch.Ops)
		}
		doc, _, _, err := runOps(t.Context(), p.Base, batch.Ops)
		if err != nil || doc.Layers[1].Root != root || doc.Layers[1].Blend != "soft_light" {
			t.Fatal(doc, err)
		}
	}
	if _, err = pagePlanFor(t, p, strings.ReplaceAll(raw, "soft_light", "normal")); err == nil {
		t.Fatal("normal has no neutral fill")
	}
}

func TestPageEditVerifiedSelection(t *testing.T) {
	r := setupReplay(t)
	ctx := t.Context()
	doc := r.doc(t)
	box := Bounds{Width: 512, Height: 256}
	root := func(format string, left, right byte) string {
		t.Helper()
		in := ManifestInput{DocumentID: doc, Format: format, Bounds: box, Edge: 256}
		for i, fill := range []byte{left, right} {
			if fill == 0 {
				continue
			}
			in.Put = append(in.Put, Slot{Coordinate{i, 0}, r.upload(t, doc, format, 256, fill)})
		}
		id, err := CreateManifest(ctx, r.scope, in)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	selection := root("r8", 127, 0)
	a := agentTestLayer(testAgentA, 0)
	a.Root, a.Bounds = root("rgba8", 66, 33), box
	p := pageFixture(t, a)
	p.DocumentID = doc
	p.Selection = &AgentSelection{DocumentID: doc, LayerID: a.ID, Usage: "limited", ManifestID: selection, ID: "selected", Face: "image", Revision: 3}
	plan, err := pagePlanFor(t, p, `{"op":"select","shape":"none"},{"op":"fill","id":"@a","color":"#ff3344"}`)
	if err != nil {
		t.Fatal(err)
	}
	verify := func(left, right byte, want bool) {
		t.Helper()
		b, err := json.Marshal(agentCommand{"operations": []agentCommand{{"op": "set_layer_pixels", "id": a.ID, "manifest_root_id": root("rgba8", left, right), "pixel_bounds": box}}})
		if err != nil {
			t.Fatal(err)
		}
		err = r.service.VerifyPageEdit(ctx, r.scope, p, plan, b)
		if (err == nil) != want || err != nil && !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("%d %d: %v", left, right, err)
		}
	}
	verify(77, 33, true)
	verify(77, 34, false)
	verify(77, 0, false)
	verify(255, 33, false)

	// Two individually allowed soft edits cannot accumulate past the frozen
	// ceiling. Check the committed result once, including omitted old tiles.
	p.Brush = FineBrush
	plan, err = pagePlanFor(t, p, `{"op":"select","shape":"none"},{"op":"brush","id":"@a","points":[{"x":16,"y":10}]},{"op":"erase","id":"@a","points":[{"x":16,"y":10}]}`)
	if err != nil {
		t.Fatal(err)
	}
	verify(180, 33, true)
	verify(200, 33, false)
	verify(180, 0, false)

	a.Mask = &LayerMask{Enabled: true, Default: "black", Density: 1, Root: root("r8", 66, 33)}
	p.Base = pageFixture(t, a).Base
	p.Selection.Face = "mask"
	plan, err = pagePlanFor(t, p, `{"op":"brush","id":"@a","face":"mask","points":[{"x":3,"y":5}]},{"op":"erase","id":"@a","face":"mask","points":[{"x":5,"y":10}]}`)
	if err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		left, right byte
		valid       bool
	}{{193, 33, true}, {194, 33, false}, {100, 34, false}} {
		cmd := agentCommand{"op": "set_mask_pixels", "id": a.ID, "manifest_root_id": root("r8", test.left, test.right)}
		b, _ := json.Marshal(agentCommand{"operations": []agentCommand{cmd}})
		if err := r.service.VerifyPageEdit(ctx, r.scope, p, plan, b); (err == nil) != test.valid {
			t.Fatal(test, err)
		}
	}
}

func TestPageEditPlacementAndCrop(t *testing.T) {
	a := pageLayer(testAgentA, 0)
	p := pageFixture(t, a)
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		t.Fatal(err)
	}
	plan, err := pagePlanFor(t, p, `{"op":"crop","rect":{"x":11,"y":0,"width":250,"height":198},"discard_pixels":true}`)
	if err != nil {
		t.Fatal(err)
	}
	var in pageEditInput
	if err = json.Unmarshal(plan.Input, &in); err != nil {
		t.Fatal(err)
	}
	resize := agentTestInputs(t, `{"op":"resize_canvas","canvas":{"width":250,"height":198,"ppi":72,"color_space":"srgb8"},"shift_x":-11}`)[0]
	l := a
	l.Root = "m2_" + strings.Repeat("8", 64)
	l.Bounds = Bounds{X: -31, Y: 5, Width: 250, Height: 198}
	px := func(layer Layer) json.RawMessage {
		b, e := json.Marshal(agentCommand{"op": "set_layer_pixels", "id": layer.ID, "manifest_root_id": layer.Root, "pixel_bounds": layer.Bounds})
		if e != nil {
			t.Fatal(e)
		}
		return b
	}
	valid := pageEditResult{Ops: []json.RawMessage{resize, px(l)}}
	if _, err = valid.compile(t.Context(), store.TxAccountScope{}, p, plan, in); err != nil {
		t.Fatal(err)
	}
	l.Bounds.Width--
	for _, ops := range [][]json.RawMessage{{resize}, {resize, px(l)}} {
		if _, err = (pageEditResult{Ops: ops}).compile(t.Context(), store.TxAccountScope{}, p, plan, in); err == nil {
			t.Fatal("unexpected crop accepted")
		}
	}
	op := pageOp{Width: 600, Height: 200}
	source := &TransformSource{Root: l.Root, Bounds: Bounds{Width: 600, Height: 200}, ScaleX: .5, ScaleY: .5, Sampling: &Sampling{Top: 50}}
	out := Layer{Root: l.Root, Source: source, X: 0, Y: 50, Bounds: Bounds{Width: 300, Height: 100}}
	if !op.placed(d.Canvas, out) {
		t.Fatal("centered placement refused")
	}
	out.X++
	if op.placed(d.Canvas, out) {
		t.Fatal("forged placement accepted")
	}
}

func TestPageSharedSelectionMeasurement(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	const op = `{"op":"select","shape":"shared","input_id":"$shared"}`
	if _, err := pagePlanFor(t, p, op); err == nil {
		t.Fatal("implicit access without grant")
	}
	p.Selection = &AgentSelection{DocumentID: p.DocumentID, LayerID: testAgentA, Usage: "limited", ID: "selected", ManifestID: "r8", Face: "image", Revision: 3}
	plan, err := pagePlanFor(t, p, op)
	if err != nil || strings.Contains(string(plan.Input), "$shared") || !strings.Contains(string(plan.Input), `"input_id":"selected"`) {
		t.Fatal(err, string(plan.Input))
	}
	p.Selection.DocumentID = "other"
	if _, err = pagePlanFor(t, p, op); err == nil {
		t.Fatal("cross-document alias")
	}
}

func TestPageInspectionMeasurementBounds(t *testing.T) {
	in := deliveryInput{Rect: &Bounds{X: 4, Y: 8, Width: 16, Height: 24}, inspectionOptions: inspectionOptions{Measure: true}}
	for _, tc := range []struct {
		json string
		ok   bool
	}{
		{`{"empty":true}`, true},
		{`{"empty":false,"bounds":{"x":4,"y":8,"width":1,"height":1},"centroid":{"x":4.5,"y":8.5}}`, true},
		{`{"empty":true,"centroid":{"x":4,"y":8}}`, false},
		{`{"empty":false,"bounds":{"x":4,"y":8,"width":1,"height":1}}`, false},
		{`{"empty":false,"bounds":{"x":4,"y":8,"width":1,"height":1},"centroid":{"x":4,"y":8}}`, false},
		{`{"empty":false,"bounds":{"x":0,"y":8,"width":10,"height":2},"centroid":{"x":4.5,"y":8.5}}`, false},
	} {
		var m coverageMeasurement
		if err := json.Unmarshal([]byte(tc.json), &m); err != nil || in.acceptMeasurement(&m) != tc.ok {
			t.Fatal(tc, err)
		}
		if (&deliveryInput{}).acceptMeasurement(&m) {
			t.Fatal("unrequested metrics accepted")
		}
	}
	if in.acceptMeasurement(nil) {
		t.Fatal("missing measurement")
	}
}

func TestPageEditCompositeSampleReads(t *testing.T) {
	for _, kind := range []string{"group", "adjustment"} {
		layer := agentTestLayer(testAgentA, 1)
		layer.Kind = kind
		layer.Mask = &LayerMask{Default: "white", Enabled: true, Density: 1}
		if kind == "adjustment" {
			if err := json.Unmarshal([]byte(`{"type":"invert","version":1,"settings":{}}`), &layer.Adjustment); err != nil {
				t.Fatal(err)
			}
		}
		p := pageFixture(t, pageLayer(testAgentB, 0), layer)
		for _, face := range []string{"image", "mask"} {
			raw := `{"op":"sample","id":"@a","face":"` + face + `","x":2,"y":3},{"op":"invert","id":"@b"}`
			plan, err := pagePlanFor(t, p, raw)
			if err != nil {
				t.Fatal(kind, err)
			}
			var input pageEditInput
			if err := json.Unmarshal(plan.Input, &input); err != nil {
				t.Fatal(err)
			}
			got, err := input.reads()
			if err != nil || len(got) != 0 {
				t.Fatal("sample leaked into the independent write", kind, face, got, err)
			}
			plain, err := pagePlanFor(t, p, `{"op":"invert","id":"@b"}`)
			if err != nil || !slices.Equal(plan.Touched, plain.Touched) {
				t.Fatal("sample changed the write preconditions", plan.Touched, plain.Touched, err)
			}
		}
	}
}

func TestAgentStrokeFieldFeedback(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	for _, c := range []struct{ args, field, reason string }{
		{`{"op":"erase","id":"@a","face":"image","settings":{"opacity":1}}`, "points", "samples"},
		{`{"op":"erase","id":"@a","brush":{"size":50}}`, "brush", "settings"},
		{`{"op":"erase","id":"@a","line":{}}`, "line", "points"},
		{`{"op":"erase","id":"@a","points":[]}`, "points", "16384"},
		{`{"op":"erase","id":"@a","points":null}`, "points", "16384"},
		{`{"op":"erase","id":"@a","samples":null}`, "samples", "16384"},
		{`{"op":"erase","id":"@a","points":[{"x":1,"y":2}],"settings":{"opacity":0.5}}`, "settings.opacity", "50%"},
		{`{"op":"brush","id":"@a","points":[{"x":1,"y":2}],"settings":{"flow":101}}`, "settings.flow", "整数"},
		{`{"op":"dodge","id":"@a","points":[{"x":1,"y":2}],"settings":{"spacing":null}}`, "settings.spacing", "间距"},
		{`{"op":"burn","id":"@a","points":[{"x":1,"y":2}],"settings":null}`, "settings", "对象"},
		{`{"op":"erase","id":"@a","points":[],"samples":[]}`, "points", "二选一"},
		{`{"id":"@a"}`, "op", "操作名"},
	} {
		var field *creativeops.FieldError
		_, err := pagePlanFor(t, p, `{"op":"select","shape":"all"},`+c.args)
		if !errors.As(err, &field) || field.Field() != "operations[1]."+c.field || !strings.Contains(field.Message, c.reason) {
			t.Fatal(c, err)
		}
	}
	for _, v := range []string{"1", "50", "100"} {
		if _, err := pagePlanFor(t, p, `{"op":"erase","id":"@a","points":[{"x":8,"y":5}],"settings":{"opacity":`+v+`}}`); err != nil {
			t.Fatal(err)
		}
	}
	for _, code := range []string{"layers", "points", "stamps", "operations", "fills", "area", "bytes"} {
		data := renderFailure("paint_image", &PageFailure{Code: "paint_" + code, Field: "ops[0]"})
		if data["code"] != "paint_"+code || data["field"] != "ops[0]" || !strings.Contains(data["hint"].(string), "没有写入") {
			t.Fatal(data)
		}
	}
}

func TestPageEditStrokeGroups(t *testing.T) {
	a := pageLayer(testAgentA, 0)
	a.Mask = &LayerMask{Enabled: true, Default: "white", Density: 1}
	p := pageFixture(t, a, pageLayer(testAgentB, 1))
	const paint = `{"op":"brush","id":"@a","points":[{"x":20,"y":10}]}`
	const erase = `{"op":"erase","id":"@a","face":"image","samples":[{"x":20,"y":10,"pressure":0}]}`
	const mask = `{"op":"brush","id":"@a","face":"mask","points":[{"x":20,"y":14}]}`
	const other = `{"op":"brush","id":"@b","points":[{"x":30,"y":10}]}`
	if _, err := pagePlanFor(t, p, paint+","+erase); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("frozen v1 accepted grouped strokes", err)
	}
	old, err := pagePlanFor(t, p, paint)
	if err != nil || bytes.Contains(old.Input, []byte("brush_features")) || bytes.Contains(old.Input, []byte("stroke_groups")) {
		t.Fatal("changed legacy plan", string(old.Input), err)
	}
	p.Brush = FineBrush
	for _, gap := range []string{
		`{"op":"sample","id":"@a","x":3,"y":5}`, `{"op":"select","shape":"none"}`,
		`{"op":"set_context","foreground":"#ff0000"}`, `{"op":"load_mask","id":"@a"}`, mask, other,
	} {
		_, err := pagePlanFor(t, p, strings.Join([]string{paint, gap, erase}, ","))
		var field *creativeops.FieldError
		if !errors.As(err, &field) || field.Field() != "operations[2].face" {
			t.Fatal("unsafe grouping", gap, err)
		}
	}
	plan, err := pagePlanFor(t, p, strings.Join([]string{paint, erase, paint, mask, mask, other}, ","))
	var input pageEditInput
	if err != nil || json.Unmarshal(plan.Input, &input) != nil || len(input.Operations) != 6 ||
		!slices.Equal(plan.BrushFeatures, []string{"fine-v1"}) || !slices.Equal(input.BrushFeatures, plan.BrushFeatures) ||
		!slices.Equal(input.StrokeGroups, []strokeGroup{{0, 2}, {3, 4}}) {
		t.Fatalf("plan=%s err=%v", plan.Input, err)
	}
	image := `{"op":"set_layer_pixels","id":"@a","manifest_root_id":"m2_` + strings.Repeat("9", 64) + `","pixel_bounds":{"x":0,"y":0,"width":6,"height":2}}`
	alpha := `{"op":"set_mask_pixels","id":"@a","manifest_root_id":"m2_` + strings.Repeat("8", 64) + `"}`
	second := strings.Replace(image, "@a", "@b", 1)
	compile := func(ops ...string) (agentBatch, error) {
		r := pageEditResult{Ops: agentTestInputs(t, strings.Join(ops, ","))}
		return r.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
	}
	if batch, err := compile(image, alpha, second); err != nil || len(batch.Ops) != 3 {
		t.Fatal("valid image and mask", batch, err)
	}
	for _, ops := range [][]string{{image, second}, {alpha, image, second}, {image, image, second}, {image, alpha, second, second}} {
		if _, err := compile(ops...); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal(ops, err)
		}
		result, _ := json.Marshal(pageEditResult{Ops: agentTestInputs(t, strings.Join(ops, ","))})
		if err := (TileUploads{}).VerifyPageEdit(t.Context(), store.AccountScope{}, p, plan, result); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("unmatched candidates reached tile verification", ops, err)
		}
	}
	// A cancelled group still consumes its planned slot. It is removed only
	// after matching, without dirtying the existing mask or dropping other edits.
	noop := `{"op":"set_mask_pixels","id":"@a","manifest_root_id":""}`
	if batch, err := compile(image, noop, second); err != nil || len(batch.Ops) != 2 {
		t.Fatal("cancelled group", batch, err)
	}
	for _, groups := range [][]strokeGroup{nil, {{0, 3}}, {{0, 2}, {2, 4}}, {{-1, 2}}, {{3, 4}, {0, 2}}} {
		input.StrokeGroups = groups
		if _, err := compile(image, alpha, second); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("accepted corrupt mapping", groups, err)
		}
	}
}

func TestPageEditFineNewLayer(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	p.Brush = FineBrush
	const raw = `{"op":"add_layers","layers":[{"kind":"pixel","key":"ink","name":"笔迹"}]},
	{"op":"brush","id":"$ink","points":[{"x":1,"y":4}]},
	{"op":"erase","id":"$ink","points":[{"x":1,"y":4}]}`
	plan, err := pagePlanFor(t, p, raw)
	var input pageEditInput
	if err != nil || json.Unmarshal(plan.Input, &input) != nil || !slices.Equal(input.StrokeGroups, []strokeGroup{{1, 2}}) {
		t.Fatal(string(plan.Input), err)
	}
	var add pageAdd
	if err := json.Unmarshal(input.Operations[0], &add); err != nil {
		t.Fatal(err)
	}
	create, _ := json.Marshal(agentCommand{"op": "add_layers", "layers": add.Layers})
	for _, changed := range []bool{true, false} {
		root, box := "", Bounds{}
		if changed {
			root, box = "m2_"+strings.Repeat("6", 64), Bounds{Width: 15, Height: 20}
		}
		pixels, _ := json.Marshal(agentCommand{"op": "set_layer_pixels", "id": add.Layers[0].ID, "manifest_root_id": root, "pixel_bounds": box})
		r := pageEditResult{Ops: []json.RawMessage{create, pixels}}
		b, err := r.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
		if err != nil || changed && (len(b.Ops) != 1 || !bytes.Contains(b.Ops[0], []byte(root))) || !changed && len(b.Ops) != 0 {
			t.Fatalf("changed=%v commands=%s err=%v", changed, b.Ops, err)
		}
	}
}

func TestPageEditFineDynamics(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	const start = `{"op":"set_context","tool":"brush","brush":{"size":8,"opacity":70,"preset":{"id":"round-hard","version":2}}}`
	const pen = `{"op":"brush","id":"@a","samples":[{"x":4,"y":5},{"x":8,"y":9,"pressure":0}],"dynamics":`
	const profile = `{"min_width_px":8,"start_px":0,"end_px":5,"width":[[0,0],[0.5,5000],[1,0]],"opacity":[[0,0.7],[1,0]]}`
	for _, raw := range []string{start, pen + profile + "}"} {
		if _, err := pagePlanFor(t, p, raw); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("old registry accepted fine expressions", raw, err)
		}
	}
	p.Brush = FineBrush
	for _, tc := range []struct{ args, field string }{
		{profile, ""}, {`{"min_width_px":9}`, ".min_width_px"}, {`{"start_px":-1}`, ".start_px"},
		{`{"end_px":null}`, ".end_px"}, {`{"pressure_size":true}`, "!"}, {`null`, "!"},
		{`{"width":[]}`, ".width"}, {`{"width":[[0,1],[0,2]]}`, ".width"},
		{`{"width":[[0,null]]}`, ".width"}, {`{"width":[[0,2,1]]}`, ".width"},
		{`{"width":[[0,5001]]}`, ".width"}, {`{"opacity":[[0,0.71]]}`, ".opacity"},
		{`{"opacity":[[1.5,0.1]]}`, ".opacity"},
	} {
		_, err := pagePlanFor(t, p, start+","+pen+profile+"},"+pen+tc.args+"}")
		if tc.field == "" {
			if err != nil {
				t.Fatal(err)
			}
			continue
		}
		var field *creativeops.FieldError
		if !errors.As(err, &field) || field.Field() != "operations[2].dynamics"+strings.TrimSuffix(tc.field, "!") {
			t.Fatal(tc, err)
		}
	}
	compiler, _ := newPageCompiler(p)
	in := pageEditInput{History: agentTestInputs(t, start)}
	plan, err := compiler.preparePageOps(t.Context(), store.TxAccountScope{}, p, in, agentTestInputs(t, `{"op":"sample","x":1,"y":1}`))
	if err != nil || !slices.Equal(plan.BrushFeatures, []string{"fine-v1"}) {
		t.Fatal("lost fine history", string(plan.Input), err)
	}
}

func TestFineMixedAdditionSurvivesCancellation(t *testing.T) {
	l := pageLayer(testAgentA, 0)
	p := pageFixture(t, l)
	p.Brush = FineBrush
	for _, target := range []string{"@a", "$ink"} {
		const layers = `{"op":"add_layers","layers":[{"kind":"pixel","key":"ink","name":"笔迹"},{"kind":"adjustment","name":"反相","adjustment":{"type":"invert","version":1,"settings":{}}}]},`
		plan, err := pagePlanFor(t, p, layers+`{"op":"brush","id":"`+target+`","points":[{"x":2,"y":4}],"settings":{"opacity":0}}`)
		var input pageEditInput
		if err != nil || json.Unmarshal(plan.Input, &input) != nil {
			t.Fatal(err)
		}
		var add pageAdd
		if err := json.Unmarshal(input.Operations[0], &add); err != nil {
			t.Fatal(err)
		}
		create, _ := json.Marshal(agentCommand{"op": "add_layers", "layers": add.Layers})
		base, want := l, 2
		if target == "$ink" {
			base, want = add.Layers[0], 1
		}
		pixels, _ := json.Marshal(agentCommand{"op": "set_layer_pixels", "id": base.ID, "manifest_root_id": base.Root, "pixel_bounds": base.Bounds})
		r := pageEditResult{Ops: []json.RawMessage{create, pixels}}
		b, err := r.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
		var saved pageAdd
		if err != nil || len(b.Ops) != 1 || json.Unmarshal(b.Ops[0], &saved) != nil || len(saved.Layers) != want ||
			saved.Layers[want-1].ID != add.Layers[1].ID || saved.Layers[want-1].Kind != "adjustment" {
			t.Fatalf("target %s lost independent layers %s: %v", target, b.Ops, err)
		}
	}
}

func TestFineContextPresetByTool(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	p.Brush = FineBrush
	for _, tool := range []string{"brush", "eraser", "dodge", "burn"} {
		set := `{"op":"set_context","tool":"` + tool + `"}`
		for _, version := range []string{"1", "2"} {
			brush := `"brush":{"preset":{"id":"round-hard","version":` + version + `}}`
			for _, raw := range []string{set + "," + `{"op":"set_context",` + brush + `}`, strings.TrimSuffix(set, "}") + "," + brush + "}"} {
				_, err := pagePlanFor(t, p, raw)
				want := (tool == "brush" || tool == "eraser") == (version == "2")
				if (err == nil) != want {
					t.Errorf("context %s valid=%v got %v", raw, want, err)
				}
			}
		}
	}
}

func TestStudioBrushPlan(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	const pen = `{"op":"brush","id":"@a","points":[{"x":2,"y":4}]`
	const shape = `{"aspect":0.25,"angle_deg":-25,"follow":true}`
	const line = pen + `,"settings":` + shape + `}`
	const context = `{"op":"set_context","tool":"brush","brush":` + shape + `}`
	for _, env := range []BrushEnvironment{LegacyBrush, FineBrush} {
		p.Brush = env
		for _, raw := range []string{line, context} {
			if _, err := pagePlanFor(t, p, raw); err == nil {
				t.Fatal("old environment accepted shape", env, raw)
			}
		}
	}
	p.Brush = StudioBrush
	for _, tc := range []struct {
		raw  string
		want BrushEnvironment
	}{
		{pen + "}", FineBrush},
		{line, StudioBrush},
		{context + "," + pen + "}", StudioBrush},
		{line + "," + strings.Replace(line, `"brush"`, `"erase"`, 1), StudioBrush},
	} {
		plan, err := pagePlanFor(t, p, tc.raw)
		var in pageEditInput
		if err != nil || !slices.Equal(plan.BrushFeatures, tc.want.features()) || json.Unmarshal(plan.Input, &in) != nil {
			t.Fatal(tc, err, string(plan.Input))
		}
		if _, err := in.resultSlots(plan); err != nil {
			t.Fatal(err)
		}
	}
	for k, v := range map[string]string{"aspect": "0", "angle_deg": "null", "follow": "1"} {
		_, err := pagePlanFor(t, p, pen+`,"settings":{"`+k+`":`+v+`}}`)
		var field *creativeops.FieldError
		if !errors.As(err, &field) || field.Field() != "operations[0].settings."+k {
			t.Fatal(k, err)
		}
	}
}

func TestPageEditSampleColors(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	plan, err := pagePlanFor(t, p, `{"op":"sample","x":0,"y":1},{"op":"sample","x":1,"y":1}`)
	if err != nil {
		t.Fatal(err)
	}
	var input pageEditInput
	if err := json.Unmarshal(plan.Input, &input); err != nil || input.SampleCount != 2 || !input.SamplesOnly || !plan.SamplesOnly {
		t.Fatal(err)
	}
	if reads, err := input.reads(); err != nil || len(reads) > 0 {
		t.Fatal("sample values must not add layer reads", reads, err)
	}
	result := pageEditResult{Ops: []json.RawMessage{}, Sample: "#102030"}
	for _, tc := range []struct {
		colors []string
		valid  bool
	}{
		{nil, true}, {[]string{}, false}, {[]string{"#102030"}, false},
		{[]string{"#123ABC", "#102030"}, true}, {[]string{"#102030", "#102030"}, true},
		{[]string{"#112233", "#102030", "#102030"}, false}, {[]string{"#112233", "#FFFFFF"}, false},
		{[]string{"other", "#102030"}, false},
	} {
		result.SampleColors = nil
		if tc.colors != nil {
			result.SampleColors = make([]*string, len(tc.colors))
			for i := range tc.colors {
				result.SampleColors[i] = &tc.colors[i]
			}
		}
		batch, err := result.compile(t.Context(), store.TxAccountScope{}, p, plan, input)
		if (err == nil) != tc.valid || len(batch.Ops) > 0 || (err == nil && !slices.Equal(batch.Touched, []string{"canvas", "layers"})) {
			t.Fatalf("colors %v, batch %v, err %v", tc.colors, batch, err)
		}
	}
	// Old in-flight jobs still own their original run step, even if their
	// operations happen to be all samples.
	input.SampleCount, input.SamplesOnly, plan.SamplesOnly = 0, false, false
	result.SampleColors = []*string{&result.Sample, &result.Sample}
	if _, err := result.compile(t.Context(), store.TxAccountScope{}, p, plan, input); err == nil {
		t.Fatal("unsolicited colors on old job")
	}
	result.SampleColors = nil
	if _, err := result.compile(t.Context(), store.TxAccountScope{}, p, plan, input); err != nil {
		t.Fatal(err)
	}
}

func TestReadOnlySampleCoverage(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	p.Raw = agentTestInputs(t, `{"document_id":"cwdoc_a","based_on_revision":"3","operations":[{"op":"sample","x":299.5,"y":199.5}]}`)[0]
	p.Selection = &AgentSelection{ID: "unrelated", Usage: "limited"}
	plan, err := preparePageEdit(t.Context(), store.TxAccountScope{}, p)
	if err != nil || !plan.SamplesOnly || bytes.Contains(plan.Input, []byte("unrelated")) {
		t.Fatal("last pixel center or unrelated selection", err, string(plan.Input))
	}
	for _, pos := range []string{`"x":300,"y":1`, `"x":0,"y":200`, `"x":-0.1,"y":2`, `"x":0,"y":-0.1`} {
		if _, err := pagePlanFor(t, p, `{"op":"sample",`+pos+`}`); err == nil {
			t.Fatal("out of bounds", pos)
		}
	}
	delete(p.Scope.layers, testAgentA)
	if _, err := preparePageEdit(t.Context(), store.TxAccountScope{}, p); err == nil {
		t.Fatal("composite sample without read scope")
	}
}

func TestPageSampleEmpty(t *testing.T) {
	p := pageFixture(t, pageLayer(testAgentA, 0))
	const pick = `{"op":"sample","x":1,"y":1}`
	for _, tc := range []struct {
		ops, result string
		ok          bool
	}{
		{pick, `{"operations":[],"sample_colors":[null]}`, true},
		{pick, `{"operations":[],"sample_colors":[null],"sample":"#111111"}`, false},
		{pick, `{"operations":[],"sample_colors":[""]}`, false},
		{pick, `{"operations":[{"op":"invert"}],"sample_colors":[null]}`, false},
		{pick + "," + pick, `{"operations":[],"sample_colors":["#ffffff",null]}`, true},
		{pick + "," + pick, `{"operations":[],"sample_colors":[null,"#001122"],"sample":"#001122"}`, true},
		{pick + "," + pick, `{"operations":[],"sample_colors":[null,"#001122"]}`, false},
		{pick + `,{"op":"select","shape":"all"}`, `{"operations":[],"sample_colors":[null]}`, false},
	} {
		plan, err := pagePlanFor(t, p, tc.ops)
		if err != nil {
			t.Fatal(err)
		}
		err = (TileUploads{}).VerifyPageEdit(t.Context(), store.AccountScope{}, p, plan, []byte(tc.result))
		if (err == nil) != tc.ok {
			t.Fatal(tc, err)
		}
	}
	f := &PageFailure{Code: "paint_sample_empty", Field: "operations[2]", Message: "untrusted"}
	if v := renderFailure("edit_image_doc", f); v["field"] != f.Field || v["code"] != f.Code || v["message"] == f.Message {
		t.Fatal(v)
	}
}
