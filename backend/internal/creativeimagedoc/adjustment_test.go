package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const (
	curvesJSON     = `{"type":"curves","version":1,"settings":{"rgb":[[0,255],[128,127],[255,0]],"red":[[0,0],[255,255]],"green":[[0,0],[255,255]],"blue":[[0,0],[255,255]]}}`
	levelsJSON     = `{"type":"levels","version":1,"settings":{"rgb":[1,10,255,255,0],"red":[2,999,3,17,17],"green":[0,100,255,0,255],"blue":[0,100,255,0,255]}}`
	hueJSON        = `{"type":"hue_saturation","version":1,"settings":{"master":[180,100,-100],"reds":[-180,-100,100],"yellows":[0,0,0],"greens":[0,0,0],"cyans":[0,0,0],"blues":[0,0,0],"magentas":[0,0,0]}}`
	brightnessJSON = `{"type":"brightness_contrast","version":1,"settings":{"brightness":150,"contrast":-50}}`
	balanceJSON    = `{"type":"color_balance","version":1,"settings":{"shadows":[100,-100,0],"midtones":[0,0,0],"highlights":[0,0,0],"preserve_luminosity":false}}`
)

func TestAdjustmentLegacy(t *testing.T) {
	d := testState()
	snap, err := d.snapshot()
	if err != nil || strings.Contains(string(snap.Payload.LayeredImage), "adjustment") {
		t.Fatal(err)
	}
	if got := fingerprint(d, creativecanvas.ImageExportParams{}); got != "imgv1:4f47b3bfbeba366154904037f0c2961bbdd3af2d23e9373bad8d3779ddaf84b0" {
		t.Fatal(got)
	}
}

func TestAdjustmentWire(t *testing.T) {
	for _, good := range []string{curvesJSON, levelsJSON, hueJSON, brightnessJSON, balanceJSON} {
		l := exampleLayer(1)
		l.Kind = "adjustment"
		raw, _ := json.Marshal(l)
		input := strings.TrimSuffix(string(raw), "}") + `,"adjustment":` + good + `}`
		d := testState()
		if err := maskCommand(t, &d, `{"op":"add_layers","layers":[`+input+`]}`); err != nil {
			t.Errorf("valid %s: %v", good, err)
		}
	}
}

func TestAdjustmentReject(t *testing.T) {
	for _, v := range [][3]string{
		{curvesJSON, "128,127", "0,0"}, {curvesJSON, "128,127", "128,256"}, {curvesJSON, "128,127", "127"}, {curvesJSON, "255,0", "254,0"},
		{curvesJSON, "0,255", "1,255"}, {curvesJSON, "[128,127],", strings.Repeat("[128,127],", 15)}, {curvesJSON, "red", "RED"},
		{levelsJSON, ",10,", ",9,"}, {levelsJSON, "999", "1000"}, {levelsJSON, "2,999,3", "3,100,3"}, {levelsJSON, "17,17", "17,17,17"},
		{hueJSON, "180,100", "181,100"}, {hueJSON, "180,100", "180,101"}, {hueJSON, "magentas", "purple"}, {hueJSON, "0,0,0", "0,0,null"},
		{balanceJSON, "false", "0"}, {balanceJSON, "false", "null"}, {balanceJSON, "-100", "-101"},
		{brightnessJSON, "150", "151"}, {brightnessJSON, "-50", "-51"}, {brightnessJSON, "150", "1.5"}, {brightnessJSON, "150", "null"}, {brightnessJSON, "150", `150,"other":1`},
		{brightnessJSON, `"contrast":-50`, `"contrast":-50,"contrast":0`}, {brightnessJSON, `"brightness":150,`, ""},
		{brightnessJSON, `"version":1`, `"version":2`}, {brightnessJSON, "settings", "Settings"}, {brightnessJSON, "type", "TYPE"}, {brightnessJSON, "brightness_contrast", "unknown"},
	} {
		raw := strings.Replace(v[0], v[1], v[2], 1)
		var a Adjustment
		if err := json.Unmarshal([]byte(raw), &a); err == nil {
			t.Errorf("accepted %s", raw)
		}
	}
}

