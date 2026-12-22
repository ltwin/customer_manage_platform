package creativeimagedoc

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Walk the full intervening timeline. Restores, unknown writes, reads
// and same-value strokes matter even if the final bytes equal the baseline.
func (p *runPlan) checkDependencies(head DocumentState) {
	var paint, sampled *RunBlock
	foreign, later := newDependencyIndex(), newDependencyIndex()
	reads := map[string]*RunBlock{}
	entries := map[string]*RunEntry{}
	for i := range p.Entries {
		entries[p.Entries[i].event.ID] = &p.Entries[i]
	}
	for i := len(p.events) - 1; i >= 0; i-- {
		ev := p.events[i]
		// A reviewed change is the new source for its own entry and
		// an outside write for siblings. Ordinary inverse batches are
		// already accounted for by the active/reverted entry ordering.
		reviewed := ev.DecisionRun == p.RunID && ev.ResolutionID != "" && ev.ID != ""
		if ev.DecisionRun == p.RunID && !reviewed {
			continue
		}
		b := &RunBlock{"changed_by_others", decimal(ev.Revision), ev.Actor}
		if ev.Kind == "restore" || slices.Contains(ev.Changed, "*") {
			b.Reason = "restored_whole"
			foreign.mark("*", nil, b)
		}
		if ev.Sampled {
			sampled = b
		}
		if ev.Kind == "unknown" || (ev.Kind == "protection" && ev.Layer == "") {
			foreign.mark("*", nil, b)
		}
		if reviewed || ev.Run == p.RunID && ev.Actor == "agent" {
			if e := entries[ev.ID]; e != nil {
				e.checkDependencies(head, foreign, later, reads)
				e.applyPaintBarrier(paint, sampled)
			}
			if !reviewed {
				continue
			}
		}
		if paints(ev.Changed) || ev.Layer != "" {
			paint = b
		}
		foreign.includeEvent(ev, reads, b)
	}
	p.finishDependencies()
}

// Older property writes may lack field-level evidence.
func (e *RunEntry) applyPaintBarrier(paint, sampled *RunBlock) {
	// A sampled composite may depend on every layer, never on a
	// separately identified directory-only operation.
	directoryOnly := slices.Equal(e.Units, []string{MaterialUnit}) && len(e.event.FieldWrites[MaterialUnit]) > 0
	// A later write in this run can itself be selected for undo, but the
	// intervening photographer's sample cannot be undone with the batch.
	if sampled != nil && !directoryOnly && (e.Blocked == nil || e.Blocked.Reason == "later_action") {
		e.Blocked = sampled
	}
	if paint != nil && e.Blocked == nil && len(e.Units) == 1 && len(e.event.FieldWrites) == 0 && slices.Contains(e.event.Operations, "update_layers") {
		e.Blocked = paint
	}
}

func (p *runPlan) finishDependencies() {
	earlier := newDependencyIndex()
	var active []*RunEntry
	safe := !p.Truncated
	for i := range p.Entries {
		e := &p.Entries[i]
		if p.Truncated {
			e.Blocked = &RunBlock{"history_gap", e.Revision, "system"}
		}
		if e.reverted {
			if e.Blocked == nil {
				e.Blocked = earlier.blockWrite(e)
			}
			earlier.markEntry(e, &RunBlock{"later_action", e.Revision, "agent"})
		} else {
			active = append(active, e)
			if e.Blocked != nil && e.Blocked.Reason != "later_action" {
				safe = false
				if e.Status != "kept" {
					e.Status = "conflict"
				}
			}
		}
		if e.Blocked == nil {
			e.Restore = p.restore([]*RunEntry{e})
		}
	}
	if safe {
		p.UndoAll = p.restore(active)
	}
}

func (d dependencyIndex) includeEvent(ev store.ImageEventRow, reads map[string]*RunBlock, b *RunBlock) {
	if ev.Layer != "" {
		face := "pixels"
		if ev.Face == "mask" {
			face = "mask"
		}
		d.mark("layer:"+ev.Layer+":"+face, nil, b)
	}
	for _, unit := range slices.Concat(ev.Changed, ev.Removed) {
		d.mark(unit, ev.FieldWrites[unit], b)
	}
	for _, unit := range hardReads(ev) {
		reads[unit] = b
	}
}

