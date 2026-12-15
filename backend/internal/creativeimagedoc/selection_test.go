package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func maskCommand(t *testing.T, d *DocumentState, command string) error {
	t.Helper()
	var v struct{ Op string }
	if err := json.Unmarshal([]byte(command), &v); err != nil {
		t.Fatal(err)
	}
	if err := d.applyOne(v.Op, []byte(command)); err != nil {
		return err
	}
	return d.validate()
}

func selectionCurrent(t *testing.T, d DocumentState) creativedocument.Current {
	t.Helper()
	s, err := d.snapshot()
	if err != nil {
		t.Fatal(err)
	}
	var c creativedocument.Current
	c.Content.Payload = s.Payload
	return c
}

func TestSelectionSeparateFaces(t *testing.T) {
	d := testState()
	id := d.Layers[0].ID
	k := "layer:" + id
	d.Layers[0].Mask = &LayerMask{Default: "black", Density: 1, Enabled: true}
	old := d.units()
	root := "m2_" + strings.Repeat("f", 64)
	if err := maskCommand(t, &d, `{"op":"set_mask_pixels","id":"`+id+`","manifest_root_id":"`+root+`"}`); err != nil {
		t.Fatal(err)
	}
	if got, _ := unitDiff(old, d.units()); !slices.Equal(got, []string{k + ":mask"}) {
		t.Fatal(got)
	}
	old = d.units()
	if err := maskCommand(t, &d, `{"op":"update_layers","layers":[{"id":"`+id+`","mask_properties":{"density":0,"enabled":false,"feather":250}}]}`); err != nil {
		t.Fatal(err)
	}
	if got, _ := unitDiff(old, d.units()); !slices.Equal(got, []string{k}) {
		t.Fatal(got)
	}
	if got := *d.Layers[0].Mask; got != (LayerMask{Root: root, Default: "black", Feather: 250}) {
		t.Fatal(got)
	}
	if err := maskCommand(t, &d, `{"op":"set_mask_pixels","id":"`+id+`","manifest_root_id":""}`); err != nil || d.Layers[0].Mask.Root != "" {
		t.Fatal("clear mask", err)
	}
}

func TestSelectionRejectMalformedMasks(t *testing.T) {
	id := exampleLayer(0).ID
	for _, op := range []string{
		`{"op":"set_layer_mask","id":"` + id + `"}`,
		`{"op":"set_layer_mask","id":"` + id + `","mask":{"default_fill":"black"}}`,
		`{"op":"set_layer_mask","id":"` + id + `","mask":{"default_fill":"black","density":0,"feather":0,"enabled":null}}`,
		`{"op":"set_layer_mask","id":"` + id + `","mask":{"default_fill":"white","density":1,"feather":1,"enabled":false,"manifest_root_id":""}}`,
		`{"op":"set_mask_pixels","id":"` + id + `"}`,
		`{"op":"set_mask_pixels","id":"` + id + `","manifest_root_id":null}`,
		`{"op":"set_mask_pixels","id":"` + id + `","manifest_root_id":"invalid"}`,
		`{"op":"update_layers","layers":[{"id":"` + id + `","mask_properties":{}}]}`,
		`{"op":"update_layers","layers":[{"id":"` + id + `","mask_properties":{"density":null}}]}`,
		`{"op":"update_layers","layers":[{"id":"` + id + `","mask_properties":{"default_fill":"white"}}]}`,
		`{"op":"update_layers","layers":[{"id":"` + id + `","clipped":true}]}`,
		`{"op":"update_layers","layers":[{"id":"` + id + `","locked_pixels":null}]}`,
	} {
		d := testState()
		d.Layers[0].Mask = &LayerMask{Default: "black", Density: .5}
		if err := maskCommand(t, &d, op); !errors.Is(err, creativeops.ErrValidation) {
			t.Errorf("%s: %v", op, err)
		}
	}
}

