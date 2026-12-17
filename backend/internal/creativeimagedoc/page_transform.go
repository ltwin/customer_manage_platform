package creativeimagedoc

import (
	"context"
	"encoding/json"
	"maps"
	"math"
	"reflect"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type pageTransform struct {
	LayerID  string    `json:"layer_id"`
	ScaleX   float64   `json:"scale_x"`
	ScaleY   float64   `json:"scale_y"`
	Rotation float64   `json:"rotation_deg"`
	DX       float64   `json:"dx"`
	DY       float64   `json:"dy"`
	Pivot    []float64 `json:"pivot,omitempty"`
}

func preparePageTransform(p PageRequest, compiler *agentCompiler, raw json.RawMessage) (PagePlan, error) {
	var in struct {
		Document string               `json:"document_id"`
		Revision creativeops.Revision `json:"based_on_revision"`
		pageTransform
	}
	var fields map[string]any
	if creativeops.Decode(raw, &fields) != nil || !validAgentFields(fields, "transform") {
		return PagePlan{}, creativeops.ErrValidation
	}
	in.ScaleX, in.ScaleY = 1, 1
	if decodeFields(raw, &in) != nil || in.Document != p.DocumentID || int64(in.Revision) != p.Base.Revision {
		return PagePlan{}, creativeops.ErrValidation
	}
	if p.Selection != nil && p.Selection.Usage == "limited" {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "当前授权仅限选区，不能变换整个图层")
	}
	if in.Pivot != nil && len(in.Pivot) != 2 {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "pivot 请用两个画布像素坐标 [x,y]，以图层中心变换时省略")
	}
	if in.ScaleX <= 0 || in.ScaleY <= 0 {
		return PagePlan{}, creativeops.Explain(creativeops.ErrValidation, "scale_x 和 scale_y 应为正倍率，例如放大一倍用 2，保持不变用 1")
	}
	l, err := compiler.target(in.LayerID, true, false)
	if err != nil || l.Kind != "pixel" || l.PixelsLocked || l.Root == "" {
		return PagePlan{}, creativeops.ErrValidation
	}
	if _, _, err = in.apply(l); err != nil {
		return PagePlan{}, err
	}
	compiler.touchFaces(l)
	input, err := json.Marshal(in.pageTransform)
	return PagePlan{Input: input, Targets: []string{l.ID}, Touched: slices.Sorted(maps.Keys(compiler.touched))}, err
}

func (t pageTransform) translation(cx, cy, angle float64) (float64, float64, error) {
	if t.Pivot == nil {
		return t.DX, t.DY, nil
	}
	if len(t.Pivot) != 2 || math.Abs(t.Pivot[0]) > 300000 || math.Abs(t.Pivot[1]) > 300000 {
		return 0, 0, creativeops.ErrValidation
	}
	x, y := cx-t.Pivot[0], cy-t.Pivot[1]
	sin, cos := math.Sincos(angle)
	return t.DX - x + x*t.ScaleX*cos - y*t.ScaleY*sin, t.DY - y + x*t.ScaleX*sin + y*t.ScaleY*cos, nil
}

// Keep these calculations in step with placement.ts. The displayed centre
// moves with the layer, but a resize always starts at the original grid.
func (t pageTransform) apply(l Layer) (Layer, bool, error) {
	if t.ScaleX <= 0 || t.ScaleY <= 0 || math.Abs(t.DX) > 200000 || math.Abs(t.DY) > 200000 || math.Abs(t.Rotation) > 360000 {
		return l, false, creativeops.ErrValidation
	}
	src := TransformSource{Root: l.Root, Bounds: l.Bounds, ScaleX: 1, ScaleY: 1}
	if l.Source != nil {
		src = *l.Source
	}
	angle := t.Rotation * math.Pi / 180
	cx, cy := float64(l.X+l.Bounds.X)+float64(l.Bounds.Width)/2, float64(l.Y+l.Bounds.Y)+float64(l.Bounds.Height)/2
	dx, dy, err := t.translation(cx, cy, angle)
	if err != nil {
		return l, false, err
	}
	original := l
	before := src
	src.ScaleX *= t.ScaleX
	src.ScaleY *= t.ScaleY
	src.Rotation = math.Mod(src.Rotation+angle, 2*math.Pi)
	if !src.valid() || !between(dx, -300000, 300000) || !between(dy, -300000, 300000) {
		return l, false, creativeops.ErrValidation
	}
	same := src.ScaleX == before.ScaleX && src.ScaleY == before.ScaleY && src.Rotation == before.Rotation
	// JS Math.round resolves ties towards positive infinity, even for negative offsets.
	x, y := int(math.Floor(dx+0.5)), int(math.Floor(dy+0.5))
	if same {
		l.X += x
		l.Y += y
	} else {
		l = samplePageLayer(l, src, int(math.Floor(cx))+x, int(math.Floor(cy))+y)
	}
	if reflect.DeepEqual(l, original) || !l.valid() {
		return l, false, creativeops.ErrValidation
	}
	return l, !same && l.Mask != nil && l.Mask.Root != "", nil
}

