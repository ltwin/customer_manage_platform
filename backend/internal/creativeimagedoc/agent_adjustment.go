package creativeimagedoc

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A single new top-level adjustment is the one structural change whose
// contribution can be capped by the original selection alone. Placing it
// below an existing effect could spread that change beyond the mask.
func (s AgentSelection) restrictAdjustment(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, b agentBatch, read map[string]bool) (agentBatch, error) {
	denied := creativeops.Explain(creativeops.ErrValidation, "仅限共享选区。请单独新增一个调整层，系统会自动加上选区蒙版")
	if s.DocumentID != cur.Document.ID || s.Face != "image" || !read[s.LayerID] || len(b.Ops) != 1 || b.Destructive {
		return agentBatch{}, denied
	}
	var op struct {
		Op     string  `json:"op"`
		Layers []Layer `json:"layers"`
	}
	if creativeops.Decode(b.Ops[0], &op) != nil || op.Op != "add_layers" || len(op.Layers) != 1 {
		return agentBatch{}, denied
	}
	l := &op.Layers[0]
	if l.Kind != "adjustment" || l.Parent != nil || l.Clipped || l.Mask != nil || l.X != 0 || l.Y != 0 || l.Locked || l.PositionLocked || !l.Visible {
		return agentBatch{}, denied
	}
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return agentBatch{}, err
	}
	if slices.ContainsFunc(d.Layers, func(other Layer) bool { return other.Parent == nil && other.Order >= l.Order }) {
		return agentBatch{}, denied
	}
	key := "layer:" + s.LayerID
	// Frame and target versions also catch move-and-restore and a changed
	// transform grid. Never silently realign a frozen selection.
	for _, unit := range []string{"canvas", "layers", key, key + ":pixels"} {
		if cur.UnitRevs[unit] > s.Revision {
			return agentBatch{}, ErrResolutionStale
		}
	}
	m, err := readManifest(ctx, tx, s.ManifestID)
	if err != nil {
		return agentBatch{}, err
	}
	if m.Format != "r8" || m.Bounds != (Bounds{Width: d.Canvas.Width, Height: d.Canvas.Height}) || len(m.Tiles) == 0 {
		return agentBatch{}, denied
	}
	// No resampling, second feather or blend. Missing R8 slots mean zero.
	l.Mask = &LayerMask{Root: s.ManifestID, Default: "black", Enabled: true, Density: 1}
	raw, err := json.Marshal(op)
	if err != nil {
		return agentBatch{}, err
	}
	b.RangeKey = intentRange(&s)
	b.Ops = []json.RawMessage{raw}
	_, touched, _, err := runOps(ctx, cur, b.Ops)
	if err != nil {
		return agentBatch{}, err
	}
	b.Touched = append(b.Touched, touched...)
	b.Touched = append(b.Touched, key)
	if _, ok := cur.UnitRevs[key+":pixels"]; ok {
		b.Touched = append(b.Touched, key+":pixels")
	}
	slices.Sort(b.Touched)
	b.Touched = slices.Compact(b.Touched)
	return b, nil
}
