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
	if s.DocumentID != cur.Document.ID || s.Face != "image" {
		return agentBatch{}, creativeops.Explain(creativeops.ErrValidation, "这个选区不对应当前文档的图像面，不能用于新增局部调整层。未写入")
	}
	if !read[s.LayerID] {
		return agentBatch{}, creativeops.Explain(creativeops.ErrValidation, "缺少选区所在图层的详情。用 read_image_doc 的 layer_ids 读取该层并核对 detail_ids。未写入")
	}
	if len(b.Ops) != 1 || b.Destructive {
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
	if err := checkSelectedLayer(*l); err != nil {
		return agentBatch{}, err
	}
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return agentBatch{}, err
	}
	if slices.ContainsFunc(d.Layers, func(other Layer) bool { return other.Parent == nil && other.Order >= l.Order }) {
		return agentBatch{}, creativeops.Explain(creativeops.ErrValidation, "限选区调整层须在最上方，请省略 order。未写入")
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
		return agentBatch{}, creativeops.Explain(creativeops.ErrValidation, "原选区没有可用的画幅覆盖数据。已保留原图，请勿改用全图或外接矩形")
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

// Check the effective layer after the compiler has folded property patches.
// A patch may have come from a different operation, so do not invent an index.
func checkSelectedLayer(l Layer) error {
	var hint string
	switch {
	case l.Kind != "adjustment":
		hint = "只支持新增 kind=adjustment 的调整层"
	case l.Mask != nil:
		hint = "请省略 mask，系统会直接复用原选区蒙版和羽化"
	case l.Parent != nil || l.Clipped:
		hint = "请新增独立顶层调整层，省略 parent_id 和 clipped"
	case l.X != 0 || l.Y != 0:
		hint = "请省略 offset_x 和 offset_y，原选区已对齐画幅"
	case l.Locked || l.PositionLocked || !l.Visible:
		hint = "请保持调整层可见且未锁定，省略 visible、locked_all 和 locked_position"
	default:
		return nil
	}
	return creativeops.Explain(creativeops.ErrValidation, "限选区调整未写入。%s", hint)
}