func (e *RunEntry) checkDependencies(head DocumentState, foreign, later dependencyIndex, reads map[string]*RunBlock) {
	ev := e.event

	e.Blocked = foreign.blockFor(e, head, reads)
	if ev.Revision <= 1 || len(e.Units) == 0 || slices.Contains(e.Units, "*") || ev.Kind == "unknown" {
		e.Blocked = &RunBlock{"hierarchy_not_restorable", e.Revision, "agent"}
	}
	if e.Blocked == nil {
		e.Blocked = later.blockWrite(e)
	}
	if !e.reverted {
		later.markEntry(e, &RunBlock{"later_action", e.Revision, "agent"})
	}
}

func (p *runPlan) selectEntries(keys []string, action string) ([]*RunEntry, error) {
	if p.Truncated || len(keys) == 0 {
		return nil, ErrResolutionStale
	}
	wanted := map[string]bool{}
	for _, key := range keys {
		if key == "" || wanted[key] {
			return nil, creativeops.ErrValidation
		}
		wanted[key] = true
	}
	var selected []*RunEntry
	// Removing a newer action and reapplying an earlier one are duals.
	// Unselected writes remain as barriers, including those in the same run.
	barriers := newDependencyIndex()
	forward := action == "reapply"
	for i := range p.Entries {
		idx := i
		if !forward {
			idx = len(p.Entries) - i - 1
		}
		e := &p.Entries[idx]
		if e.Status == "pending" {
			continue
		}
		if !wanted[e.Key] {
			if e.reverted == forward {
				barriers.markEntry(e, &RunBlock{"later_action", e.Revision, "agent"})
			}
			continue
		}
		if e.reverted != forward {
			return nil, ErrResolutionStale
		}
		if action != "keep" {
			if e.Blocked != nil && (e.Blocked.Reason != "later_action" || !wantedKeyAtRevision(p, wanted, e.Blocked.Revision)) {
				return nil, ErrResolutionStale
			}
			if barriers.blockWrite(e) != nil {
				return nil, ErrResolutionStale
			}
		}
		selected = append(selected, e)
	}
	if len(selected) != len(keys) {
		return nil, ErrResolutionStale
	}
	return selected, nil
}

func wantedKeyAtRevision(p *runPlan, wanted map[string]bool, rev string) bool {
	i, found := slices.BinarySearchFunc(p.Entries[:len(p.Entries)-p.Pending], rev, func(e RunEntry, r string) int {
		if len(e.Revision) != len(r) {
			return len(e.Revision) - len(r)
		}
		return strings.Compare(e.Revision, r)
	})
	return found && wanted[p.Entries[i].Key]
}

type decisionImage struct {
	materials Materials
	doc       string
	at        int64
	image     DocumentState
	title     string
	touched   []string
	changes   creativedocument.Changes
}
type decisionKey struct{}

func (e *RunEntry) source(ctx context.Context, head DocumentState, forward bool, read func(int64) (creativedocument.Current, error)) (creativedocument.Current, error) {
	baseRev, rev := e.event.Revision, e.event.Revision-1
	if forward != (e.event.Kind == "revert" && e.event.ID != e.Key) {
		baseRev, rev = rev, baseRev
	}
	src, err := read(rev)
	if err != nil {
		return src, err
	}
	if err = (imageType{}).CheckReader(ctx, src.Content.Payload); err != nil || len(e.event.FieldWrites) == 0 {
		return src, err
	}
	base, err := read(baseRev)
	if err != nil {
		return src, err
	}
	if err = (imageType{}).CheckReader(ctx, base.Content.Payload); err != nil {
		return src, err
	}
	err = mergeSourceFields(&src, base, head, e.event.FieldWrites)
	return src, err
}

