package creativeimagedoc

import (
	"context"
	"maps"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Recover only the delta of the recorded action. Both endpoints have to own
// their exact images. Keeping an ID never restores permission to see its bytes.
func materialAt(ctx context.Context, tx materialReader, cur creativedocument.Current) (Materials, error) {
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	return readMaterials(ctx, tx, cur, d)
}

func applyMaterialDelta(dst, before, after Materials, ids []string) error {
	if len(ids) == 0 || !slices.Equal(compareEntries(before, after), ids) {
		return ErrResolutionStale
	}
	for _, id := range ids {
		if !sameMaterial(dst[id], before[id]) {
			return ErrResolutionStale
		}
		if v, ok := after[id]; ok {
			dst[id] = v
		} else {
			delete(dst, id)
		}
	}
	return nil
}

func reverseMaterialAction(ctx context.Context, tx store.TxAccountScope, doc string, at int64, forward bool, ms Materials, ids []string) error {
	read := func(rev int64) (Materials, error) {
		cur, err := creativedocument.ReadAtInTx(ctx, tx, doc, TypeKey, rev)
		if err != nil {
			return nil, err
		}
		return materialAt(ctx, tx, cur)
	}
	a, err := read(at - 1)
	if err != nil {
		return err
	}
	b, err := read(at)
	if err != nil {
		return err
	}
	if forward {
		return applyMaterialDelta(ms, a, b, ids)
	}
	return applyMaterialDelta(ms, b, a, ids)
}

// restore_units without a history source is an explicit directory restore.
// A personal undo can cross the original absent -> present boundary, but
// always keeps an empty, revisioned directory after undoing the first add.
func restoreMaterials(ctx context.Context, tx store.TxAccountScope, old, cur creativedocument.Current) (creativedocument.Snapshot, creativedocument.Changes, error) {
	var s creativedocument.Snapshot
	var changes creativedocument.Changes
	d, err := decodeState(cur.Content.Payload)
	if err != nil {
		return s, changes, err
	}
	if d.Composition == nil {
		return s, changes, ErrResolutionStale
	}
	ms, err := readMaterials(ctx, tx, cur, d)
	if err != nil {
		return s, changes, err
	}
	if cur.HistorySourceRevision == 0 {
		if old.UnitRevs[MaterialUnit] == 0 {
			return s, changes, creativeops.ErrValidation
		}
		ms, err = materialAt(ctx, tx, old)
	} else {
		err = undoMaterial(ctx, tx, old, cur, ms)
	}
	if err != nil {
		return s, changes, err
	}
	s, err = saveMaterials(ctx, tx, cur.Document.ID, d, ms)
	changes.Changed = []string{MaterialUnit}
	return s, changes, err
}

func undoMaterial(ctx context.Context, tx store.TxAccountScope, old, cur creativedocument.Current, ms Materials) error {
	src := cur.HistorySourceRevision
	if src != old.Revision+1 {
		return ErrResolutionStale
	}
	evs, err := tx.ImageEvents(ctx, cur.Document.ID, src, historyLimit+1)
	if err != nil {
		return err
	}
	if len(evs) == 0 || len(evs) >= historyLimit {
		return ErrResolutionStale
	}
	e := evs[len(evs)-1]
	if e.Revision != src || e.Actor != "photographer" || e.DecisionRun != "" || e.ID == "" ||
		!slices.Equal(e.Changed, []string{MaterialUnit}) || len(e.Removed) != 0 {
		return ErrResolutionStale
	}
	return reverseMaterialAction(ctx, tx, cur.Document.ID, src, false, ms, e.FieldWrites[MaterialUnit])
}

// Unlike a sampled pixel, an image in the directory is unaffected by later
// brush strokes. For a verified local undo/redo pair, the endpoints have
// already been compared entry by entry under the head lock.
func guardMaterialUndo(events []store.ImageEventRow, paired map[string]bool) error {
	src, last := events[0], events[len(events)-1]
	ids := src.FieldWrites[MaterialUnit]
	if len(ids) == 0 || !slices.Equal(ids, last.FieldWrites[MaterialUnit]) || !slices.Equal(last.Changed, []string{MaterialUnit}) {
		return ErrResolutionStale
	}
	for _, e := range events[1 : len(events)-1] {
		if paired[e.ID] {
			continue
		}
		if slices.Contains(e.Removed, MaterialUnit) || slices.Contains(e.Changed, "*") || slices.Contains(hardReads(e), MaterialUnit) {
			return ErrResolutionStale
		}
		if slices.Contains(e.Changed, MaterialUnit) {
			touched := e.FieldWrites[MaterialUnit]
			if len(touched) == 0 || slices.ContainsFunc(ids, func(id string) bool { return slices.Contains(touched, id) }) {
				return ErrResolutionStale
			}
		}
	}
	return nil
}

func (p *runPlan) inverseMaterials(ctx context.Context, tx store.TxAccountScope, r *decisionImage, selected []*RunEntry, forward bool) error {
	var orig, ms Materials
	for _, e := range selected {
		if !slices.Contains(e.Units, MaterialUnit) {
			continue
		}
		if len(e.Units) != 1 {
			return ErrResolutionStale
		}
		if ms == nil {
			var err error
			orig, err = materialAt(ctx, tx, p.head)
			if err != nil {
				return err
			}
			ms = maps.Clone(orig)
		}
		if err := reverseMaterialAction(ctx, tx, p.DocumentID, e.event.Revision, forward, ms, e.event.FieldWrites[MaterialUnit]); err != nil {
			return err
		}
	}
	if len(compareEntries(ms, orig)) != 0 {
		r.materials = ms
		r.touched = append(r.touched, MaterialUnit)
		r.changes.Changed = append(r.changes.Changed, MaterialUnit)
	}
	return nil
}

// Only reachable for the locked, server-planned run decision. Each new
// reference above came from an action's own retained revision, not a request.
func (r decisionImage) restoreDirectory(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, retain creativedocument.Retain) (creativedocument.Snapshot, error) {
	s, err := saveMaterials(ctx, tx, cur.Document.ID, r.image, r.materials)
	if err != nil {
		return s, err
	}
	for _, id := range s.Refs {
		if !slices.Contains(cur.Refs, id) {
			if err = retain(creativecontent.Revision{ID: id}); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

func (imageType) AfterRestore(ctx context.Context, tx store.TxAccountScope, old creativedocument.Current, s creativedocument.Snapshot, _ int64) (creativedocument.Snapshot, error) {
	_, err := materialAt(ctx, tx, old)
	return s, err
}
