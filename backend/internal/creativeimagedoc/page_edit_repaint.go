package creativeimagedoc

import (
	"context"
	"encoding/json"
	"maps"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The model supplies one anchor and parameter values. Membership, order,
// immutable origins and copy IDs are always resolved server-side.
type repaintTarget struct {
	ID   string `json:"id"`
	Face string `json:"face"`
}
type repaintIntent struct {
	repaintTarget
	Mode   string      `json:"mode"`
	Params paintParams `json:"params"`
}
type pageRepaint struct {
	repaintIntent
	Targets []repaintTarget `json:"targets"`
}

func parseRepaint(raw json.RawMessage) (repaintIntent, error) {
	var args struct {
		Op string `json:"op"`
		repaintIntent
	}
	var fields map[string]json.RawMessage
	if decodeFields(raw, &args) != nil || args.Op != "repaint" || json.Unmarshal(raw, &fields) != nil {
		return repaintIntent{}, creativeops.ErrValidation
	}
	for _, key := range []string{"op", "id", "face", "mode", "params"} {
		if fields[key] == nil {
			return repaintIntent{}, creativeops.ErrValidation
		}
	}
	if len(fields) != 5 || !layerID.MatchString(args.ID) || args.Face != "image" && args.Face != "mask" || !slices.Contains([]string{"single", "group", "copy"}, args.Mode) {
		return repaintIntent{}, creativeops.ErrValidation
	}
	return args.repaintIntent, nil
}

func (r repaintIntent) targets(anchor PaintDetail) ([]repaintTarget, error) {
	if !anchor.Schema.valid(r.Params) {
		return nil, creativeops.ErrValidation
	}
	if r.Mode == "single" {
		return []repaintTarget{r.repaintTarget}, nil
	}
	var targets []repaintTarget
	for _, out := range anchor.Outputs {
		targets = append(targets, repaintTarget{out.ID, "image"})
		if out.Mask {
			targets = append(targets, repaintTarget{out.ID, "mask"})
		}
	}
	if len(targets) > 32 || !slices.Contains(targets, r.repaintTarget) {
		return nil, creativeops.ErrValidation
	}
	return targets, nil
}

// No current selection can silently replace the frozen origin coverage.
func checkRepaintContext(ctx context.Context, tx store.TxAccountScope, p PageRequest) error {
	if p.Selection != nil && p.Selection.Usage == "limited" {
		return creativeops.ErrValidation
	}
	history, err := pageHistory(ctx, tx, p)
	if err != nil {
		return err
	}
	for i := len(history.History) - 1; i >= 0; i-- {
		var op struct{ Op, Shape string }
		if err = json.Unmarshal(history.History[i], &op); err != nil {
			return err
		}
		if op.Op == "set_context" {
			continue
		}
		if op.Op == "select" && op.Shape == "none" {
			return nil
		}
		return creativeops.Explain(creativeops.ErrValidation, "请先在单独的编辑步骤中取消工具选区，再按原绘画的作用范围重画")
	}
	return nil
}

func preparePageRepaint(ctx context.Context, tx store.TxAccountScope, p PageRequest, c *agentCompiler, raw json.RawMessage) (PagePlan, error) {
	var plan PagePlan
	intent, err := parseRepaint(raw)
	if err != nil {
		return plan, err
	}
	if err = checkRepaintContext(ctx, tx, p); err != nil {
		return plan, err
	}
	if _, err = c.target(intent.ID, false, intent.Mode == "copy"); err != nil {
		return plan, err
	}
	details, err := paintDetails(ctx, tx, p.Base, c.doc, []string{intent.ID})
	if err != nil {
		return plan, err
	}
	source := details[paintAddress{intent.ID, intent.Face}]
	plan.RequiresPositioning = source.Layout != nil
	plan.BrushFeatures = source.BrushFeatures
	targets, err := intent.targets(source)
	if err != nil {
		return plan, err
	}
	job := pageRepaint{intent, targets}
	for _, t := range targets {
		l, err := c.target(t.ID, false, intent.Mode == "copy")
		if err != nil {
			return plan, err
		}
		c.touchFaces(l)
		if !slices.Contains(plan.Targets, t.ID) {
			plan.Targets = append(plan.Targets, t.ID)
		}
	}
	if _, err = job.resolve(ctx, tx, p.Base, c.doc, p.StepID); err != nil {
		return plan, err
	}
	plan.Touched = slices.Sorted(maps.Keys(c.touched))
	plan.Input, err = json.Marshal(struct {
		Repaint       pageRepaint `json:"repaint"`
		BrushFeatures []string    `json:"brush_features,omitempty"`
	}{job, plan.BrushFeatures})
	return plan, err
}

func (r pageRepaint) resolve(ctx context.Context, tx creativedocument.PageReader, cur creativedocument.Current, d DocumentState, step string) ([]repaintFace, error) {
	ids := make([]string, len(r.Targets))
	for i, t := range r.Targets {
		ids[i] = t.ID
	}
	details, err := paintDetails(ctx, tx, cur, d, ids)
	if err != nil {
		return nil, err
	}
	anchor := details[paintAddress{r.ID, r.Face}]
	want, err := r.targets(anchor)
	if err != nil || !slices.Equal(want, r.Targets) {
		return nil, creativeops.ErrValidation
	}
	faces := make([]repaintFace, len(want))
	for i, t := range want {
		l, err := d.find(t.ID)
		if err != nil {
			return nil, err
		}
		source := details[paintAddress{t.ID, t.Face}]
		op := repaint{Op: "repaint_layer", ID: t.ID, Face: t.Face, Params: r.Params, Key: source.Key}
		if r.Mode != "single" {
			op.Group = anchor.Group
		}
		if r.Mode == "copy" {
			op.NewID = "lyr_" + digest(step, cur.Document.ID, source.Key)[:21]
		}
		faces[i] = repaintFace{op, source, *l}
		if !faces[i].check(d) {
			return nil, creativeops.ErrValidation
		}
	}
	if !completeRepaint(faces) {
		return nil, creativeops.ErrValidation
	}
	return faces, nil
}

func (r pageRepaint) compile(ctx context.Context, tx creativedocument.PageReader, p PageRequest, raw json.RawMessage) ([]repaintFace, error) {
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return nil, err
	}
	faces, err := r.resolve(ctx, tx, p.Base, d, p.StepID)
	if err != nil {
		return nil, err
	}
	if env, ok := brushEnvironment(faces[0].source.BrushFeatures); !ok || env != p.Brush {
		return nil, ErrResolutionStale
	}
	if err = bindRepaintResults(faces, raw); err != nil {
		return nil, err
	}
	return faces, nil
}

