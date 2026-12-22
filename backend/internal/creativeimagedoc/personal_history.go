package creativeimagedoc

import (
	"context"
	"errors"
	"reflect"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A reversal reuses the normal command and its idempotency key. In the rare
// case of same-face coverage, roll back before reading any blob. Retry only
// after comparing the actual proposed delta, never the client's stroke bounds.
type historyProofKey struct{}
type historyCheck struct {
	seal    string
	merge   PixelMerge
	protect func(context.Context, Bounds, []byte) error
}

func (*historyCheck) Error() string { return "image history needs a pixel comparison" }

func (s TileUploads) Command(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	receipt, err := creativedocument.Command(ctx, scope, c)
	var check *historyCheck
	if !errors.As(err, &check) {
		return receipt, err
	}
	if s.Media == nil || s.Media.TileStorage() == nil {
		return creativeops.Receipt{}, ErrResolutionStale
	}
	// With Base == Head, the verified candidate equals Proposed exactly
	// when no protected pixel would be overwritten.
	if err = s.VerifyPixelCandidate(ctx, scope, check.merge, check.merge.Proposed, check.protect); err != nil {
		return creativeops.Receipt{}, err
	}
	return creativedocument.Command(context.WithValue(ctx, historyProofKey{}, check.seal), scope, c)
}

// The event for this command was just appended under the document lock.
// Its changed/removed units and those of the source are authoritative, even
// when the client coalesced several gestures in one published revision.
func guardPersonalHistory(ctx context.Context, tx store.TxAccountScope, doc string, rev int64, cmd *creativedocument.AppliedCommand, after DocumentState) error {
	if cmd == nil || cmd.HistorySourceRevision == 0 {
		return nil
	}
	events, err := tx.ImageEvents(ctx, doc, cmd.HistorySourceRevision, historyLimit+1)
	if err != nil {
		return err
	}
	if len(events) < 2 || len(events) > historyLimit {
		return ErrResolutionStale
	}
	slices.Reverse(events)
	src, write := events[0], events[len(events)-1]
	if src.Revision != cmd.HistorySourceRevision || src.Actor != "photographer" || src.ID == "" || src.Kind == "unknown" ||
		src.Kind == "restore" || write.Revision != rev || write.ID == "" || write.Actor != "photographer" {
		return ErrResolutionStale
	}
	restore := map[string]bool{}
	proofs, err := historyEvidence(events, restore)
	if err != nil {
		return err
	}
	if len(restore) > 0 {
		if err = verifyHistoryRelinks(ctx, tx, doc, src.Revision, rev-1, restore); err != nil {
			return err
		}
	}
	if len(proofs) > 0 {
		if err = guardHistoryPixels(ctx, tx, doc, cmd, after, write, proofs); err != nil {
			return err
		}
	}
	// Keep the link for adjacent history steps. An external write or
	// decision with matching bytes is not a reversal of an earlier gesture.
	n, err := tx.Update(ctx, "creative_image_collaboration_events", "target_action_ids=$2", "document_id=$3 AND seq=$4 AND action_id=$5", []string{src.ID}, doc, write.Seq, write.ID)
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrResolutionStale
	}
	return nil
}

// A linked reversal can neutralize the source it actually names in
// this interval. If a redo has meanwhile reversed that reversal, the
// original write is once again active. Independent protections never pair.
func historyRelinks(events []store.ImageEventRow) (map[string]bool, error) {
	positions := map[string]int{}
	for i, e := range events {
		if e.ID != "" {
			positions[e.ID] = i
		}
		if i == 0 {
			continue
		}
		prev := events[i-1]
		rev := prev.Revision
		if e.ID != "" {
			rev++
		}
		if e.Seq != prev.Seq+1 || e.Revision != rev || e.Kind == "restore" || e.Kind == "unknown" {
			return nil, ErrResolutionStale
		}
	}
	paired := map[string]bool{}
	for i := len(events) - 2; i > 0; i-- {
		e := events[i]
		if e.ID == "" || paired[e.ID] || e.Actor != "photographer" || e.DecisionRun != "" || e.ResolutionID != "" || len(e.Targets) != 1 {
			continue
		}
		if source, ok := positions[e.Targets[0]]; ok && source < i {
			paired[e.ID], paired[e.Targets[0]] = true, true
		}
	}
	return paired, nil
}