func TestSelectionRestoreBlackWhiteDefaults(t *testing.T) {
	old, cur := testState(), testState()
	old.Layers[0].Mask = &LayerMask{Default: "black", Density: 1, Root: "m2_" + strings.Repeat("a", 64)}
	cur.Layers[0].Mask = &LayerMask{Default: "white", Density: 1}
	k := "layer:" + old.Layers[0].ID
	from, to := selectionCurrent(t, old), selectionCurrent(t, cur)
	for _, u := range []string{k, k + ":mask"} {
		if _, _, _, err := restoreUnits(from, to, []string{u}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("accepted single %s across default colors", u)
		}
	}
	d, _, _, err := restoreUnits(from, to, []string{k + ":mask", k})
	if err != nil || *d.Layers[0].Mask != *old.Layers[0].Mask {
		t.Fatal("paired restore", err)
	}
}

func TestSelectionClipAndLocks(t *testing.T) {
	d := testState()
	d.Layers = append(d.Layers, exampleLayer(1), exampleLayer(2))
	top := d.Layers[2].ID
	mid := d.Layers[1].ID
	p := creativecanvas.ImageExportParams{Width: 64, Height: 32}
	before := fingerprint(d, p)
	patch := func(id, field string) string {
		return `{"op":"update_layers","layers":[{"id":"` + id + `",` + field + `}]}`
	}
	if err := maskCommand(t, &d, patch(top, `"locked_transparency":true,"locked_pixels":true`)); err != nil {
		t.Fatal(err)
	}
	if before != fingerprint(d, p) {
		t.Fatal("locks changed rendered fingerprint")
	}
	if err := maskCommand(t, &d, `{"op":"set_layer_pixels","id":"`+top+`","pixel_bounds":{}}`); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("pixels locked", err)
	}
	if err := maskCommand(t, &d, `{"op":"set_layer_mask","id":"`+top+`","mask":{"default_fill":"black","density":1,"feather":0,"enabled":false}}`); err != nil {
		t.Fatal(err)
	}
	if before != fingerprint(d, p) {
		t.Fatal("disabled mask changed rendered fingerprint")
	}
	if err := maskCommand(t, &d, patch(top, `"mask_properties":{"enabled":true}`)); err != nil {
		t.Fatal(err)
	}
	if before == fingerprint(d, p) {
		t.Fatal("enabled mask ignored")
	}
	before = fingerprint(d, p)
	original := d.units()
	if err := maskCommand(t, &d, patch(top, `"clipped":true`)); err != nil {
		t.Fatal(err)
	}
	if before == fingerprint(d, p) {
		t.Fatal("clipping ignored")
	}
	if units, _ := unitDiff(original, d.units()); !slices.Equal(units, []string{"layer:" + top, "layers"}) {
		t.Fatal(units)
	}
	if err := maskCommand(t, &d, patch(mid, `"visible":false`)); err != nil {
		t.Fatal(err)
	}
	hidden := fingerprint(d, p)
	if err := maskCommand(t, &d, patch(top, `"opacity":0.2`)); err != nil {
		t.Fatal(err)
	}
	if fingerprint(d, p) != hidden {
		t.Fatal("clipped layer visible without its base")
	}
	// Sibling order comes from order, never the snapshot's array order.
	slices.Reverse(d.Layers)
	if fingerprint(d, p) != hidden {
		t.Fatal("render depends on array order")
	}
	if err := maskCommand(t, &d, patch(mid, `"clipped":true`)); err != nil {
		t.Fatal(err)
	}
	if fingerprint(d, p) == hidden {
		t.Fatal("hidden clipped sibling blocked shared base")
	}
	if err := maskCommand(t, &d, `{"op":"remove_layers","ids":["`+exampleLayer(0).ID+`"]}`); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("orphaned clipping chain", err)
	}
}

