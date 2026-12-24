package creativeimagedoc

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type paintArguments struct {
	paintPosition
	Document string               `json:"document_id"`
	Revision creativeops.Revision `json:"based_on_revision"`
	Layer    string               `json:"layer_id,omitempty"`
	paintModule
	Params paintParams `json:"params"`
}
type paintInput struct {
	paintProgram
	Params    paintParams          `json:"params"`
	Layer     string               `json:"layer_id,omitempty"`
	Selection *pageSharedSelection `json:"selection,omitempty"`
}

func parsePaint(p PageRequest) (paintInput, error) {
	var a paintArguments
	var raw map[string]json.RawMessage
	if json.Unmarshal(p.Raw, &raw) != nil || decodeFields(p.Raw, &a) != nil || raw["layer_id"] != nil && a.Layer == "" || a.Document != p.DocumentID || int64(a.Revision) != p.Base.Revision || !utf8.Valid(p.Raw) {
		return paintInput{}, creativeops.ErrValidation
	}
	if a.Seed == nil || len(a.Code) > 65536 || strings.TrimSpace(a.Code) == "" {
		return paintInput{}, creativeops.Explain(creativeops.ErrValidation, "code 须为非空 JS 模块，最多 64 KiB，seed 须为 0 到 4294967295 的整数")
	}
	if !a.Schema.valid(a.Params) {
		return paintInput{}, creativeops.Explain(creativeops.ErrValidation, "请核对绘画参数。每项 value 必须位于 min 和 max 之间，并等于 min 加上正数 step 的整数倍")
	}
	layout, err := a.position(p, raw)
	if err != nil {
		return paintInput{}, err
	}
	program := paintProgram{paintModule: a.paintModule, Version: 1, RNG: 1, Brushes: frozenBrushes(1)}
	if layout != nil {
		program.Version, program.Layout = 2, layout
	}
	if p.Brush != LegacyBrush {
		program.Version, program.Brushes = 3, frozenBrushes(2)
		program.BrushFeatures = p.Brush.features()
	}
	in := paintInput{paintProgram: program, Params: a.Params, Layer: a.Layer}
	if s := p.Selection; s != nil {
		if s.Usage == "limited" && (s.ManifestID == "" || s.Face != "image" || a.Layer != "" && a.Layer != s.LayerID) {
			return paintInput{}, creativeops.ErrValidation
		}
		in.Selection = &pageSharedSelection{s.ID, s.Usage, s.ManifestID, s.LayerID, s.Face}
	}
	return in, nil
}

func preparePaint(p PageRequest) (PagePlan, error) {
	// Code painting never samples a passive outline.
	if p.Selection != nil && p.Selection.passive {
		p.Selection = nil
	}
	var out PagePlan
	c, err := newPageCompiler(p)
	if err != nil {
		return out, err
	}
	in, err := parsePaint(p)
	if err != nil {
		return out, err
	}
	if p.sharedLayout != nil {
		var from struct {
			ID string `json:"reuse_layout_from"`
		}
		if json.Unmarshal(p.Raw, &from) != nil || !p.Scope.layers[from.ID] || c.index[from.ID] == nil {
			return out, ErrResolutionStale
		}
		c.touchFaces(*c.index[from.ID])
	}
	if p.Selection != nil {
		if err := c.checkShared(p, *p.Selection); err != nil {
			return out, err
		}
	}
	if in.Layer != "" {
		l, err := c.target(in.Layer, false, false)
		if err != nil || l.Kind != "pixel" || l.Source != nil || l.PixelsLocked || l.PositionLocked || (l.TransparencyLocked && p.Brush != ContourBrush) {
			return out, creativeops.ErrValidation
		}
		if p.Selection != nil && p.Selection.Usage == "limited" {
			if err := c.freezeLimitedAdjustments(); err != nil {
				return out, err
			}
		}
		c.touchFaces(l)
		out.Targets = []string{l.ID}
	}
	out.Touched = slices.Sorted(maps.Keys(c.touched))
	out.RequiresPositioning = in.Layout != nil
	out.BrushFeatures = in.BrushFeatures
	out.Input, err = json.Marshal(in)
	return out, err
}

type paintedMask struct {
	Default *int    `json:"default"`
	Root    *string `json:"manifest_root_id"`
}
type paintedLayer struct {
	Key     string       `json:"key"`
	Name    string       `json:"name"`
	Blend   string       `json:"blend"`
	Opacity *float64     `json:"opacity"`
	Root    string       `json:"manifest_root_id"`
	Bounds  Bounds       `json:"pixel_bounds"`
	Mask    *paintedMask `json:"mask,omitempty"`
}