func samplePageLayer(l Layer, src TransformSource, x, y int) Layer {
	w := max(1, int(math.Round(float64(src.Bounds.Width)*src.ScaleX)))
	h := max(1, int(math.Round(float64(src.Bounds.Height)*src.ScaleY)))
	left, top := x-w/2, y-h/2
	l.Root = src.Root
	if w == src.Bounds.Width && h == src.Bounds.Height && src.Rotation == 0 {
		l.Source = nil
		l.Bounds = src.Bounds
		l.X, l.Y = left-src.Bounds.X, top-src.Bounds.Y
		return l
	}
	src.Sampling = &Sampling{OriginX: l.X, OriginY: l.Y, Left: left, Top: top}
	l.Source = &src
	sin, cos := math.Sincos(src.Rotation)
	span := func(start, size, other int) (int, int) {
		center := float64(start) + float64(size)/2
		half := (math.Abs(cos)*float64(size) + math.Abs(sin)*float64(other)) / 2
		low := int(math.Floor(center - half + 1e-9))
		return low, int(math.Ceil(center+half-1e-9)) - low
	}
	x0, width := span(left, w, h)
	y0, height := span(top, h, w)
	l.Bounds = Bounds{X: x0 - l.X, Y: y0 - l.Y, Width: width, Height: height}
	return l
}

type pageTransformResult struct {
	X      *int             `json:"x"`
	Y      *int             `json:"y"`
	Root   string           `json:"manifest_root_id"`
	Bounds Bounds           `json:"pixel_bounds"`
	Source *TransformSource `json:"transform_source"`
	Mask   *struct {
		Root *string `json:"manifest_root_id"`
	} `json:"mask"`
}

func equalPageSource(want, got *TransformSource) bool {
	if want == nil || got == nil {
		return want == got
	}
	copy := *got
	if math.Abs(copy.Rotation-want.Rotation) > 1e-12 {
		return false
	}
	copy.Rotation = want.Rotation
	return reflect.DeepEqual(*want, copy)
}

func (in pageTransform) compile(l Layer, raw json.RawMessage) ([]json.RawMessage, error) {
	next, mask, err := in.apply(l)
	if err != nil {
		return nil, err
	}
	var r pageTransformResult
	if decodeFields(raw, &r) != nil || r.X == nil || r.Y == nil || *r.X != next.X || *r.Y != next.Y || r.Root != next.Root ||
		r.Bounds != next.Bounds || !equalPageSource(next.Source, r.Source) || (r.Mask != nil) != mask {
		return nil, creativeops.ErrValidation
	}
	var cmds []agentCommand
	if next.X != l.X || next.Y != l.Y {
		cmds = append(cmds, agentCommand{"op": "update_layers", "layers": []LayerPatch{{ID: l.ID, X: &next.X, Y: &next.Y}}})
	}
	if !reflect.DeepEqual(next.Source, l.Source) || next.Bounds != l.Bounds || next.Root != l.Root {
		cmd := agentCommand{"op": "set_layer_pixels", "id": l.ID, "manifest_root_id": next.Root, "pixel_bounds": next.Bounds}
		if next.Source != nil {
			cmd["transform_source"] = next.Source
		}
		cmds = append(cmds, cmd)
	}
	if mask {
		if r.Mask.Root == nil {
			return nil, creativeops.ErrValidation
		}
		if *r.Mask.Root != l.Mask.Root {
			cmds = append(cmds, agentCommand{"op": "set_mask_pixels", "id": l.ID, "manifest_root_id": *r.Mask.Root})
		}
	}
	var ops []json.RawMessage
	for _, cmd := range cmds {
		b, err := json.Marshal(cmd)
		if err != nil {
			return nil, err
		}
		ops = append(ops, b)
	}
	return ops, nil
}

func adoptPageTransform(ctx context.Context, tx store.TxAccountScope, p PageRequest, plan PagePlan, result json.RawMessage) (any, error) {
	var in pageTransform
	if creativeops.Decode(plan.Input, &in) != nil {
		return nil, creativeops.ErrValidation
	}
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return nil, err
	}
	l, err := d.find(in.LayerID)
	if err != nil {
		return nil, err
	}
	ops, err := in.compile(*l, result)
	if err != nil {
		return nil, err
	}
	batch := agentBatch{Ops: ops, LayerIDs: plan.Targets, Touched: plan.Touched}
	out, err := batch.commit(ctx, tx, p.RunStep, p.Base)
	if err != nil || p.Kind == "edit_image_doc" {
		return out, err
	}
	return map[string]string{"layer_id": in.LayerID, "written_revision": out.Written}, nil
}
