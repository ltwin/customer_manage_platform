package creativeimagedoc

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type paintPosition struct {
	Space     string        `json:"coordinate_space,omitempty"`
	Reference *Bounds       `json:"reference_rect,omitempty"`
	Anchors   []paintAnchor `json:"anchors,omitempty"`
	Reuse     string        `json:"reuse_layout_from,omitempty"`
}
type paintAnchor struct {
	Name string   `json:"name"`
	X    *float64 `json:"x"`
	Y    *float64 `json:"y"`
}

// Deliberately store resolved numbers, never links to another document,
// layer, job, or an editable registry. Repaints are independent of history.
type paintLayout struct {
	Space   string        `json:"coordinate_space"`
	Rect    Bounds        `json:"reference_rect"`
	Anchors []paintAnchor `json:"anchors"`
}

func frozenBrushes(version int) []paintBrush {
	return []paintBrush{{"hard", version, 100, 25}, {"soft", version, 0, 25}}
}

func (p paintProgram) supported() bool {
	if p.RNG != 1 {
		return false
	}
	switch p.Version {
	case 1, 2:
		return (p.Version == 2) == (p.Layout != nil) && p.BrushFeatures == nil && slices.Equal(p.Brushes, frozenBrushes(1))
	case 3:
		return len(p.BrushFeatures) > 0 && validBrushFeatures(p.BrushFeatures) && slices.Equal(p.Brushes, frozenBrushes(2))
	}
	return false
}

func (a paintPosition) position(p PageRequest, raw map[string]json.RawMessage) (*paintLayout, error) {
	if a.Reuse != "" {
		if p.sharedLayout == nil || raw["anchors"] != nil || raw["coordinate_space"] != nil || raw["reference_rect"] != nil {
			return nil, creativeops.Explain(creativeops.ErrValidation, "reuse_layout_from 需独立使用，不可覆盖参考区域或锚点")
		}
		return p.sharedLayout, nil
	}
	if raw["reuse_layout_from"] != nil || raw["coordinate_space"] != nil && a.Space == "" {
		return nil, creativeops.ErrValidation
	}
	if a.Space == "" {
		a.Space = "pixel"
	}
	if a.Space == "pixel" && a.Reference == nil && a.Anchors == nil {
		return nil, nil
	}
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return nil, err
	}
	return a.freeze(d.Canvas, raw["reference_rect"])
}

func (a paintPosition) freeze(c Canvas, raw json.RawMessage) (*paintLayout, error) {
	l := &paintLayout{Space: a.Space, Rect: Bounds{Width: c.Width, Height: c.Height}, Anchors: []paintAnchor{}}
	if a.Space != "normalized" && a.Space != "pixel" || len(a.Anchors) > 32 || a.Anchors != nil && len(a.Anchors) == 0 {
		return nil, creativeops.ErrValidation
	}
	if a.Reference != nil {
		var fields map[string]any
		if a.Space != "normalized" || creativeops.Decode(raw, &fields) != nil {
			return nil, creativeops.Explain(creativeops.ErrValidation, "reference_rect 仅适用于 normalized 坐标")
		}
		b, err := inspectRect(c, map[string]any{"coordinate_space": "pixel", "rect": fields})
		if err != nil {
			return nil, err
		}
		l.Rect = b
	}
	w, h := float64(c.Width), float64(c.Height)
	if l.Space == "normalized" {
		w, h = 1, 1
	}
	seen := map[string]bool{}
	for _, pt := range a.Anchors {
		if !paintKey(pt.Name) || seen[pt.Name] || pt.X == nil || pt.Y == nil || !between(*pt.X, 0, w) || !between(*pt.Y, 0, h) {
			return nil, creativeops.Explain(creativeops.ErrValidation, "锚点须使用唯一英文标识符，并提供所选坐标系内的 x 和 y")
		}
		seen[pt.Name] = true
		l.Anchors = append(l.Anchors, pt)
	}
	return l, nil
}

func (j *pageJob) loadLayout(ctx context.Context, tx store.TxAccountScope) error {
	var ref struct {
		ID string `json:"reuse_layout_from"`
	}
	if json.Unmarshal(j.Raw, &ref) != nil {
		return creativeops.ErrValidation
	}
	if ref.ID == "" {
		return nil
	}
	if !j.Scope.layers[ref.ID] {
		return creativeops.Explain(creativeops.ErrValidation, "先用 read_image_doc 读取参考图层的详情")
	}
	d, err := decodeState(j.Base.Content.Payload)
	if err != nil {
		return err
	}
	meta, err := projectPaintDetails(ctx, tx, j.Base, d, []string{ref.ID}, true)
	if err != nil {
		return err
	}
	source := meta[paintAddress{ref.ID, "image"}]
	if !source.Clean || source.Layout == nil {
		return creativeops.Explain(creativeops.ErrValidation, "参考图层没有可复用的定位信息或已经改变，请重新读取并测量")
	}
	j.sharedLayout = source.Layout
	return nil
}