func (m *paintedMask) valid() bool {
	return m == nil || m.Root != nil && m.Default != nil && (*m.Default == 0 || *m.Default == 255) && (*m.Root == "" || rootID.MatchString(*m.Root))
}

func paintResult(raw json.RawMessage, target string) ([]paintedLayer, error) {
	var r struct {
		Layers []paintedLayer `json:"layers"`
	}
	if decodeFields(raw, &r) != nil || len(r.Layers) < 1 || len(r.Layers) > 16 {
		return nil, creativeops.ErrValidation
	}
	if target != "" && (len(r.Layers) != 1 || r.Layers[0].Key != "default" || r.Layers[0].Mask != nil) {
		return nil, creativeops.ErrValidation
	}
	keys := map[string]bool{}
	for _, l := range r.Layers {
		if !paintKey(l.Key) || keys[l.Key] || !l.Mask.valid() || l.Opacity == nil || !between(*l.Opacity, 0, 1) || !rootID.MatchString(l.Root) || !validateBounds(l.Bounds) || !slices.Contains(blends, l.Blend) || strings.TrimSpace(l.Name) == "" || utf8.RuneCountInString(l.Name) > 200 {
			return nil, creativeops.ErrValidation
		}
		keys[l.Key] = true
	}
	return r.Layers, nil
}
func blankPaintMask(v int) *LayerMask {
	m := &LayerMask{Default: "black", Enabled: true, Density: 1}
	if v == 255 {
		m.Default = "white"
	}
	return m
}

// Compare every restricted output against its real base, including masks.
// A new face starts transparent (or at the declared mask default).
func (u TileUploads) verifyPaint(ctx context.Context, scope store.AccountScope, p PageRequest, result json.RawMessage) error {
	in, err := parsePaint(p)
	if err != nil {
		return err
	}
	layers, err := paintResult(result, in.Layer)
	if err != nil {
		return err
	}
	var region string
	if in.Selection != nil && in.Selection.Usage == "limited" {
		region = in.Selection.Root
	}
	var base Layer
	if in.Layer != "" {
		d, err := decodeState(p.Base.Content.Payload)
		if err != nil {
			return err
		}
		old, err := d.find(in.Layer)
		if err != nil {
			return err
		}
		base = *old
	}
	if region == "" && !base.TransparencyLocked {
		return nil
	}
	select {
	case candidateSlot <- struct{}{}:
		defer func() { <-candidateSlot }()
	case <-ctx.Done():
		return ctx.Err()
	}
	reader := candidateReader{service: u, scope: scope}
	for _, l := range layers {
		if err := reader.checkEditRegion(ctx, base, region, l.Root, false); err != nil {
			return err
		}
		if l.Mask != nil && *l.Mask.Root != "" {
			base.Mask = blankPaintMask(*l.Mask.Default)
			if err := reader.checkProgramRegion(ctx, base, region, *l.Mask.Root, true, nil, p.Brush); err != nil {
				return err
			}
		}
	}
	return nil
}

type paintCommit struct{ decisionImage }
type paintCommitKey struct{}

const paintOp = `{"op":"paint_image"}`

func adoptPaint(ctx context.Context, tx store.TxAccountScope, p PageRequest, plan PagePlan, cur creativedocument.Current, result json.RawMessage) (any, error) {
	// Use the journal and the current locked document, never page metadata,
	// to freeze the code, parameter schema and original base.
	in, err := parsePaint(p)
	if err != nil {
		return nil, err
	}
	return in.commitPaint(ctx, tx, p, plan, cur, result, p.RunStep)
}