func adjustedLayer(t *testing.T, n int, raw string) Layer {
	t.Helper()
	l := exampleLayer(n)
	l.Kind = "adjustment"
	if err := json.Unmarshal([]byte(raw), &l.Adjustment); err != nil {
		t.Fatal(err)
	}
	return l
}

func TestAdjustmentShape(t *testing.T) {
	for _, change := range []func(*Layer){
		func(l *Layer) { l.Kind = "pixel" }, func(l *Layer) { l.Kind = "group" }, func(l *Layer) { l.Adjustment = nil },
		func(l *Layer) { l.Bounds.X = 1 }, func(l *Layer) { l.Blend = "pass_through" }, func(l *Layer) { l.PixelsLocked = true },
		func(l *Layer) { l.TransparencyLocked = true }, func(l *Layer) { l.Source = &TransformSource{} },
		func(l *Layer) { l.Root = "m2_" + strings.Repeat("a", 64); l.Bounds.Width, l.Bounds.Height = 1, 1 },
	} {
		l := adjustedLayer(t, 1, curvesJSON)
		change(&l)
		if l.valid() {
			t.Errorf("accepted %+v", l)
		}
	}
	d := testState()
	l := adjustedLayer(t, 1, brightnessJSON)
	d.Layers = append(d.Layers, l)
	p := creativecanvas.ImageExportParams{Width: 5, Height: 5}
	before := fingerprint(d, p)
	d.Layers[1] = adjustedLayer(t, 1, `{"version":1,"settings":{"contrast":-50,"brightness":150},"type":"brightness_contrast"}`)
	if fingerprint(d, p) != before {
		t.Fatal("reordered keys changed export")
	}
	d.Layers[1] = adjustedLayer(t, 1, strings.Replace(brightnessJSON, "150", "149", 1))
	if fingerprint(d, p) == before {
		t.Fatal("visible adjustment did not invalidate export")
	}
	d.Layers[1].Visible = false
	hidden := fingerprint(d, p)
	d.Layers[1].Adjustment = l.Adjustment
	if fingerprint(d, p) != hidden {
		t.Fatal("hidden adjustment invalidated export")
	}
}

func TestAdjustmentStrictInput(t *testing.T) {
	l := adjustedLayer(t, 1, brightnessJSON)
	raw, err := json.Marshal(l)
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range [][2]string{
		{`"visible":true,`, ""}, {`"x":0`, `"x":null`}, {`"height":0`, `"height":null`},
		{`"kind":"adjustment"`, `"kind":"adjustment","manifest_root_id":""`},
		{`"adjustment":`, `"ADJUSTMENT":`},
	} {
		bad := strings.Replace(string(raw), v[0], v[1], 1)
		var input layerInput
		if bad == string(raw) || json.Unmarshal([]byte(bad), &input) == nil {
			t.Fatal("invalid input accepted", bad)
		}
	}
	zero := adjustedLayer(t, 1, strings.Replace(curvesJSON, "128,127", "128,0", 1))
	negativeZero := adjustedLayer(t, 1, strings.Replace(curvesJSON, "128,127", "128,-0", 1))
	if *zero.Adjustment != *negativeZero.Adjustment {
		t.Fatal("signed zero changed settings")
	}
}

func TestAdjustmentMaskOwnership(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	foreign := r
	foreign.scope = r.other
	l := adjustedLayer(t, 1, curvesJSON)
	for _, tc := range []struct {
		root string
		want error
	}{
		{foreign.root(t, foreign.doc(t), "r8", 512, 11), creativedocument.ErrNotFound},
		{r.root(t, doc, "rgba8", 512, 11), creativeops.ErrValidation},
		{r.root(t, doc, "r8", 512, 11), nil},
	} {
		l.Mask = &LayerMask{Default: "black", Density: 1, Enabled: true, Root: tc.root}
		op := map[string]any{"op": "add_layers", "layers": []Layer{l}}
		if err := r.command(t, doc, map[string]string{"canvas": "1", "layers": "1"}, "", op); !errors.Is(err, tc.want) {
			t.Fatal(err, tc.want)
		}
	}
}

