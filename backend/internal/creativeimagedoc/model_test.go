package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func exampleLayer(n int) Layer {
	return Layer{ID: fmt.Sprintf("lyr_%021d", n), Kind: "pixel", Name: "Layer", Order: n, Color: "none", Blend: "normal", Opacity: 1, Fill: 1, Visible: true}
}
func testState() DocumentState {
	return DocumentState{Version: 1, Canvas: Canvas{Width: 8192, Height: 8192, PPI: 72, ColorSpace: "srgb8"}, Layers: []Layer{exampleLayer(0)}}
}
func TestLayerModelLimits(t *testing.T) {
	if len(blends) != 27 || len(colors) != 7 {
		t.Fatal("enumerations")
	}
	for _, blend := range blends {
		d := testState()
		d.Layers[0].Blend = blend
		if err := d.validate(); err != nil {
			t.Fatalf("%s: %v", blend, err)
		}
	}
	for name, modify := range map[string]func(*DocumentState){
		"cycle":               func(d *DocumentState) { l := &d.Layers[0]; l.Kind = "group"; l.Parent = &l.ID },
		"dangling parent":     func(d *DocumentState) { id := exampleLayer(1).ID; d.Layers[0].Parent = &id },
		"sibling order":       func(d *DocumentState) { l := exampleLayer(1); l.Order = 0; d.Layers = append(d.Layers, l) },
		"pixel pass through":  func(d *DocumentState) { d.Layers[0].Blend = "pass_through" },
		"oversize canvas":     func(d *DocumentState) { d.Canvas.Width = 20000 },
		"bounds without root": func(d *DocumentState) { d.Layers[0].Bounds.Width = 1 },
		"fill":                func(d *DocumentState) { d.Layers[0].Fill = 1.1 },
		"mask feather":        func(d *DocumentState) { d.Layers[0].Mask = &LayerMask{Default: "white", Feather: 251} },
		"offset":              func(d *DocumentState) { d.Layers[0].X = -100001 },
		"color":               func(d *DocumentState) { d.Layers[0].Color = "#000" },
	} {
		t.Run(name, func(t *testing.T) {
			d := testState()
			modify(&d)
			if !errors.Is(d.validate(), creativeops.ErrValidation) {
				t.Fatal("invalid state accepted")
			}
		})
	}
	d := testState()
	d.Layers = make([]Layer, 513)
	if !errors.Is(d.validate(), creativedocument.ErrSizeLimit) {
		t.Fatal("layer limit bypassed")
	}
}

func TestLayerOperationsAndRetainedCrop(t *testing.T) {
	d := testState()
	id := d.Layers[0].ID
	d.Layers[0].X = -3
	type obj = map[string]any
	apply := func(op obj) {
		t.Helper()
		raw, err := json.Marshal(op)
		if err != nil {
			t.Fatal(err)
		}
		if err := d.applyOne(op["op"].(string), raw); err != nil {
			t.Fatal(op["op"], err)
		}
		if err := d.validate(); err != nil {
			t.Fatal(op["op"], err)
		}
	}
	group := exampleLayer(1)
	group.Kind = "group"
	group.Blend = "pass_through"
	apply(obj{"op": "add_layers", "layers": []Layer{group}})
	apply(obj{"op": "update_layers", "layers": []obj{{"id": id, "name": "filtered", "color_tag": "gray", "fill_opacity": 0.5}}})
	apply(obj{"op": "reparent_layers", "layers": []obj{{"id": id, "parent_id": group.ID, "order": 0}}})
	duplicate := exampleLayer(2).ID
	apply(obj{"op": "duplicate_layers", "layers": []obj{{"id": duplicate, "source_id": id, "parent_id": group.ID, "order": 1}}})
	root := "m2_" + strings.Repeat("1", 64)
	apply(obj{"op": "set_layer_pixels", "id": id, "manifest_root_id": root, "pixel_bounds": Bounds{Width: 8192, Height: 8192}})
	apply(obj{"op": "set_layer_mask", "id": id, "mask": LayerMask{Default: "black", Enabled: true, Density: 0.5, Feather: 2}})
	apply(obj{"op": "resize_canvas", "canvas": Canvas{512, 512, 72, "srgb8"}})
	l, _ := d.find(id)
	if l.Root != root || l.X != -3 || l.Bounds.Width != 8192 {
		t.Fatal("non-destructive crop discarded pixels")
	}
	apply(obj{"op": "resize_canvas", "canvas": Canvas{8192, 8192, 72, "srgb8"}})
	cropped := "m2_" + strings.Repeat("2", 64)
	apply(obj{"op": "set_layer_pixels", "id": id, "manifest_root_id": cropped, "pixel_bounds": Bounds{Width: 512, Height: 512}})
	apply(obj{"op": "resize_canvas", "canvas": Canvas{512, 512, 72, "srgb8"}})
	merged := exampleLayer(3)
	apply(obj{"op": "merge_layers", "ids": []string{id, duplicate}, "layer": merged})
	apply(obj{"op": "remove_layers", "ids": []string{group.ID}})
	if len(d.Layers) != 1 || d.Layers[0].ID != merged.ID {
		t.Fatal(d.Layers)
	}
}