// Keep output and group identities tied to the generating step. The action
// itself belongs to the current decision, including on approval recovery.
func (in paintInput) commitPaint(ctx context.Context, tx store.TxAccountScope, p PageRequest, plan PagePlan, cur creativedocument.Current, result json.RawMessage, decision RunStep) (AgentEditResult, error) {
	layers, err := paintResult(result, in.Layer)
	if err != nil {
		return AgentEditResult{}, err
	}
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return AgentEditResult{}, err
	}
	// Check again under the head lock, including jobs dispatched before
	// adjustment dependencies became part of the frozen plan.
	if in.Layer != "" && in.Selection != nil && in.Selection.Usage == "limited" {
		c := agentCompiler{doc: d, touched: map[string]bool{}}
		if err := c.freezeLimitedAdjustments(); err != nil {
			return AgentEditResult{}, err
		}
		for unit := range c.touched {
			if !slices.Contains(plan.Touched, unit) {
				return AgentEditResult{}, ErrResolutionStale
			}
		}
	}
	before := d.units()
	previous, err := adjustmentBases(d.Layers)
	if err != nil {
		return AgentEditResult{}, err
	}
	ids, err := in.paint(ctx, tx, p, &d, layers, true)
	if err != nil {
		return AgentEditResult{}, err
	}
	if err = d.validateTransition(previous); err != nil {
		return AgentEditResult{}, err
	}
	touched, changes := unitDiff(before, d.units())
	for _, key := range touched {
		if !slices.Contains(plan.Touched, key) {
			return AgentEditResult{}, creativeops.ErrValidation
		}
	}
	stage := paintCommit{decisionImage{doc: p.DocumentID, at: cur.Revision, image: d, touched: plan.Touched, changes: changes}}
	b := agentBatch{RangeKey: intentRange(p.Selection), Ops: []json.RawMessage{json.RawMessage(paintOp)}, LayerIDs: ids, Touched: plan.Touched}
	out, err := b.commit(context.WithValue(ctx, paintCommitKey{}, stage), tx, decision, cur)
	if err != nil {
		return AgentEditResult{}, err
	}
	out.Layer = ids[0]
	return out, nil
}

func (in paintInput) paint(ctx context.Context, tx store.TxAccountScope, p PageRequest, d *DocumentState, layers []paintedLayer, persist bool) ([]string, error) {
	def := paintDefinition{paintProgram: in.paintProgram, Canvas: d.Canvas, Initial: in.Params, Group: "pg_" + digest(p.StepID)[:32]}
	if in.Selection != nil && in.Selection.Usage == "limited" {
		def.Coverage = in.Selection.Root
	}
	ids := make([]string, len(layers))
	for i, l := range layers {
		id := in.Layer
		if id == "" {
			id = "lyr_" + digest(p.DocumentID, p.StepID, l.Key)[:21]
		}
		ids[i] = id
		def.Outputs = append(def.Outputs, paintOutput{l.Key, id, l.Mask != nil})
	}
	order := 0
	for _, l := range d.Layers {
		if l.Parent == nil {
			order = max(order, l.Order+1)
		}
	}
	for i, x := range layers {
		l := &Layer{ID: ids[i], Kind: "pixel", Name: x.Name, Color: "none", Blend: x.Blend, Opacity: *x.Opacity, Fill: 1, Visible: true, Order: order + i}
		if in.Layer != "" {
			var err error
			l, err = d.find(in.Layer)
			if err != nil || l.Root == x.Root || l.Name != x.Name || l.Blend != x.Blend || l.Opacity != *x.Opacity {
				return nil, creativeops.ErrValidation
			}
		}
		def.Key = x.Key
		if persist {
			if err := def.attach(ctx, tx, p.DocumentID, l, x); err != nil {
				return nil, err
			}
		} else {
			// Preview uses the real output IDs, layer order and compositing values
			// without creating a paint source or revealing an old source as current.
			l.Paint, l.Root, l.Bounds = nil, x.Root, x.Bounds
			if x.Mask != nil {
				l.Mask = blankPaintMask(*x.Mask.Default)
				l.Mask.Root = *x.Mask.Root
			}
		}
		if in.Layer == "" {
			d.Layers = append(d.Layers, *l)
		}
	}
	return ids, nil
}

func (def paintDefinition) attach(ctx context.Context, tx store.TxAccountScope, doc string, l *Layer, x paintedLayer) error {
	def.Face = "image"
	def.Base = paintBase{X: l.X, Y: l.Y, Root: l.Root, PreserveAlpha: l.TransparencyLocked}
	if l.Root != "" {
		bounds := l.Bounds
		def.Base.Bounds = &bounds
	}
	ref, err := def.save(ctx, tx, doc, def.Initial, true)
	if err != nil {
		return err
	}
	l.Paint, l.Root, l.Bounds = ref, x.Root, x.Bounds
	if x.Mask != nil {
		def.Face = "mask"
		def.Base = paintBase{X: l.X, Y: l.Y, Default: x.Mask.Default}
		l.Mask = blankPaintMask(*x.Mask.Default)
		l.Mask.Root = *x.Mask.Root
		l.Mask.Paint, err = def.save(ctx, tx, doc, def.Initial, true)
	}
	return err
}
