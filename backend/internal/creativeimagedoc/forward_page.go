package creativeimagedoc

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A sparse patch may replay on H only if it produces exactly the three-way
// result. In particular, an explicitly supplied unchanged key must not
// overwrite an independent remote change to that key.
func (b agentBatch) independentPatch(ctx context.Context, base, cur creativedocument.Current, events []store.ImageEventRow, units []string) bool {
	if b.Destructive || len(b.Ops) == 0 {
		return false
	}
	for _, raw := range b.Ops {
		var op struct{ Op string }
		if json.Unmarshal(raw, &op) != nil || op.Op != "update_layers" {
			return false
		}
	}
	before, err := decodeState(base.Content.Payload)
	if err != nil {
		return false
	}
	head, err := decodeState(cur.Content.Payload)
	if err != nil {
		return false
	}
	candidate, _, _, err := runOps(ctx, base, b.Ops)
	if err != nil {
		return false
	}
	applied, _, _, err := runOps(ctx, cur, b.Ops)
	if err != nil {
		return false
	}
	for _, unit := range units {
		id, ok := strings.CutPrefix(unit, "layer:")
		if !ok || !slices.Contains(b.LayerIDs, id) {
			return false
		}
		a, e1 := before.find(id)
		p, e2 := candidate.find(id)
		h, e3 := head.find(id)
		result, e4 := applied.find(id)
		if e1 != nil || e2 != nil || e3 != nil || e4 != nil || !sameAttributeFrame(*a, *p) || !sameAttributeFrame(*a, *h) {
			return false
		}
		disputed, seen := disputedFields(events, id, unit)
		expected, err := resolveFields(attributeValues(*a), attributeValues(*p), attributeValues(*h), disputed)
		if err != nil || !seen || !maps.Equal(expected, attributeValues(*result)) {
			return false
		}
	}
	return true
}

func disputedFields(events []store.ImageEventRow, id, unit string) (map[string]bool, bool) {
	disputed := map[string]bool{}
	seen := false
	for _, ev := range events {
		if ev.Layer == id || slices.Contains(hardReads(ev), unit) || slices.Contains(hardReads(ev), "*") || slices.Contains(ev.Removed, unit) {
			return nil, false
		}
		if !slices.Contains(ev.Changed, unit) {
			continue
		}
		seen = true
		if len(ev.FieldWrites[unit]) == 0 {
			return nil, false
		}
		for _, field := range ev.FieldWrites[unit] {
			disputed[field] = true
		}
	}
	return disputed, seen
}

type pageForward struct {
	forwardFace
	result json.RawMessage
}

// Only independent face writes can change their baseline. Keep every
// mask-read, approval and structural dependency frozen. A sample only
// reports a fixed color and never feeds the write.
func (j *pageJob) mergeTarget() (string, string) {
	if j.Approval != "" || j.ApprovalID != "" {
		return "", ""
	}
	if j.Kind == "paint_image" {
		var in paintInput
		if json.Unmarshal(j.Input, &in) == nil {
			return in.Layer, "image"
		}
	}
	if j.Kind != "edit_image_doc" {
		return "", ""
	}
	var in pageEditInput
	if json.Unmarshal(j.Input, &in) != nil || in.Repaint != nil {
		return "", ""
	}
	var id, face string
	for _, raw := range slices.Concat(in.History, in.Operations) {
		var o pageOp
		if json.Unmarshal(raw, &o) != nil {
			return "", ""
		}
		switch o.Op {
		case "select", "set_context", "sample":
		case "brush", "burn", "dodge", "erase", "fill", "gradient", "invert":
			if id != "" {
				return "", ""
			}
			id, face = o.ID, o.Face
			if face == "" {
				face = "image"
			}
		default:
			return "", ""
		}
	}
	return id, face
}
func (j *pageJob) canMerge(units []string) bool {
	if len(units) != 1 {
		return false
	}
	id, face := j.mergeTarget()
	return id != "" && units[0] == faceUnit(id, face)
}

func (u TileUploads) preparePageForward(ctx context.Context, scope store.AccountScope, a *PageAttempt, raw json.RawMessage) (*pageForward, error) {
	j := &a.job
	id, face := j.mergeTarget()
	if id == "" {
		return nil, nil
	}
	var edit pageEditResult
	var paint []paintedLayer
	var op pageCandidate
	if j.Kind == "paint_image" {
		var err error
		paint, err = paintResult(raw, id)
		if err != nil {
			return nil, err
		}
		op.Root = &paint[0].Root
	} else if decodeFields(raw, &edit) != nil || len(edit.Ops) != 1 || !pagePixels(edit.Ops[0], id, face) || json.Unmarshal(edit.Ops[0], &op) != nil {
		return nil, nil
	}
	var staged *pageForward
	err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if e := tx.RequireCreativeMediaRead(ctx); e != nil {
			return e
		}
		if e := a.check(ctx, tx); e != nil {
			return e
		}
		cur, e := creativedocument.LockCurrentInTx(ctx, tx, j.DocumentID, TypeKey)
		if e != nil {
			return e
		}
		units, _, e := (agentBatch{Touched: j.Touched}).conflicts(ctx, tx, j.Base, cur, j.Sequence)
		if e != nil || !j.canMerge(units) {
			return e
		}
		staged = &pageForward{}
		return staged.freeze(ctx, tx, j.Base, cur, j.Sequence, id, face, *op.Root)
	})
	if err != nil || staged == nil {
		return nil, err
	}
	root, err := staged.stage(ctx, scope, u)
	if err != nil {
		return nil, err
	}
	*op.Root = root
	if paint != nil {
		staged.result, err = json.Marshal(map[string]any{"layers": paint})
	} else {
		staged.result, err = mergedEditResult(ctx, scope, edit, op)
	}
	return staged, err
}

func mergedEditResult(ctx context.Context, scope store.AccountScope, edit pageEditResult, op pageCandidate) (json.RawMessage, error) {
	fields := map[string]any{"op": op.Op, "id": op.ID, "manifest_root_id": *op.Root}
	if op.Bounds != nil {
		box := Bounds{}
		if *op.Root != "" {
			m, err := ReadManifests(ctx, scope, []string{*op.Root})
			if err != nil {
				return nil, err
			}
			box = m[*op.Root].Bounds
		}
		fields["pixel_bounds"] = box
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	edit.Ops[0] = data
	return json.Marshal(edit)
}
