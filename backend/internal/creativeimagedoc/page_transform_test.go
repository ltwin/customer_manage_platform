package creativeimagedoc

import (
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func pageLayer(id string, order int) Layer {
	l := agentTestLayer(id, order)
	l.Root = "m2_" + strings.Repeat("7", 64)
	l.Bounds = Bounds{X: -32, Y: 3, Width: 512, Height: 256}
	l.X, l.Y = 42, -5
	return l
}

func pageFixture(t *testing.T, layers ...Layer) PageRequest {
	t.Helper()
	p := PageRequest{RunStep: RunStep{DocumentID: "cwdoc_a", RunID: "run", StepID: "step"}, Kind: "edit_image_doc", Base: agentTestDoc(t, layers...), Scope: agentScope{layers: map[string]bool{}}}
	for _, l := range layers {
		p.Scope.layers[l.ID] = true
	}
	p.Base.Revision = 3
	p.Base.UnitRevs = map[string]int64{"canvas": 1, "layers": 2}
	return p
}

func TestPageTransformAbsoluteSampling(t *testing.T) {
	old := pageLayer(testAgentA, 0)
	old.Mask = &LayerMask{Default: "white", Density: 1, Enabled: true, Root: "m2_" + strings.Repeat("8", 64)}
	p := pageFixture(t, old)
	p.Kind = "transform_image_layer"
	p.Raw = agentTestInputs(t, `{"document_id":"cwdoc_a","based_on_revision":"3","layer_id":"@a","rotation_deg":15}`)[0]
	plan, err := preparePageEdit(t.Context(), store.TxAccountScope{}, p)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"canvas", "layers", "layer:" + old.ID, "layer:" + old.ID + ":mask", "layer:" + old.ID + ":pixels"} {
		if !slices.Contains(plan.Touched, key) {
			t.Fatal(key, plan)
		}
	}
	var tr pageTransform
	if err = json.Unmarshal(plan.Input, &tr); err != nil {
		t.Fatal(err)
	}
	next, mask, err := tr.apply(old)
	if err != nil || !mask || next.Source == nil || next.Source.Root != old.Root ||
		*next.Source.Sampling != (Sampling{OriginX: 42, OriginY: -5, Left: 10, Top: -2}) ||
		next.Bounds != (Bounds{X: -57, Y: -59, Width: 562, Height: 380}) {
		t.Fatal(next, err)
	}
	candidate := map[string]any{"x": next.X, "y": next.Y, "manifest_root_id": next.Root, "pixel_bounds": next.Bounds, "transform_source": next.Source}
	raw, _ := json.Marshal(candidate)
	if _, err = tr.compile(old, raw); err == nil {
		t.Fatal("missing linked mask")
	}
	candidate["mask"] = map[string]string{"manifest_root_id": "m2_" + strings.Repeat("9", 64)}
	raw, _ = json.Marshal(candidate)
	ops, err := tr.compile(old, raw)
	if err != nil || len(ops) != 2 {
		t.Fatal(err)
	}
	if _, _, _, err = runOps(t.Context(), p.Base, ops); err != nil {
		t.Fatal(err)
	}
	candidate["x"] = 20
	raw, _ = json.Marshal(candidate)
	if _, err = tr.compile(old, raw); err == nil {
		t.Fatal("forged candidate offset")
	}
	move := pageTransform{ScaleX: 1, ScaleY: 1, DX: -3.5, DY: 26}
	moved, mask, err := move.apply(next)
	if err != nil || mask || moved.X != 39 || moved.Y != 21 || !reflect.DeepEqual(moved.Source, next.Source) {
		t.Fatal(moved, err)
	}
	small, _, err := (pageTransform{ScaleX: 0.5, ScaleY: 0.5}).apply(moved)
	if err != nil {
		t.Fatal(err)
	}
	back, _, err := (pageTransform{ScaleX: 2, ScaleY: 2}).apply(small)
	if err != nil || back.Source.Root != old.Root || back.Source.Bounds != old.Bounds || back.Bounds != moved.Bounds {
		t.Fatal(back, err)
	}
	pivot, _, err := (pageTransform{ScaleX: 1, ScaleY: 1, Rotation: 180, Pivot: []float64{0, 0}}).apply(old)
	if err != nil || pivot.X+pivot.Bounds.X != -522 || pivot.Y+pivot.Bounds.Y != -254 {
		t.Fatal(pivot, err)
	}
}

func TestPageTransformRefusals(t *testing.T) {
	l := pageLayer(testAgentA, 0)
	p := pageFixture(t, l)
	p.Kind = "transform_image_layer"
	for _, fields := range []string{`"dx":0`, `"rotation_deg":360`, `"scale_x":0`, `"scale_x":25`, `"scale_y":-1`, `"pivot":[0],"dy":1`, `"dy":null`, `"dx":1,"manifest_root_id":"x"`, `"dx":1,"run_in_background":true`} {
		p.Raw = agentTestInputs(t, `{"document_id":"cwdoc_a","based_on_revision":"3","layer_id":"@a",`+fields+`}`)[0]
		if _, err := preparePageEdit(t.Context(), store.TxAccountScope{}, p); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatal(fields, err)
		}
	}
	p.Raw = agentTestInputs(t, `{"document_id":"cwdoc_a","based_on_revision":"3","layer_id":"@a","dx":1}`)[0]
	for _, fault := range []string{"unread", "locked", "region"} {
		q := p
		switch fault {
		case "unread":
			q.Scope.layers = nil
		case "locked":
			l.PositionLocked = true
			q.Base = agentTestDoc(t, l)
			q.Base.Revision = 3
		case "region":
			q.Selection = &AgentSelection{Usage: "limited"}
		}
		if _, err := preparePageEdit(t.Context(), store.TxAccountScope{}, q); err == nil {
			t.Fatal(fault)
		}
	}
}
