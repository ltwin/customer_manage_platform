package creativeimagedoc

import (
	"context"
	"encoding/json"
	"math"
	"reflect"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type pageEditResult struct {
	Ops          []json.RawMessage    `json:"operations"`
	Sample       string               `json:"sample,omitempty"`
	SampleColors []*string            `json:"sample_colors,omitempty"`
	Selection    *coverageMeasurement `json:"selection,omitempty"`
}

func (r pageEditResult) valid(canvas Canvas) bool {
	if r.Ops == nil || len(r.Ops) > 1024 || r.Sample != "" && !mattePattern.MatchString(r.Sample) {
		return false
	}
	if r.SampleColors != nil {
		n := len(r.SampleColors)
		if n == 0 || n > 64 {
			return false
		}
		// A last transparent point has no legacy #RRGGBB value. Never
		// substitute an earlier point or manufacture a black sample.
		last := r.SampleColors[n-1]
		if last == nil && r.Sample != "" || last != nil && (n == 1 || *last != r.Sample) {
			return false
		}
		for _, v := range r.SampleColors {
			if v != nil && !mattePattern.MatchString(*v) {
				return false
			}
		}
	}
	return r.Selection == nil || r.Selection.valid(Bounds{Width: canvas.Width, Height: canvas.Height}, false)
}

func adoptPageEdit(ctx context.Context, tx store.TxAccountScope, p PageRequest, plan PagePlan, result json.RawMessage) (any, error) {
	var input pageEditInput
	if json.Unmarshal(plan.Input, &input) != nil {
		return nil, creativeops.ErrValidation
	}
	if input.Repaint != nil {
		return input.Repaint.adopt(ctx, tx, p, plan, result)
	}
	if p.Kind == "transform_image_layer" || input.Operations == nil {
		return adoptPageTransform(ctx, tx, p, plan, result)
	}
	if !plan.SamplesOnly {
		latest, err := pageHistory(ctx, tx, p)
		if err != nil {
			return nil, err
		}
		if input.Context != latest.Context {
			return nil, ErrResolutionStale
		}
	}
	var r pageEditResult
	if decodeFields(result, &r) != nil {
		return nil, creativeops.ErrValidation
	}
	b, err := r.compile(ctx, tx, p, plan, input)
	if err != nil {
		return nil, err
	}
	var note string
	if input.SampleCount > 1 && r.SampleColors == nil {
		note = "旧页面仅返回最后一个取色点。需要其他颜色时可分别取样。"
	} else if slices.Contains(r.SampleColors, nil) {
		note = "sample_colors 按取色顺序排列。null 表示该点的取样范围内没有可见像素，可移动取色点或扩大取样范围。"
	}
	if len(b.Ops) > 0 {
		reads, err := input.reads()
		if err != nil {
			return nil, err
		}
		saved, err := b.commit(context.WithValue(ctx, pageReadsKey{}, reads), tx, p.RunStep, p.Base)
		if err != nil || r.Sample == "" {
			return saved, err
		}
		// Only the receipt has the sampled values. A color never enters the
		// document command, its source dependencies or the undo history.
		return struct {
			AgentEditResult
			Sample       string    `json:"sample"`
			SampleColors []*string `json:"sample_colors,omitempty"`
			SampleNote   string    `json:"sample_note,omitempty"`
		}{saved, r.Sample, r.SampleColors, note}, nil
	}
	// A cancelled group may have supplied a matching old root as a slot.
	// No raster identifiers belong in a context-only receipt.
	r.Ops = []json.RawMessage{}
	var contextID string
	if !plan.SamplesOnly {
		contextID = "ctx_" + digest(p.RunID, p.DocumentID, p.JobID)[:24]
	}
	return struct {
		Context    string `json:"context_id,omitempty"`
		SampleNote string `json:"sample_note,omitempty"`
		pageEditResult
	}{Context: contextID, pageEditResult: r, SampleNote: note}, nil
}

func (r pageEditResult) compile(ctx context.Context, tx store.TxAccountScope, p PageRequest, plan PagePlan, input pageEditInput) (agentBatch, error) {
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return agentBatch{}, err
	}
	if !r.valid(d.Canvas) {
		return agentBatch{}, creativeops.ErrValidation
	}
	ops, place, err := r.matchPlan(d, plan, input)
	if err != nil {
		return agentBatch{}, err
	}
	if place != nil {
		if err = place.source(ctx, tx, p, false); err != nil {
			return agentBatch{}, err
		}
	}
	batch := agentBatch{RangeKey: intentRange(p.Selection), Ops: ops, Touched: plan.Touched}
	if len(batch.Ops) == 0 {
		return batch, nil
	}
	batch.Ops, err = foldPageAdd(d, input, batch.Ops)
	if err != nil || len(batch.Ops) == 0 {
		return agentBatch{}, err
	}
	next, touched, _, err := runOps(ctx, p.Base, batch.Ops)
	if err != nil {
		return agentBatch{}, err
	}
	for _, key := range touched {
		if !slices.Contains(plan.Touched, key) {
			return agentBatch{}, creativeops.ErrValidation
		}
	}
	batch.LayerIDs = changedPageLayers(d, next)
	return batch, nil
}