func TestAdjustmentSnapshotLimit(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	layers := make([]Layer, 512)
	for i := range layers {
		l := adjustedLayer(t, i, curvesJSON)
		l.Name = strings.Repeat("调", 200)
		layers[i] = l
	}
	op := map[string]any{"op": "add_layers", "layers": layers}
	if err := r.command(t, doc, map[string]string{"layers": "1"}, "", op); !errors.Is(err, creativedocument.ErrSizeLimit) {
		t.Fatal(err)
	}
	r.add(t, doc, layers[:1])
}

func TestAdjustmentReadDependencies(t *testing.T) {
	ctx := WithReader(t.Context(), "adjustments-v1")
	d := testState()
	l := adjustedLayer(t, 1, curvesJSON)
	l.Mask = &LayerMask{Default: "white", Density: 1, Enabled: true}
	l.PositionLocked = true
	d.Layers = append(d.Layers, l)
	k := "layer:" + l.ID
	clone := exampleLayer(2)
	duplicate := json.RawMessage(`{"op":"duplicate_layers","layers":[{"source_id":"` + l.ID + `","id":"` + clone.ID + `","parent_id":null,"order":2}]}`)
	base := selectionCurrent(t, d)
	copied, checks, changes, err := runOps(ctx, base, []json.RawMessage{duplicate})
	if err != nil || !slices.Equal(checks, []string{"canvas", k, k + ":mask", "layers"}) || slices.Contains(changes.Changed, k) || slices.Contains(changes.Changed, k+":mask") {
		t.Fatal(checks, changes, err)
	}
	patch := func(v string) json.RawMessage {
		return json.RawMessage(`{"op":"update_layers","layers":[{"id":"` + l.ID + `","adjustment":` + v + `}]}`)
	}
	tune := patch(strings.Replace(curvesJSON, "127", "11", 1))
	edited, checks, changes, err := runOps(ctx, selectionCurrent(t, copied), []json.RawMessage{tune})
	if err != nil || !slices.Equal(checks, []string{k}) || !slices.Equal(changes.Changed, checks) || *edited.Layers[2].Adjustment != *l.Adjustment || *edited.Layers[1].Adjustment == *l.Adjustment {
		t.Fatal(checks, changes, err)
	}
	mask := json.RawMessage(`{"op":"set_mask_pixels","id":"` + l.ID + `","manifest_root_id":"m2_` + strings.Repeat("b", 64) + `"}`)
	for _, ops := range [][]json.RawMessage{
		{tune, duplicate}, {mask, duplicate}, {patch("null")}, {patch(levelsJSON)},
		{json.RawMessage(`{"op":"set_layer_pixels","id":"` + l.ID + `","pixel_bounds":{}}`)},
		{json.RawMessage(`{"op":"update_layers","layers":[{"id":"` + d.Layers[0].ID + `","adjustment":` + levelsJSON + `}]}`)},
	} {
		if _, _, _, err := runOps(ctx, base, ops); !errors.Is(err, creativeops.ErrValidation) {
			t.Errorf("accepted %s: %v", ops, err)
		}
	}
	d.Layers[1].Locked = true
	if _, _, _, err := runOps(ctx, selectionCurrent(t, d), []json.RawMessage{tune}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("all lock", err)
	}
}

