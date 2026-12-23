package creativeimagedoc

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestSelectedLayerFeedback(t *testing.T) {
	for field, layer := range map[string]Layer{
		"kind":            {Kind: "pixel"},
		"mask":            {Kind: "adjustment", Mask: &LayerMask{}},
		"clipped":         {Kind: "adjustment", Clipped: true},
		"offset_y":        {Kind: "adjustment", Y: 1},
		"visible":         {Kind: "adjustment"},
		"locked_position": {Kind: "adjustment", Visible: true, PositionLocked: true},
	} {
		var hint creativeops.Public
		err := checkSelectedLayer(layer)
		if !errors.Is(err, creativeops.ErrValidation) || !errors.As(err, &hint) || !strings.Contains(hint.PublicMessage(), field) {
			t.Errorf("%s: %v", field, err)
		}
	}
}

func TestAgentFrozenAdjustment(t *testing.T) {
	ctx := t.Context()
	r := newReview(t)
	tile := r.upload(t, r.doc, "r8", 256, 127)
	root, err := CreateManifest(ctx, r.scope, ManifestInput{DocumentID: r.doc, Format: "r8", Edge: 256, Bounds: Bounds{Width: 1920, Height: 1080}, Put: []Slot{{Coordinate{}, tile}}})
	if err != nil {
		t.Fatal(err)
	}
	selection := AgentSelection{Usage: "limited", DocumentID: r.doc, Revision: 4, LayerID: reviewLayerID, Face: "image", ManifestID: root}
	const layer = `"name":"局部提亮","kind":"adjustment","adjustment":{"type":"brightness_contrast","version":1,"settings":{"brightness":12,"contrast":0}}`
	const begin = `{"op":"add_layers","layers":[{`
	read := map[string]bool{reviewLayerID: true}
	err = r.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
			return err
		}
		cur, err := lockRun(ctx, tx, r.doc, r.run)
		if err != nil {
			return err
		}
		before, err := reviewImage(ctx, cur)
		if err != nil {
			return err
		}
		for _, raw := range []string{
			begin + layer + `,"offset_x":-30}]}`,
			begin + layer + `,"mask":{"enabled":false,"density":0.1,"default_fill":"white","feather":0}}]}`,
			begin + layer + `},{` + layer + `}]}`,
			`{"op":"update_layers","layers":[{"id":"` + reviewLayerID + `","opacity":0.5}]}`,
		} {
			b, err := compileAgentOps(ctx, cur, agentTestInputs(t, raw), read)
			if err != nil {
				return err
			}
			if _, err = selection.restrictAdjustment(ctx, tx, cur, b, read); !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("accepted %s: %v", raw, err)
			}
		}
		b, err := compileAgentOps(ctx, cur, agentTestInputs(t, begin+layer+`}]}`), read)
		if err != nil {
			return err
		}
		moved := cur
		moved.UnitRevs = map[string]int64{reviewUnit: 5}
		if _, err = selection.restrictAdjustment(ctx, tx, moved, b, read); !errors.Is(err, ErrResolutionStale) {
			t.Fatal("accepted moved layer", err)
		}
		limited, err := selection.restrictAdjustment(ctx, tx, cur, b, read)
		if err != nil {
			return err
		}
		result, err := limited.commit(ctx, tx, RunStep{DocumentID: r.doc, RunID: r.run}, cur)
		if err != nil {
			return err
		}
		if result.Written != "5" {
			t.Fatal(result)
		}
		updated, err := creativedocument.ReadCurrentInTx(ctx, tx, r.doc, TypeKey)
		if err != nil {
			return err
		}
		after, err := reviewImage(ctx, updated)
		if err != nil {
			return err
		}
		if len(after.Layers) != 3 || !reflect.DeepEqual(before.Layers, after.Layers[:2]) {
			t.Fatal("originals changed")
		}
		m := after.Layers[2].Mask
		if m == nil || *m != (LayerMask{Enabled: true, Density: 1, Default: "black", Root: root}) {
			t.Fatal("changed feather coverage", m)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