func TestResizeCanvasShiftsPixelUnitsOnly(t *testing.T) {
	d := testState()
	group := exampleLayer(1)
	group.Kind = "group"
	d.Layers[0].Parent = &group.ID
	d.Layers[0].PositionLocked = true
	locked := exampleLayer(2)
	locked.Locked = true
	d.Layers = append(d.Layers, group, locked)
	before := d.units()
	resize := json.RawMessage(`{"op":"resize_canvas","canvas":{"width":512,"height":512,"ppi":72,"color_space":"srgb8"},"shift_x":-12,"shift_y":7}`)
	if err := d.applyOne("resize_canvas", resize); err != nil {
		t.Fatal(err)
	}
	units, _ := unitDiff(before, d.units())
	want := []string{"canvas", "layer:" + d.Layers[0].ID, "layer:" + locked.ID}
	if !slices.Equal(units, want) || !d.Layers[0].PositionLocked || !d.Layers[2].Locked {
		t.Fatalf("shifted units %v, layers %+v", units, d.Layers)
	}
	for _, i := range []int{0, 2} {
		if d.Layers[i].X != -12 || d.Layers[i].Y != 7 {
			t.Fatalf("shifted layer %+v", d.Layers[i])
		}
	}
	d.Layers[0].X = -100000
	if err := d.applyOne("resize_canvas", resize); err != nil {
		t.Fatal(err)
	}
	if !errors.Is(d.validate(), creativeops.ErrValidation) {
		t.Fatal("out-of-bounds layer offset accepted")
	}
}

func TestTransformSourceIsPartOfPixelUnit(t *testing.T) {
	d := testState()
	l := &d.Layers[0]
	l.Root, l.Bounds = "m2_"+strings.Repeat("1", 64), Bounds{Width: 128, Height: 64}
	source := TransformSource{Root: "m2_" + strings.Repeat("2", 64), Bounds: Bounds{X: -2, Width: 512, Height: 256}, ScaleX: .25, ScaleY: .25}
	before := d.units()
	p := creativecanvas.ImageExportParams{Width: 128, Height: 64}
	rendered := fingerprint(d, p)
	raw, err := json.Marshal(map[string]any{"op": "set_layer_pixels", "id": l.ID, "manifest_root_id": l.Root, "pixel_bounds": l.Bounds, "transform_source": source})
	if err != nil {
		t.Fatal(err)
	}
	if err := d.setLayerPixels(raw); err != nil {
		t.Fatal(err)
	}
	if d.validate() != nil || l.Source == nil || *l.Source != source || rendered != fingerprint(d, p) {
		t.Fatal("source lost or changed rendered output")
	}
	unit := "layer:" + l.ID
	if got, _ := unitDiff(before, d.units()); !slices.Equal(got, []string{unit + ":pixels"}) {
		t.Fatal(got)
	}
	saved := d
	saved.Layers = slices.Clone(d.Layers)
	if err := d.setLayerPixels(json.RawMessage(fmt.Sprintf(`{"op":"set_layer_pixels","id":%q,"pixel_bounds":{}}`, l.ID))); err != nil || l.Source != nil {
		t.Fatal("destructive edit kept stale source", err)
	}
	if err := restoreOne(saved, &d, unit); err != nil || l.Source != nil {
		t.Fatal("attribute restore changed pixels", err)
	}
	if err := restoreOne(saved, &d, unit+":pixels"); err != nil || l.Source == nil || *l.Source != source || l.Root != saved.Layers[0].Root {
		t.Fatal("pixel restore lost source", err)
	}
	for _, bad := range []TransformSource{
		{Root: "local-x", Bounds: source.Bounds, ScaleX: 1, ScaleY: 1},
		{Root: source.Root, ScaleX: 1, ScaleY: 1},
		{Root: source.Root, Bounds: source.Bounds},
		{Root: source.Root, Bounds: source.Bounds, ScaleX: 1, ScaleY: 1, Rotation: 7},
	} {
		l.Source = &bad
		if d.validate() == nil {
			t.Fatalf("accepted malformed source %+v", bad)
		}
	}
}

func TestSampledLayerFingerprintAndValidation(t *testing.T) {
	d := testState()
	l := &d.Layers[0]
	root := "m2_" + strings.Repeat("a", 64)
	src := &TransformSource{Root: root, Bounds: Bounds{Width: 5, Height: 3}, ScaleX: 1, ScaleY: 1, Rotation: 0.4, Sampling: &Sampling{Left: -4, Top: -2}}
	l.Root, l.Source, l.Bounds = root, src, Bounds{X: -1, Y: -1, Width: 7, Height: 5}
	if err := d.validate(); err != nil {
		t.Fatal(err)
	}
	params := creativecanvas.ImageExportParams{Width: 32, Height: 32}
	original := fingerprint(d, params)
	src.Rotation = -src.Rotation
	if d.validate() != nil || fingerprint(d, params) == original {
		t.Fatal("opposite angle with identical bounds must invalidate export")
	}
	src.Rotation = -src.Rotation
	if fingerprint(d, params) != original {
		t.Fatal("restored transform should restore freshness")
	}
	l.Bounds.Width++
	if d.validate() == nil {
		t.Fatal("accepted mismatched display dimensions")
	}
	l.Bounds.Width--
	l.Root = "m2_" + strings.Repeat("b", 64)
	if d.validate() == nil {
		t.Fatal("accepted unrelated primary root")
	}
	var g Sampling
	if json.Unmarshal([]byte(`{"left":0,"top":0}`), &g) == nil {
		t.Fatal("accepted incomplete sampling grid")
	}
}