func bindRepaintResults(faces []repaintFace, raw json.RawMessage) error {
	var reply struct {
		Faces []struct {
			repaintTarget
			Root   *string `json:"manifest_root_id"`
			Bounds *Bounds `json:"pixel_bounds,omitempty"`
		} `json:"faces"`
	}
	if decodeFields(raw, &reply) != nil || len(reply.Faces) != len(faces) {
		return creativeops.ErrValidation
	}
	for i, answer := range reply.Faces {
		f := &faces[i]
		if answer.ID != f.ID || answer.Face != f.Face {
			return creativeops.ErrValidation
		}
		f.Root, f.Bounds = answer.Root, answer.Bounds
		if !f.valid() {
			return creativeops.ErrValidation
		}
	}
	return nil
}

func (u TileUploads) verifyPageRepaint(ctx context.Context, scope store.AccountScope, p PageRequest, job pageRepaint, raw json.RawMessage) error {
	var faces []repaintFace
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var e error
		faces, e = job.compile(ctx, tx, p, raw)
		return e
	})
	if err != nil {
		return err
	}
	select {
	case candidateSlot <- struct{}{}:
		defer func() { <-candidateSlot }()
	case <-ctx.Done():
		return ctx.Err()
	}
	d, err := decodeState(p.Base.Content.Payload)
	if err != nil {
		return err
	}
	reader := candidateReader{service: u, scope: scope}
	for _, f := range faces {
		if f.source.Coverage == "" && !f.source.Base.PreserveAlpha {
			continue
		}
		b := f.source.Base
		base := Layer{X: b.X, Y: b.Y, Root: b.Root, TransparencyLocked: b.PreserveAlpha}
		if f.Face == "mask" {
			if b.Default == nil {
				return creativeops.ErrValidation
			}
			base.Mask = blankPaintMask(*b.Default)
			base.Mask.Root = b.Root
		}
		var clip *Bounds
		if f.NewID != "" && (d.Canvas.Width != f.source.Canvas.Width || d.Canvas.Height != f.source.Canvas.Height) {
			clip = &Bounds{X: -b.X, Y: -b.Y, Width: d.Canvas.Width, Height: d.Canvas.Height}
		}
		if err = reader.checkProgramRegion(ctx, base, f.source.Coverage, *f.Root, f.Face == "mask", clip, p.Brush); err != nil {
			return err
		}
	}
	return nil
}

// A generic agent command cannot present arbitrary repaint_layer operations.
// Only the exact batch synthesized under the completion lock has this proof.
type repaintProofKey struct{}

func approvedRepaint(ctx context.Context, actor creativedocument.Actor, doc string, ops []json.RawMessage) bool {
	proof, ok := ctx.Value(repaintProofKey{}).(string)
	return ok && actor.Kind == "agent" && actor.RunID != nil && proof == digest(doc, *actor.RunID, ops)
}
func (r pageRepaint) adopt(ctx context.Context, tx store.TxAccountScope, p PageRequest, plan PagePlan, raw json.RawMessage) (any, error) {
	if err := checkRepaintContext(ctx, tx, p); err != nil {
		return nil, err
	}
	faces, err := r.compile(ctx, tx, p, raw)
	if err != nil {
		return nil, err
	}
	batch := agentBatch{Touched: plan.Touched}
	for _, f := range faces {
		id := f.ID
		if f.NewID != "" {
			id = f.NewID
		}
		if !slices.Contains(batch.LayerIDs, id) {
			batch.LayerIDs = append(batch.LayerIDs, id)
		}
		op, err := json.Marshal(f.repaint)
		if err != nil {
			return nil, err
		}
		batch.Ops = append(batch.Ops, op)
	}
	proof := digest(p.DocumentID, p.RunID, batch.Ops)
	return batch.commit(context.WithValue(ctx, repaintProofKey{}, proof), tx, p.RunStep, p.Base)
}