// Restore only the recorded fields or exact units, retaining unrelated
// intervening writes. Pixel conflicts cannot use a whole-face shortcut.
func (p *runPlan) simulate(ctx context.Context, selected []*RunEntry, forward bool, read func(int64) (creativedocument.Current, error)) (decisionImage, error) {
	cur := p.head
	image, err := decodeState(cur.Content.Payload)
	r := decisionImage{doc: p.DocumentID, at: cur.Revision, image: image, title: cur.Title}
	if err != nil {
		return r, err
	}
	initial := image.units()
	var originX, originY int
	for _, e := range selected {
		if slices.Equal(e.Units, []string{MaterialUnit}) {
			continue
		}
		src, err := e.source(ctx, r.image, forward, read)
		if err != nil {
			return r, err
		}
		units := slices.DeleteFunc(slices.Clone(e.Units), func(u string) bool { return u == "meta" })
		if slices.Contains(e.Units, "meta") {
			r.title = src.Title
		}
		if len(units) == 0 {
			continue
		}
		resize := slices.Contains(e.event.Operations, "resize_canvas") && slices.Contains(units, "canvas")
		next, _, diff, err := restoreImageUnits(src, cur, units, resize)
		if err != nil {
			return r, ErrResolutionStale
		}
		for _, u := range slices.Concat(diff.Changed, diff.Removed) {
			if !slices.Contains(units, u) {
				return r, ErrResolutionStale
			}
		}
		if resize {
			dx, dy, valid := originTranslation(r.image.Layers, next)
			if !valid {
				return r, ErrResolutionStale
			}
			originX += dx
			originY += dy
		}
		snapshot, err := next.snapshot()
		if err != nil {
			return r, ErrResolutionStale
		}
		cur.Content.Payload = snapshot.Payload
		r.image = next
	}
	r.touched, r.changes = unitDiff(initial, r.image.units())
	if (originX != 0 || originY != 0) && !slices.Contains(r.touched, "canvas") {
		r.touched = append(r.touched, "canvas")
		r.changes.Changed = append(r.changes.Changed, "canvas")
	}
	if addsMaskedAdjustment(initial, r.image.units()) && !slices.Contains(r.touched, "canvas") {
		r.touched = append(r.touched, "canvas")
	}
	return r, nil
}

type decisionInput struct {
	DocumentID string               `json:"document_id"`
	RunID      string               `json:"run_id"`
	PlanID     string               `json:"plan_id"`
	At         creativeops.Revision `json:"at_revision"`
	Seq        string               `json:"event_seq"`
	Scope      string               `json:"scope"`
	Action     string               `json:"action"`
	Keys       []string             `json:"keys"`
	agent      string
}

