package creativeimagedoc

import (
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"slices"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type repaint struct {
	Op     string      `json:"op"`
	ID     string      `json:"id"`
	Face   string      `json:"face,omitempty"`
	Root   *string     `json:"manifest_root_id"`
	Bounds *Bounds     `json:"pixel_bounds,omitempty"`
	Params paintParams `json:"params"`
	Group  string      `json:"output_group_id,omitempty"`
	Key    string      `json:"output_key,omitempty"`
	NewID  string      `json:"new_layer_id,omitempty"`
}

func (op repaint) valid() bool {
	if op.Op != "repaint_layer" || op.Root == nil || op.Params == nil || op.NewID != "" && !layerID.MatchString(op.NewID) {
		return false
	}
	switch op.Face {
	case "image":
		return op.Bounds != nil && ((*op.Root == "" && *op.Bounds == (Bounds{})) || validateBounds(*op.Bounds) && rootID.MatchString(*op.Root))
	case "mask":
		return op.Bounds == nil && (*op.Root == "" || rootID.MatchString(*op.Root))
	}
	return false
}

type repaintFace struct {
	repaint
	source PaintDetail
	layer  Layer
}

func (f repaintFace) check(d DocumentState) bool {
	s := f.source
	if !s.supported() || !s.Schema.valid(f.Params) || f.Key != "" && s.Key != f.Key || f.Group != "" && s.Group != f.Group {
		return false
	}
	if f.NewID != "" {
		return true
	}
	if !s.Clean || f.Face == "image" && (f.layer.PixelsLocked || f.layer.TransparencyLocked && !s.Base.PreserveAlpha) {
		return false
	}
	l := &f.layer
	for {
		if l.Locked {
			return false
		}
		if l.Parent == nil {
			return true
		}
		p, err := d.find(*l.Parent)
		if err != nil {
			return false
		}
		l = p
	}
}

// A group may not drop a member by omitting its candidate, or substitute a
// duplicated face that happens to point at the same immutable source.
func completeRepaint(faces []repaintFace) bool {
	first := faces[0]
	if first.Group == "" {
		return len(faces) == 1 && (first.NewID == "" || first.Face == "image")
	}
	i := 0
	copyGroup := first.NewID != ""
	for _, out := range first.source.Outputs {
		if i >= len(faces) {
			return false
		}
		id := faces[i].NewID
		for _, face := range []string{"image", "mask"} {
			if face == "mask" && !out.Mask {
				continue
			}
			if i >= len(faces) {
				return false
			}
			f := faces[i]
			i++
			if f.source.Version != first.source.Version || f.Group != first.Group || f.ID != out.ID || f.Face != face || f.Key != out.Key || f.NewID != id || (id != "") != copyGroup {
				return false
			}
		}
	}
	return i == len(faces)
}
func readRepaints(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, d DocumentState, ops []json.RawMessage) ([]repaintFace, error) {
	if len(ops) > 32 {
		return nil, creativeops.ErrValidation
	}
	faces := make([]repaintFace, len(ops))
	ids := make([]string, len(ops))
	for i, raw := range ops {
		f := &faces[i]
		f.Face = "image"
		if decodeFields(raw, &f.repaint) != nil || !f.valid() {
			return nil, creativeops.ErrValidation
		}
		l, err := d.find(f.ID)
		if err != nil {
			return nil, err
		}
		f.layer = *l
		ref := l.paint(f.Face)
		if ref == nil {
			return nil, creativeops.ErrValidation
		}
		ids[i] = l.ID
	}
	details, err := paintDetails(ctx, tx, cur, d, ids)
	if err != nil {
		return nil, err
	}
	for i := range faces {
		f := &faces[i]
		f.source = details[paintAddress{f.ID, f.Face}]
		if !f.check(d) {
			return nil, creativeops.ErrValidation
		}
	}
	if !completeRepaint(faces) {
		return nil, creativeops.ErrValidation
	}
	return faces, nil
}

func (f repaintFace) replace(l *Layer, ref *PaintSource) {
	if f.Face == "image" {
		l.Root, l.Bounds, l.Paint = *f.Root, *f.Bounds, ref
	} else {
		m := *l.Mask
		m.Root, m.Paint = *f.Root, ref
		l.Mask = &m
	}
}
func replaceRepaints(d *DocumentState, faces []repaintFace) error {
	for _, f := range faces {
		l, err := d.find(f.ID)
		if err != nil {
			return err
		}
		ref := *l.paint(f.Face)
		ref.Params = f.Params
		f.replace(l, &ref)
	}
	return nil
}

// Reserve consecutive slots above a complete clipping chain. Consume
// gaps before shifting any peer. If the shift would reach a locked
// layer, retry above that chain instead. Mirrored by copyAnchor in TS.
func insertPaintSlots(d *DocumentState, anchor Layer, count int) int {
	var peers []*Layer
	for i := range d.Layers {
		l := &d.Layers[i]
		if mergeParent(l.Parent) == mergeParent(anchor.Parent) && l.Order > anchor.Order {
			peers = append(peers, l)
		}
	}
	slices.SortFunc(peers, func(a, b *Layer) int { return cmp.Compare(a.Order, b.Order) })
	order := anchor.Order
	start := 0
	for {
		for start < len(peers) && peers[start].Clipped {
			order = peers[start].Order
			start++
		}
		end := start
		for end < len(peers) && peers[end].Order <= order+count+end-start {
			if peers[end].Locked || peers[end].PositionLocked {
				break
			}
			end++
		}
		if end < len(peers) && peers[end].Order <= order+count+end-start {
			order = peers[end].Order
			start = end + 1
			continue
		}
		for i, l := range peers[start:end] {
			l.Order = order + count + i + 1
		}
		return order
	}
}

func insertPaintGroup(d *DocumentState, faces []repaintFace) ([]paintOutput, error) {
	anchor := faces[0].layer
	var outputs []paintOutput
	for _, f := range faces {
		if mergeParent(f.layer.Parent) != mergeParent(anchor.Parent) {
			return nil, creativeops.ErrValidation
		}
		if f.layer.Order > anchor.Order {
			anchor = f.layer
		}
		if f.Face == "image" {
			outputs = append(outputs, paintOutput{ID: f.NewID, Key: f.source.Key})
		} else {
			outputs[len(outputs)-1].Mask = true
		}
	}
	order := insertPaintSlots(d, anchor, len(outputs))
	for _, f := range faces {
		if f.Face != "image" {
			continue
		}
		order++
		b := f.source.Base
		d.Layers = append(d.Layers, Layer{ID: f.NewID, Kind: "pixel", Name: f.layer.Name, Blend: f.layer.Blend, Opacity: f.layer.Opacity, Parent: anchor.Parent, Order: order, X: b.X, Y: b.Y, Visible: true, Color: "none", Fill: 1})
	}
	return outputs, nil
}

func copyRepaints(ctx context.Context, tx store.TxAccountScope, doc string, d *DocumentState, faces []repaintFace, write bool) error {
	outputs, err := insertPaintGroup(d, faces)
	if err != nil {
		return err
	}
	group := "pg_" + uuid.NewString()
	for _, f := range faces {
		l, err := d.find(f.NewID)
		if err != nil {
			return err
		}
		def := f.source.paintDefinition
		def.Group, def.Outputs = group, outputs
		ref, err := def.save(ctx, tx, doc, f.Params, write)
		if err != nil {
			return err
		}
		if f.Face == "mask" {
			if def.Base.Default == nil {
				return creativeops.ErrValidation
			}
			l.Mask = blankPaintMask(*def.Base.Default)
		}
		f.replace(l, ref)
	}
	return nil
}

func isRepaint(ops []json.RawMessage) bool {
	var op struct{ Op string }
	return len(ops) > 0 && json.Unmarshal(ops[0], &op) == nil && op.Op == "repaint_layer"
}
func runRepaint(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, actor creativedocument.Actor, ops []json.RawMessage, write bool) (DocumentState, []string, creativedocument.Changes, error) {
	var changes creativedocument.Changes
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return d, nil, changes, err
	}
	if actor.Kind != "photographer" && !approvedRepaint(ctx, actor, cur.Document.ID, ops) {
		return d, nil, changes, creativeops.ErrValidation
	}
	if limitedReader(ctx) {
		return d, nil, changes, ErrReaderUpgrade
	}
	faces, err := readRepaints(ctx, tx, cur, d, ops)
	if err != nil {
		return d, nil, changes, err
	}
	before := d.units()
	start := slices.Clone(d.Layers)
	previous, err := adjustmentBases(start)
	if err != nil {
		return d, nil, changes, err
	}
	if faces[0].NewID != "" {
		err = copyRepaints(ctx, tx, cur.Document.ID, &d, faces, write)
	} else {
		err = replaceRepaints(&d, faces)
	}
	if err != nil {
		return d, nil, changes, err
	}
	if err = d.validateTransition(previous); err != nil {
		return d, nil, changes, err
	}
	if err = checkLocked(start, d, false); err != nil {
		return d, nil, changes, err
	}
	_, changes = unitDiff(before, d.units())
	if len(changes.Changed) == 0 {
		return d, nil, changes, creativeops.ErrValidation
	}
	checks := map[string]bool{"canvas": true, "layers": true}
	for _, f := range faces {
		k := "layer:" + f.ID
		checks[k] = true
		if f.Face == "image" {
			checks[k+":pixels"] = true
		} else {
			checks[k+":mask"] = true
		}
	}
	return d, slices.Sorted(maps.Keys(checks)), changes, nil
}