func TestSelectionBatchUsesOriginalVersionOnce(t *testing.T) {
	d := testState()
	d.Layers[0].Mask = &LayerMask{Default: "white", Density: 1, Enabled: true}
	id := d.Layers[0].ID
	k := "layer:" + id
	ctx := WithReader(t.Context(), "masks-v1")
	rgb := json.RawMessage(`{"op":"set_layer_pixels","id":"` + id + `","manifest_root_id":"m2_` + strings.Repeat("b", 64) + `","pixel_bounds":{"width":8,"height":8}}`)
	mask := json.RawMessage(`{"op":"set_mask_pixels","id":"` + id + `","manifest_root_id":"m2_` + strings.Repeat("a", 64) + `"}`)
	crop := json.RawMessage(`{"op":"resize_canvas","canvas":{"width":8,"height":8,"ppi":72,"color_space":"srgb8"},"shift_x":-6,"shift_y":-5}`)
	cur := selectionCurrent(t, d)
	for u, op := range map[string]json.RawMessage{k + ":pixels": rgb, k + ":mask": mask} {
		_, checks, c, err := runOps(ctx, cur, []json.RawMessage{op})
		if err != nil || !slices.Equal(checks, []string{"canvas", k, u}) || !slices.Equal(c.Changed, []string{u}) {
			t.Fatal(checks, c, err)
		}
	}
	changed, checks, c, err := runOps(ctx, cur, []json.RawMessage{crop, rgb, mask})
	want := []string{"canvas", k, k + ":mask", k + ":pixels"}
	slices.Sort(c.Changed)
	if err != nil || !slices.Equal(checks, want) || !slices.Equal(c.Changed, want) {
		t.Fatal(checks, c, err)
	}
	undo := []json.RawMessage{
		json.RawMessage(`{"op":"set_mask_pixels","id":"` + id + `","manifest_root_id":""}`),
		json.RawMessage(`{"op":"set_layer_pixels","id":"` + id + `","manifest_root_id":"","pixel_bounds":{}}`),
		json.RawMessage(`{"op":"resize_canvas","canvas":{"width":8192,"height":8192,"ppi":72,"color_space":"srgb8"},"shift_x":6,"shift_y":5}`),
	}
	restored, checks, _, err := runOps(ctx, selectionCurrent(t, changed), undo)
	if err != nil || !slices.Equal(checks, want) || !reflect.DeepEqual(restored, d) {
		t.Fatal(restored, checks, err)
	}
	if _, _, _, err := runOps(ctx, cur, []json.RawMessage{mask, undo[0]}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("duplicate write", err)
	}
	d.Layers[0].PixelsLocked = true
	unlock := json.RawMessage(`{"op":"update_layers","layers":[{"id":"` + id + `","locked_pixels":false}]}`)
	if _, _, _, err := runOps(ctx, selectionCurrent(t, d), []json.RawMessage{unlock, rgb}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("same-batch unlock", err)
	}
	if _, _, _, err := restoreUnits(selectionCurrent(t, changed), selectionCurrent(t, d), []string{k + ":pixels"}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("locked restore", err)
	}
}

func TestSelectionRestoreMaskMembership(t *testing.T) {
	d := testState()
	old := selectionCurrent(t, d)
	d.Layers[0].Mask = &LayerMask{Default: "white", Enabled: true, Density: 1}
	k := "layer:" + d.Layers[0].ID
	with := selectionCurrent(t, d)
	for _, tc := range []struct {
		from, to creativedocument.Current
		present  bool
	}{{with, old, true}, {old, with, false}} {
		if _, _, _, err := restoreUnits(tc.from, tc.to, []string{k}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal("single restore", err)
		}
		got, checks, _, err := restoreUnits(tc.from, tc.to, []string{k + ":mask", k})
		slices.Sort(checks)
		if err != nil || (got.Layers[0].Mask != nil) != tc.present || !slices.Equal(checks, []string{k, k + ":mask", "layers"}) {
			t.Fatal(got, checks, err)
		}
	}
}

func TestSelectionMaskRejectsForeignAndWrongFormatRoot(t *testing.T) {
	r := setupReplay(t)
	doc := r.doc(t)
	l := exampleLayer(1)
	r.add(t, doc, []Layer{l})
	foreign := r
	foreign.scope = r.other
	otherDoc := foreign.doc(t)
	k := "layer:" + l.ID
	for _, tc := range []struct {
		root string
		want error
	}{
		{foreign.root(t, otherDoc, "r8", 512, 91), creativedocument.ErrNotFound},
		{r.root(t, doc, "rgba8", 512, 91), creativeops.ErrValidation},
		{r.root(t, doc, "r8", 512, 91), nil},
	} {
		op := map[string]any{"op": "set_layer_mask", "id": l.ID, "mask": LayerMask{Default: "black", Enabled: true, Density: 1, Root: tc.root}}
		if err := r.command(t, doc, map[string]string{k: "2", "canvas": "1", "layers": "2"}, "", op); !errors.Is(err, tc.want) {
			t.Fatalf("%s: want %v, got %v", tc.root, tc.want, err)
		}
	}
}