func TestAdjustmentClippingAndRestore(t *testing.T) {
	ctx := WithReader(t.Context(), "adjustments-v1")
	d := testState()
	mid := exampleLayer(1)
	l := adjustedLayer(t, 2, curvesJSON)
	l.Clipped = true
	d.Layers = append(d.Layers, mid, l)
	base := selectionCurrent(t, d)
	for _, op := range []string{
		`{"op":"remove_layers","ids":["` + mid.ID + `"]}`,
		`{"op":"update_layers","layers":[{"id":"` + mid.ID + `","clipped":true}]}`,
		`{"op":"reparent_layers","layers":[{"id":"` + d.Layers[0].ID + `","parent_id":null,"order":1},{"id":"` + mid.ID + `","parent_id":null,"order":0}]}`,
	} {
		if _, _, _, err := runOps(ctx, base, []json.RawMessage{json.RawMessage(op)}); !errors.Is(err, creativeops.ErrValidation) {
			t.Errorf("accepted %s: %v", op, err)
		}
	}
	// Moving the entire clipped chain as a unit preserves the original base.
	move := json.RawMessage(`{"op":"reparent_layers","layers":[{"id":"` + mid.ID + `","parent_id":null,"order":4},{"id":"` + l.ID + `","parent_id":null,"order":5}]}`)
	if _, _, _, err := runOps(ctx, base, []json.RawMessage{move}); err != nil {
		t.Fatal(err)
	}
	d.Layers[0].Order, d.Layers[1].Order = 1, 0
	if _, _, _, err := restoreUnits(selectionCurrent(t, d), base, []string{"layers"}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("restore rebound clipped adjustment", err)
	}
	for _, other := range []Layer{exampleLayer(2), adjustedLayer(t, 2, levelsJSON)} {
		d.Layers[2] = other
		if _, _, _, err := restoreUnits(selectionCurrent(t, d), base, []string{"layer:" + l.ID}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("restore replaced kind", err)
		}
	}
	d.Layers[0] = adjustedLayer(t, 0, levelsJSON)
	d.Layers[0].Order = 1
	d.Layers[2] = l
	if d.validate() == nil {
		t.Fatal("adjustment used as base")
	}
}

func TestAdjustmentMergeScope(t *testing.T) {
	ctx := WithReader(t.Context(), "adjustments-v1")
	d := testState()
	d.Layers = append(d.Layers, exampleLayer(1), adjustedLayer(t, 2, curvesJSON), exampleLayer(3))
	d.Layers[2].Clipped = true
	d.Layers[3].Clipped = true
	for _, tc := range []struct {
		start, end int
		valid      bool
	}{{1, 4, true}, {0, 3, false}, {0, 4, true}, {2, 4, false}} {
		var ids []string
		for _, l := range d.Layers[tc.start:tc.end] {
			ids = append(ids, l.ID)
		}
		op, err := json.Marshal(map[string]any{"op": "merge_layers", "ids": ids, "layer": exampleLayer(4)})
		if err != nil {
			t.Fatal(err)
		}
		_, _, _, err = runOps(ctx, selectionCurrent(t, d), []json.RawMessage{op})
		if (err == nil) != tc.valid {
			t.Errorf("merge %+v: %v", tc, err)
		}
	}
}

func TestAdjustmentRestoreCollectionRequiresCanvas(t *testing.T) {
	d := testState()
	l := adjustedLayer(t, 1, curvesJSON)
	l.Mask = &LayerMask{Default: "black", Density: 1, Enabled: true}
	d.Layers = append(d.Layers, l)
	old, current := selectionCurrent(t, d), selectionCurrent(t, testState())
	restored, checks, changes, err := restoreUnits(old, current, []string{"layers"})
	if err != nil || !slices.Equal(checks, []string{"layers", "canvas"}) || slices.Contains(changes.Changed, "canvas") || len(restored.Layers) != 2 {
		t.Fatal(checks, changes, err)
	}
}

func TestAdjustmentNoMaskCopy(t *testing.T) {
	d := testState()
	l := adjustedLayer(t, 1, hueJSON)
	d.Layers = append(d.Layers, l)
	duplicate := json.RawMessage(`{"op":"duplicate_layers","layers":[{"source_id":"` + l.ID + `","id":"` + exampleLayer(2).ID + `","parent_id":null,"order":2}]}`)
	copied, checks, changes, err := runOps(WithReader(t.Context(), "adjustments-v1"), selectionCurrent(t, d), []json.RawMessage{duplicate})
	if err != nil || !slices.Equal(checks, []string{"layer:" + l.ID, "layers"}) || slices.Contains(changes.Changed, "layer:"+l.ID) || len(copied.Layers) != 3 {
		t.Fatal(checks, changes, err)
	}
}