// An inverse link alone does not prove that a whole batch was undone.
// Compare the affected immutable unit values, including every result of
// an intervening hard read, before permitting a relink through the batch.
func verifyHistoryRelinks(ctx context.Context, tx store.TxAccountScope, doc string, source, head int64, restore map[string]bool) error {
	units := func(rev int64) (unitMap, error) {
		cur, err := creativedocument.ReadAtInTx(ctx, tx, doc, TypeKey, rev)
		if err != nil {
			return nil, err
		}
		d, err := reviewImage(ctx, cur)
		if err != nil {
			return nil, err
		}
		values := d.units()
		values["meta"] = cur.Title
		return values, nil
	}
	old, err := units(source)
	if err != nil {
		return err
	}
	now, err := units(head)
	if err != nil {
		return err
	}
	for unit := range restore {
		if !reflect.DeepEqual(old[unit], now[unit]) {
			return ErrResolutionStale
		}
	}
	return nil
}

func historyIntersects(e store.ImageEventRow, affected, dependencies map[string]bool) bool {
	if e.Sampled || e.Kind == "protection" && e.Layer == "" {
		return true
	}
	for _, u := range hardReads(e) {
		if u == "*" || affected[u] {
			return true
		}
	}
	for _, u := range slices.Concat(e.Changed, e.Removed) {
		if u == "*" || dependencies[u] || dependencies["*"] {
			return true
		}
	}
	return false
}

func historyEvidence(events []store.ImageEventRow, restore map[string]bool) ([]int64, error) {
	paired, err := historyRelinks(events)
	if err != nil {
		return nil, err
	}
	src, write := events[0], events[len(events)-1]
	if slices.Contains(src.Changed, MaterialUnit) || slices.Contains(write.Changed, MaterialUnit) {
		return nil, guardMaterialUndo(events, paired)
	}
	affected, dependencies := map[string]bool{}, map[string]bool{}
	for _, u := range slices.Concat(src.Changed, src.Removed) {
		dependencies[u] = true
	}
	for _, u := range slices.Concat(write.Changed, write.Removed) {
		if !dependencies[u] {
			return nil, ErrResolutionStale
		}
		affected[u] = true
	}
	for _, u := range hardReads(src) {
		dependencies[u] = true
	}
	proofs := []int64{}
	for _, e := range events[1 : len(events)-1] {
		if historyIntersects(e, affected, dependencies) {
			if !paired[e.ID] {
				return nil, ErrResolutionStale
			}
			// Partial reversals of the same coalesced source advance
			// one gesture at a time, so only require external pairs
			// to restore the full batch before traversing them.
			if !slices.Contains(e.Targets, src.ID) {
				for _, u := range slices.Concat(e.Changed, e.Removed) {
					restore[u] = true
				}
			}
			continue
		}
		if e.Layer != "" && affected[faceUnit(e.Layer, e.Face)] {
			proofs = append(proofs, e.Seq)
		}
	}
	return proofs, nil
}

func guardHistoryPixels(ctx context.Context, tx store.TxAccountScope, doc string, cmd *creativedocument.AppliedCommand, after DocumentState, write store.ImageEventRow, proofs []int64) error {
	if len(write.Changed) != 1 || len(write.Removed) > 0 {
		return ErrResolutionStale
	}
	id, suffix, _ := strings.Cut(strings.TrimPrefix(write.Changed[0], "layer:"), ":")
	face := map[string]string{"pixels": "image", "mask": "mask"}[suffix]
	if face == "" {
		return ErrResolutionStale
	}
	before, err := decodeState(cmd.Before)
	if err != nil {
		return err
	}
	old, err := before.find(id)
	if err != nil {
		return ErrResolutionStale
	}
	next, err := after.find(id)
	if err != nil {
		return ErrResolutionStale
	}
	p := reviewPlan{Doc: doc, Face: face, Evidence: proofs}
	if err = p.prepare(*old, *next, *old, write); err != nil {
		return err
	}
	raw, err := p.evidence(ctx, tx, after.Canvas)
	if err != nil {
		return err
	}
	for _, data := range raw {
		if len(data) == 1 {
			return ErrResolutionStale
		}
	}
	seal := digest(doc, write.Seq, write.Revision, cmd.HistorySourceRevision, write.Changed, p.Pixel, after.Canvas, raw)
	if previous, ok := ctx.Value(historyProofKey{}).(string); ok {
		if previous != seal {
			return ErrResolutionStale
		}
		return nil
	}
	return &historyCheck{seal, *p.Pixel, p.protect(after.Canvas, raw)}
}