// Rebuild the only valid intervals from the resolved, frozen operations.
// Every operation is retained except the non-leading members of a group.
func (input pageEditInput) resultSlots(plan PagePlan) ([]pageOp, error) {
	required, ok := brushEnvironment(plan.BrushFeatures)
	env, valid := brushEnvironment(input.BrushFeatures)
	fine := env != LegacyBrush
	if !ok || !valid || required != env {
		return nil, creativeops.ErrValidation
	}
	var groups []strokeGroup
	var prev pageOp
	slots := make([]pageOp, 0, len(input.Operations))
	for i, raw := range input.Operations {
		var op pageOp
		if json.Unmarshal(raw, &op) != nil {
			return nil, creativeops.ErrValidation
		}
		if op.Face == "" {
			op.Face = "image"
		}
		if fine && op.follows(prev) {
			groups = appendStroke(groups, i)
		} else {
			slots = append(slots, op)
		}
		prev = op
	}
	if !slices.Equal(groups, input.StrokeGroups) {
		return nil, creativeops.ErrValidation
	}
	return slots, nil
}

// Recheck the frozen slot mapping before reading candidate tiles and again
// under the adoption lock. The page supplies only ordered result commands.
func (r pageEditResult) matchPlan(d DocumentState, plan PagePlan, input pageEditInput) ([]json.RawMessage, *pageOp, error) {
	slots, err := input.resultSlots(plan)
	if err != nil {
		return nil, nil, err
	}
	fine := len(input.BrushFeatures) > 0
	var place *pageOp
	var added []Layer
	var out []json.RawMessage
	sampled := 0
	ops := r.Ops
	for i, o := range slots {
		switch o.Op {
		case "sample":
			sampled++
			continue
		case "select", "set_context", "load_mask":
			continue
		case "place":
			place = &o
		}
		if len(ops) == 0 {
			return nil, nil, creativeops.ErrValidation
		}
		if o.Op == "add_layers" {
			if fine {
				var add pageAdd
				if i != 0 || json.Unmarshal(input.Operations[0], &add) != nil {
					return nil, nil, creativeops.ErrValidation
				}
				layers, err := add.validate(d.Canvas, ops[0])
				if err != nil {
					return nil, nil, err
				}
				added = layers
			}
			out = append(out, ops[0])
			ops = ops[1:]
			continue
		}
		count, err := o.match(d, ops)
		if err != nil {
			return nil, nil, err
		}
		// An unchanged slot must match the original face in full. Do not feed
		// it into runOps: that would dirty a paint source or bake a transform.
		if !fine || !o.stroke() || !unchangedStroke(d, added, o, ops[0]) {
			out = append(out, ops[:count]...)
		}
		ops = ops[count:]
	}
	if len(ops) != 0 || !r.matchesSamples(plan, input, sampled) {
		return nil, nil, creativeops.ErrValidation
	}
	return out, place, nil
}

func (r pageEditResult) matchesSamples(plan PagePlan, input pageEditInput, count int) bool {
	if plan.SamplesOnly != input.SamplesOnly || (count > 0) != (r.Sample != "" || r.SampleColors != nil) {
		return false
	}
	if plan.SamplesOnly {
		if count == 0 || count != len(input.Operations) || r.Selection != nil {
			return false
		}
	} else if slices.Contains(r.SampleColors, nil) {
		return false
	}
	// Older jobs did not request an array. Older pages only send the last
	// value even when the job asks for several.
	if input.SampleCount == 0 {
		return !plan.SamplesOnly && r.SampleColors == nil
	}
	return input.SampleCount == count && (r.SampleColors == nil || len(r.SampleColors) == count)
}