func TestMergeVisibleAdjustmentLayers(t *testing.T) {
	ctx := WithReader(t.Context(), "adjustments-v1")
	d := testState()
	base, hidden, adj := exampleLayer(1), exampleLayer(2), adjustedLayer(t, 3, curvesJSON)
	hidden.Visible, hidden.Locked = false, true
	output := exampleLayer(4)
	output.Order = base.Order
	run := func(ok bool, layers []Layer, ids ...string) (DocumentState, []string) {
		t.Helper()
		d.Layers = layers
		op, err := json.Marshal(map[string]any{"op": "merge_layers", "ids": ids, "layer": output})
		if err != nil {
			t.Fatal(err)
		}
		merged, checks, _, err := runOps(ctx, selectionCurrent(t, d), []json.RawMessage{op})
		if (err == nil) != ok {
			t.Fatalf("merge %v expected %v got %v", ids, ok, err)
		}
		return merged, checks
	}
	layers := []Layer{exampleLayer(0), adj, hidden, base}
	merged, _ := run(true, layers, adj.ID, base.ID)
	if len(merged.Layers) != 3 || merged.Layers[1].ID != hidden.ID || merged.Layers[1].Visible {
		t.Fatal(merged.Layers)
	}
	hidden.Locked = false
	run(false, []Layer{base, hidden, adj}, base.ID, hidden.ID, adj.ID)
	run(false, []Layer{base, hidden, adj}, hidden.ID, adj.ID)
	top := exampleLayer(5)
	run(false, []Layer{base, adj, top}, adj.ID, top.ID)
	group := exampleLayer(6)
	group.Kind = "group"
	group.Mask = &LayerMask{Default: "white", Density: 1, Enabled: true}
	base.Parent, adj.Parent, hidden.Parent = &group.ID, &group.ID, &group.ID
	output.Parent = &group.ID
	run(true, []Layer{group, base, hidden, adj}, base.ID, adj.ID)
	output.Parent = nil
	output.Order = 0
	merged, checks := run(true, []Layer{exampleLayer(0), group, base, hidden, adj}, exampleLayer(0).ID, base.ID, adj.ID)
	if len(merged.Layers) != 3 || !slices.Contains(checks, "layer:"+group.ID+":mask") {
		t.Fatal(merged.Layers, checks)
	}
	restored, _, _, err := restoreUnits(selectionCurrent(t, d), selectionCurrent(t, merged), []string{"layers"})
	if err != nil || len(restored.Layers) != 5 || restored.Layers[3].Visible || restored.Layers[4].Adjustment == nil {
		t.Fatalf("restore hidden group: %v, %v", restored.Layers, err)
	}
	group.Visible = false
	run(false, []Layer{exampleLayer(0), group, base, hidden, adj}, exampleLayer(0).ID, base.ID, adj.ID)
}

func TestAdjustmentExtendedReaders(t *testing.T) {
	legacy := WithReader(t.Context(), "adjustments-v1")
	current := WithReader(t.Context(), "adjustments-v2")
	d := testState()
	d.Layers = append(d.Layers, adjustedLayer(t, 1, brightnessJSON))
	if err := d.checkReader(legacy); err != nil {
		t.Fatal(err)
	}
	for typ, settings := range map[string]string{
		"brightness_contrast": `{"brightness":1,"contrast":2,"temperature":100,"tint":-100,"saturation":30}`,
		"hue_saturation":      strings.TrimSuffix(strings.Split(hueJSON, `"settings":`)[1], "}}") + `,"colorize":[270,50,0]}`,
		"exposure":            `{"exposure":100,"offset":-25,"gamma":100}`,
		"vibrance":            `{"temperature":-40,"tint":4,"vibrance":30,"saturation":0}`,
		"clarity_dehaze":      `{"clarity":20,"dehaze":-20,"sharpness":100,"masking":88}`,
		"grain":               `{"amount":33,"size":25,"roughness":100}`,
		"channel_mixer":       `{"red":[100,0,0,0],"green":[0,100,0,0],"blue":[0,0,100,0],"monochrome":false}`,
		"photo_filter":        `{"color":16777215,"density":20,"preserve_luminosity":true}`,
		"black_white":         `{"weights":[20,30,-200,50,60,300],"tint":false,"color":0}`,
		"color_lookup":        `{"cube":[` + strings.Repeat("16777215,", 4912) + `0],"strength":100}`,
		"selective_color":     `{"reds":[10,20,0,0],"yellows":[0,0,0,0],"greens":[0,0,0,0],"cyans":[0,0,0,0],"blues":[0,0,0,0],"magentas":[0,0,0,0],"whites":[0,0,0,0],"neutrals":[0,0,0,0],"blacks":[0,0,0,0],"absolute":true}`,
		"threshold":           `{"level":1}`, "posterize": `{"levels":255}`, "invert": "{}",
		"gradient_map": `{"stops":[[0,0],[50,255],[100,16777215]],"reverse":true,"dither":false}`,
	} {
		raw := `{"type":"` + typ + `","version":1,"settings":` + settings + `}`
		l := adjustedLayer(t, 1, raw)
		l.Visible = false
		d.Layers[1] = l
		if !errors.Is(d.checkReader(legacy), ErrReaderUpgrade) || d.checkReader(current) != nil {
			t.Fatal(typ)
		}
		snap, err := d.snapshot()
		if err != nil {
			t.Fatal(typ, err)
		}
		loaded, err := decodeState(snap.Payload)
		if err != nil || *loaded.Layers[1].Adjustment != *l.Adjustment {
			t.Fatal(typ, err)
		}
	}
}