func TestLayerPlacementWithMembershipChange(t *testing.T) {
	ctx := WithReader(t.Context(), "masks-v1")
	d := testState()
	group := exampleLayer(1)
	group.Kind, group.Blend, group.Order = "group", "pass_through", 0
	id := d.Layers[0].ID
	command := func(v map[string]any) []json.RawMessage {
		t.Helper()
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return []json.RawMessage{raw}
	}
	add := map[string]any{
		"op": "add_layers", "layers": []Layer{group},
		"placements": []placement{{ID: id, Parent: &group.ID}},
	}
	moved, checks, _, err := runOps(ctx, selectionCurrent(t, d), command(add))
	if err != nil || !slices.Equal(checks, []string{"layers"}) || !reflect.DeepEqual(moved.Layers[0].Parent, &group.ID) {
		t.Fatal("group selected layer", moved, checks, err)
	}
	remove := map[string]any{
		"op": "remove_layers", "ids": []string{group.ID},
		"placements": []placement{{ID: id}},
	}
	restored, _, _, err := runOps(ctx, selectionCurrent(t, moved), command(remove))
	if err != nil || !reflect.DeepEqual(restored, d) {
		t.Fatal("undo group", restored, err)
	}
	d.Layers[0].PositionLocked = true
	if _, _, _, err := runOps(ctx, selectionCurrent(t, d), command(add)); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("reparented a locked layer", err)
	}
	d.Layers[0].PositionLocked = false
	add["placements"] = []placement{{ID: id, Parent: &group.ID}, {ID: id, Order: 2}}
	if _, _, _, err := runOps(ctx, selectionCurrent(t, d), command(add)); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("accepted duplicate placements", err)
	}
}

func TestPlacementRequiresExplicitCoordinates(t *testing.T) {
	ctx := WithReader(t.Context(), "masks-v1")
	d := testState()
	group := exampleLayer(1)
	group.Kind, group.Blend, group.Order = "group", "pass_through", 7
	child := &d.Layers[0]
	child.Parent, child.Order = &group.ID, 3
	extra := exampleLayer(2)
	extra.Order = 9
	d.Layers = append(d.Layers, group, extra)
	base := selectionCurrent(t, d)
	next := exampleLayer(3)
	next.Order = 10
	for _, test := range []struct {
		name   string
		fields map[string]any
		valid  bool
	}{
		{"missing both", map[string]any{}, false},
		{"null order", map[string]any{"parent_id": nil, "order": nil}, false},
		{"missing parent", map[string]any{"order": 0}, false},
		{"missing order", map[string]any{"parent_id": nil}, false},
		{"root and zero", map[string]any{"parent_id": nil, "order": 0}, true},
	} {
		test.fields["id"] = child.ID
		positions := []map[string]any{test.fields}
		for _, op := range []map[string]any{
			{"op": "add_layers", "layers": []Layer{next}, "placements": positions},
			{"op": "remove_layers", "ids": []string{extra.ID}, "placements": positions},
			{"op": "duplicate_layers", "layers": []copyLayer{{Source: child.ID, placement: placement{ID: next.ID, Order: 10}}}, "placements": positions},
			{"op": "reparent_layers", "layers": positions},
		} {
			raw, err := json.Marshal(op)
			if err != nil {
				t.Fatal(err)
			}
			got, _, _, err := runOps(ctx, base, []json.RawMessage{raw})
			if test.valid {
				if err != nil || got.Layers[0].Parent != nil || got.Layers[0].Order != 0 {
					t.Errorf("%s %s: %v", op["op"], test.name, err)
				}
			} else if !errors.Is(err, creativeops.ErrValidation) {
				t.Errorf("accepted %s %s: %v", op["op"], test.name, err)
			}
		}
		test.fields["source_id"], test.fields["id"] = child.ID, next.ID
		raw, err := json.Marshal(map[string]any{"op": "duplicate_layers", "layers": positions})
		if err != nil {
			t.Fatal(err)
		}
		_, _, _, err = runOps(ctx, base, []json.RawMessage{raw})
		if (test.valid && err != nil) || (!test.valid && !errors.Is(err, creativeops.ErrValidation)) {
			t.Errorf("duplicate %s: %v", test.name, err)
		}
	}
}