func unchangedStroke(d DocumentState, added []Layer, o pageOp, raw json.RawMessage) bool {
	l, err := d.find(o.ID)
	if err != nil {
		idx := slices.IndexFunc(added, func(l Layer) bool { return l.ID == o.ID })
		if idx < 0 {
			return false
		}
		l = &added[idx]
	}
	var candidate pageCandidate
	if json.Unmarshal(raw, &candidate) != nil || candidate.Root == nil {
		return false
	}
	if o.Face == "mask" {
		return l.Mask != nil && *candidate.Root == l.Mask.Root
	}
	return *candidate.Root == l.Root && candidate.Bounds != nil && *candidate.Bounds == l.Bounds
}

func changedPageLayers(before, after DocumentState) []string {
	ids := []string{}
	for _, l := range before.Layers {
		next, err := after.find(l.ID)
		if err != nil || !reflect.DeepEqual(l, *next) {
			ids = append(ids, l.ID)
		}
	}
	for _, l := range after.Layers {
		if _, err := before.find(l.ID); err != nil {
			ids = append(ids, l.ID)
		}
	}
	return ids
}

type pageCandidate struct {
	Op     string          `json:"op"`
	ID     string          `json:"id"`
	Root   *string         `json:"manifest_root_id"`
	Bounds *Bounds         `json:"pixel_bounds"`
	Mask   json.RawMessage `json:"mask"`
}

func pagePixels(raw json.RawMessage, id, face string) bool {
	var candidate pageCandidate
	if decodeFields(raw, &candidate) != nil || candidate.ID != id || candidate.Root == nil || candidate.Mask != nil {
		return false
	}
	if face == "mask" {
		return candidate.Op == "set_mask_pixels" && candidate.Bounds == nil
	}
	return candidate.Op == "set_layer_pixels" && candidate.Bounds != nil
}

func (o *pageOp) match(d DocumentState, ops []json.RawMessage) (int, error) {
	switch o.Op {
	case "crop":
		return len(ops), o.crop(d, ops)
	case "merge", "place", "copy_selection":
		return 1, o.newLayer(d, ops[0])
	case "mask", "apply_mask":
		return len(ops), o.mask(d, ops)
	default:
		if pagePixels(ops[0], o.ID, o.Face) {
			return 1, nil
		}
	}
	return 0, creativeops.ErrValidation
}

func (o *pageOp) mask(d DocumentState, ops []json.RawMessage) error {
	l, err := d.find(o.ID)
	if err != nil {
		return err
	}
	apply := o.Op == "apply_mask"
	if apply && l.Root != "" && l.Mask != nil && l.Mask.Density > 0 && (l.Mask.Root != "" || l.Mask.Default == "black") {
		if !pagePixels(ops[0], o.ID, "image") {
			return creativeops.ErrValidation
		}
		ops = ops[1:]
	}
	var cmd struct {
		Op, ID string
		Mask   json.RawMessage
	}
	if len(ops) != 1 || decodeFields(ops[0], &cmd, "mask") != nil || cmd.Op != "set_layer_mask" || cmd.ID != o.ID {
		return creativeops.ErrValidation
	}
	if apply && string(cmd.Mask) == "null" {
		return nil
	}
	var m LayerMask
	if apply || json.Unmarshal(cmd.Mask, &m) != nil || !m.Enabled || m.Feather != 0 || m.Density != 1 || (m.Default == "white") != o.Invert {
		return creativeops.ErrValidation
	}
	return nil
}