func TestAdjustmentSharpness(t *testing.T) {
	for extra, valid := range map[string]bool{
		"": true, `,"sharpness":0`: true, `,"sharpness":50`: true,
		`,"sharpness":-1`: false, `,"sharpness":101`: false, `,"sharpness":0.5`: false,
		`,"sharpness":null`: false, `,"unrecognized":0`: false,
		`,"masking":100`: true, `,"masking":0`: true, `,"masking":-1`: false,
		`,"masking":null`: false, `,"masking":1.5`: false, `,"sharpness":40,"masking":101`: false,
	} {
		var a Adjustment
		err := json.Unmarshal([]byte(`{"type":"clarity_dehaze","version":1,"settings":{"clarity":-100,"dehaze":100`+extra+`}}`), &a)
		if valid != (err == nil) {
			t.Fatal(extra, err)
		}
	}
}

func TestGradientStopExtent(t *testing.T) {
	for _, stops := range []string{"[[15,0],[85,255]]", "[[-1,0],[80,255]]", "[[20,0],[101,255]]", "[[60,0],[40,255]]"} {
		var a Adjustment
		err := json.Unmarshal([]byte(`{"type":"gradient_map","version":1,"settings":{"stops":`+stops+`,"reverse":true,"dither":false}}`), &a)
		if (stops == "[[15,0],[85,255]]") != (err == nil) {
			t.Fatal(stops, err)
		}
	}
}

func TestMixerGray(t *testing.T) {
	for _, gray := range []string{"[40,40,20,0]", "[201,0,0,0]", "[30,70,0]", "null"} {
		raw := `{"type":"channel_mixer","version":1,"settings":{"red":[100,0,0,0],"green":[0,100,0,0],"blue":[0,0,100,0],"monochrome":true,"gray":` + gray + `}}`
		var a Adjustment
		err := json.Unmarshal([]byte(raw), &a)
		if (gray == "[40,40,20,0]") != (err == nil) {
			t.Fatal(gray, err)
		}
	}
}

func TestAdjustmentExtendedReject(t *testing.T) {
	for typ, settings := range map[string]string{
		"brightness_contrast": `{"brightness":0,"contrast":0,"temperature":101}`,
		"vibrance":            `{"temperature":0,"tint":0,"saturation":100}`,
		"color_lookup":        `{"cube":[0],"strength":1}`,
		"gradient_map":        `{"stops":[[0,0],[0,32],[100,255]],"reverse":false,"dither":false}`,
		"posterize":           `{"levels":1}`, "invert": "null", "threshold": `{"level":1.2}`,
		"clarity_dehaze": `{"clarity":0,"dehaze":-101}`,
		"channel_mixer":  `{"red":[101,0,0],"green":[0,100,0,0],"blue":[0,0,100,0],"monochrome":false}`,
	} {
		var a Adjustment
		if err := json.Unmarshal([]byte(`{"type":"`+typ+`","version":1,"settings":`+settings+`}`), &a); err == nil {
			t.Fatal(typ)
		}
	}
}