func DecideRun(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	return prepareCommand(ctx, scope, c, "image_document.run_decision", "manual_write", func(tx store.TxAccountScope, in decisionInput) (creativeops.Outcome, error) {
		if in.Keys == nil || len(in.Keys) > historyLimit || in.RunID == "" || in.At < 1 || in.Seq == "" || in.PlanID == "" ||
			(in.Scope != "run" && in.Scope != "entries") || !slices.Contains([]string{"keep", "seal", "revert", "reapply"}, in.Action) ||
			in.Action == "seal" && (in.Scope != "run" || len(in.Keys) != 0) {
			return creativeops.Outcome{}, creativeops.ErrValidation
		}
		cur, err := lockRun(ctx, tx, in.DocumentID, in.RunID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		p, err := projectRun(ctx, tx, cur, in.RunID)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if p.PlanID != in.PlanID || p.Seq != in.Seq || p.Current != decimal(int64(in.At)) {
			return creativeops.Outcome{}, ErrResolutionStale
		}
		return p.decide(ctx, tx, c.OperationID, in)
	})
}

func (p *runPlan) decide(ctx context.Context, tx store.TxAccountScope, op string, in decisionInput) (creativeops.Outcome, error) {
	whole := in.Scope == "run"
	seal := whole && (in.Action == "revert" || in.Action == "seal")
	var selected []*RunEntry
	var err error
	if len(in.Keys) == 0 {
		if !seal || p.Sealed || in.Action != "seal" && (p.Truncated || len(p.keys(false)) != 0 || p.Pending == 0) {
			return creativeops.Outcome{}, ErrResolutionStale
		}
	} else {
		selected, err = p.selectEntries(in.Keys, in.Action)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		if whole && len(selected) != len(p.keys(in.Action == "reapply")) {
			return creativeops.Outcome{}, ErrResolutionStale
		}
	}
	revoked := int64(0)
	if seal || in.Action == "revert" {
		units := []string{"*"}
		for _, e := range selected {
			units = append(units, e.Units...)
		}
		revoked, err = tx.Update(ctx, "creative_image_run_steps", "state='revoked'", "document_id=$2 AND run_id=$3 AND state='pending' AND ($4 OR dependencies && $5::text[])", p.DocumentID, p.RunID, seal, units)
		if err != nil {
			return creativeops.Outcome{}, err
		}
	}
	rev := p.head.Revision
	seq, err := tx.ImageEventHead(ctx, p.DocumentID)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	seq++
	if len(selected) > 0 && in.Action != "keep" {
		rev, err = p.writeInverse(ctx, tx, selected, in.Action == "reapply", in.agent)
		if err != nil {
			return creativeops.Outcome{}, err
		}
	}
	err = p.recordDecision(ctx, tx, op, in, rev, seq)
	if err != nil {
		return creativeops.Outcome{}, err
	}
	state := map[string]string{"revert": "reverted", "reapply": "reapplied", "keep": "kept", "seal": "sealed"}[in.Action]
	if seal && len(selected) == 0 {
		state = "sealed"
	}
	if seal {
		revoked = int64(p.Pending)
	}
	return cmdOutcome(map[string]any{"state": state, "revision": decimal(rev), "event_seq": decimal(seq), "pending_count": p.Pending - int(revoked)})
}

func (p *runPlan) recordDecision(ctx context.Context, tx store.TxAccountScope, op string, in decisionInput, rev, seq int64) error {
	var err error
	// Enrich the just-created event in the same transaction, or allocate a
	// decision-only event for a keep, a seal, or a zero net effect.
	if rev == p.head.Revision {
		err = tx.Insert(ctx, "creative_image_collaboration_events", []string{"document_id", "revision", "seq", "kind", "operation_id", "decision_run_id", "decision_scope", "target_action_ids"}, p.DocumentID, rev, seq, in.Action, op, p.RunID, in.Scope, in.Keys)
		if err == nil && in.agent != "" {
			_, err = tx.Update(ctx, "creative_image_collaboration_events", "decision_actor_run_id=$4", "document_id=$2 AND seq=$3", p.DocumentID, seq, in.agent)
		}
		if err == nil {
			err = tx.NotifyImageChange(ctx, p.DocumentID)
		}
	} else {
		var n int64
		n, err = tx.Update(ctx, "creative_image_collaboration_events", "kind=$2,operation_id=$3,decision_run_id=$4,decision_scope=$5,target_action_ids=$6", "document_id=$7 AND seq=$8 AND revision=$9 AND operation_id IS NULL", in.Action, op, p.RunID, in.Scope, in.Keys, p.DocumentID, seq, rev)
		if err == nil && n != 1 {
			err = ErrResolutionStale
		}
	}
	return err
}

func (p *runPlan) writeInverse(ctx context.Context, tx store.TxAccountScope, selected []*RunEntry, forward bool, agent string) (int64, error) {
	r, err := p.simulate(ctx, selected, forward, func(rev int64) (creativedocument.Current, error) {
		return creativedocument.ReadAtInTx(ctx, tx, p.DocumentID, TypeKey, rev)
	})
	if err != nil {
		return 0, err
	}
	if err = p.inverseMaterials(ctx, tx, &r, selected, forward); err != nil {
		return 0, err
	}
	var ops []map[string]string
	if r.title != p.head.Title {
		ops = append(ops, map[string]string{"op": "rename", "title": r.title})
	}
	if len(r.changes.Changed)+len(r.changes.Removed) > 0 {
		ops = append(ops, map[string]string{"op": "apply_run_decision"})
	}
	if len(ops) == 0 {
		return p.head.Revision, nil
	}
	expected := p.restore(selected).Expected
	for _, unit := range r.touched {
		if rev, ok := p.head.UnitRevs[unit]; ok {
			v := decimal(rev)
			expected[unit] = &v
		}
	}
	raw, err := json.Marshal(map[string]any{"document_id": p.DocumentID, "expected": expected, "operations": ops})
	if err != nil {
		return 0, err
	}
	actor := creativedocument.Photographer
	if agent != "" {
		actor = creativedocument.Actor{Kind: "agent", RunID: &agent}
	}
	result, err := creativedocument.CommandInTx(context.WithValue(ctx, decisionKey{}, r), tx, actor, raw)
	return int64(result.Revision), err
}