func (o *pageOp) crop(d DocumentState, ops []json.RawMessage) error {
	var cmd struct {
		Op     string
		Canvas Canvas
		DX     int `json:"shift_x"`
		DY     int `json:"shift_y"`
	}
	want := d.Canvas
	want.Width, want.Height = o.Rect.Width, o.Rect.Height
	if decodeFields(ops[0], &cmd) != nil || cmd.Op != "resize_canvas" || cmd.Canvas != want || cmd.DX != -o.Rect.X || cmd.DY != -o.Rect.Y {
		return creativeops.ErrValidation
	}
	if !o.Discard {
		if len(ops) > 1 {
			return creativeops.ErrValidation
		}
		return nil
	}
	clipped := map[string]Bounds{}
	for _, l := range d.Layers {
		if l.Root == "" {
			continue
		}
		b := cropBounds(*o.Rect, l)
		if b != l.Bounds {
			clipped[l.ID] = b
		}
	}
	for _, raw := range ops[1:] {
		var tag pageCandidate
		if json.Unmarshal(raw, &tag) != nil {
			return creativeops.ErrValidation
		}
		l, err := d.find(tag.ID)
		if err != nil {
			return err
		}
		if pagePixels(raw, l.ID, "mask") && l.Mask != nil && l.Mask.Root != "" {
			continue
		}
		if !pagePixels(raw, l.ID, "image") || l.Root == "" {
			return creativeops.ErrValidation
		}
		b, ok := clipped[l.ID]
		if !ok || *tag.Root != "" && *tag.Bounds != b {
			return creativeops.ErrValidation
		}
		delete(clipped, l.ID)
	}
	if len(clipped) > 0 {
		return creativeops.ErrValidation
	}
	return nil
}

func cropBounds(rect Bounds, l Layer) Bounds {
	left, top := max(rect.X-l.X, l.Bounds.X), max(rect.Y-l.Y, l.Bounds.Y)
	right := min(rect.X+rect.Width-l.X, l.Bounds.X+l.Bounds.Width)
	bottom := min(rect.Y+rect.Height-l.Y, l.Bounds.Y+l.Bounds.Height)
	if left >= right || top >= bottom {
		return Bounds{}
	}
	return Bounds{X: left, Y: top, Width: right - left, Height: bottom - top}
}

func (o *pageOp) placed(canvas Canvas, l Layer) bool {
	scale := min(1.0, float64(canvas.Width)/float64(o.Width), float64(canvas.Height)/float64(o.Height))
	src := TransformSource{Root: l.Root, Bounds: Bounds{Width: o.Width, Height: o.Height}, ScaleX: scale, ScaleY: scale, Rotation: math.Mod(o.Rotation*math.Pi/180, math.Pi*2)}
	if o.ScaleX != nil {
		src.ScaleX *= *o.ScaleX
	}
	if o.ScaleY != nil {
		src.ScaleY *= *o.ScaleY
	}
	if !src.valid() {
		return false
	}
	p := samplePageLayer(Layer{}, src, canvas.Width/2+int(math.Floor(o.DX+.5)), canvas.Height/2+int(math.Floor(o.DY+.5)))
	return p.X+p.Bounds.X == l.X && p.Y+p.Bounds.Y == l.Y && l.Bounds == (Bounds{Width: p.Bounds.Width, Height: p.Bounds.Height}) && equalPageSource(p.Source, l.Source)
}

func (o *pageOp) newLayer(d DocumentState, raw json.RawMessage) error {
	var l Layer
	if o.Op == "merge" {
		var cmd struct {
			Op    string
			IDs   []string
			Layer layerInput
		}
		m, err := pageMerge(d, o.IDs)
		if err != nil || decodeFields(raw, &cmd) != nil || cmd.Op != "merge_layers" || !slices.Equal(cmd.IDs, m.ids) ||
			cmd.Layer.Order != m.order || mergeParent(cmd.Layer.Parent) != mergeParent(m.parent) {
			return creativeops.ErrValidation
		}
		l = Layer(cmd.Layer)
	} else {
		var cmd struct {
			Op     string
			Layers []layerInput
		}
		if decodeFields(raw, &cmd) != nil || cmd.Op != "add_layers" || len(cmd.Layers) != 1 {
			return creativeops.ErrValidation
		}
		l = Layer(cmd.Layers[0])
		order := 0
		for _, x := range d.Layers {
			if x.Parent == nil {
				order = max(order, x.Order+1)
			}
		}
		if l.Parent != nil || l.Order != order || o.Op == "place" && !o.placed(d.Canvas, l) {
			return creativeops.ErrValidation
		}
	}
	if l.ID != o.OutputID || l.Kind != "pixel" || !l.Visible || l.Locked || l.PositionLocked || l.PixelsLocked || l.TransparencyLocked ||
		l.Blend != "normal" || l.Opacity != 1 || l.Fill != 1 || l.Mask != nil || l.Clipped || l.Source != nil && o.Op != "place" {
		return creativeops.ErrValidation
	}
	return nil
}
