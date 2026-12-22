package creativeimagedoc

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const historyLimit = 5000
const runPageSize = 100

type runReader interface {
	creativedocument.PageReader
	AccountID() string
	QueryRow(context.Context, string, string, string, ...any) store.Row
	Exists(context.Context, string, string, ...any) (bool, error)
	ImageEvents(context.Context, string, int64, int) ([]store.ImageEventRow, error)
}

type RunChangesPage struct {
	TypeKey    string         `json:"type_key"`
	RunID      string         `json:"run_id"`
	DocumentID string         `json:"document_id"`
	Revisions  []string       `json:"revisions"`
	Current    string         `json:"current_revision"`
	Before     *string        `json:"before_revision"`
	Seq        string         `json:"event_seq"`
	PlanID     string         `json:"plan_id"`
	Pending    int            `json:"pending_count"`
	Truncated  bool           `json:"truncated"`
	Sealed     bool           `json:"sealed"`
	Entries    []RunEntry     `json:"entries"`
	UndoAll    *RunRestore    `json:"undo_all"`
	Next       string         `json:"next_cursor,omitempty"`
	Preview    *DocumentState `json:"preview,omitempty"`
}
type RunEntry struct {
	Key         string            `json:"key"`
	Target      map[string]string `json:"target"`
	Name        string            `json:"name"`
	Change      string            `json:"change"`
	Status      string            `json:"status"`
	Revision    string            `json:"revision,omitempty"`
	DecisionSeq string            `json:"decision_seq,omitempty"`
	ActionIDs   []string          `json:"action_ids,omitempty"`
	Units       []string          `json:"units"`
	Restore     *RunRestore       `json:"restore"`
	Blocked     *RunBlock         `json:"blocked"`
	event       store.ImageEventRow
	reverted    bool
}
type RunBlock struct {
	Reason   string `json:"reason"`
	Revision string `json:"revision"`
	Actor    string `json:"actor_kind"`
}
type RunRestore struct {
	Keys     []string           `json:"keys"`
	At       string             `json:"at_revision"`
	Expected map[string]*string `json:"expected"`
}
type runPlan struct {
	RunChangesPage
	head   creativedocument.Current
	events []store.ImageEventRow
}

func decimal(n int64) string { return strconv.FormatInt(n, 10) }
func digest(parts ...any) string {
	raw, _ := json.Marshal(parts)
	sum := sha256.Sum256(raw)
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func RunChanges(ctx context.Context, scope store.AccountScope, doc, run, cursor, preview, planID string) (RunChangesPage, error) {
	var out RunChangesPage
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		cur, err := creativedocument.ReadAtInSnapshot(ctx, tx, doc, TypeKey, 0)
		if err != nil {
			return err
		}
		if _, _, err = runNode(ctx, tx, doc, run); err != nil {
			return err
		}
		p, err := projectRun(ctx, tx, cur, run)
		if err != nil {
			return err
		}
		if preview != "" {
			if p.PlanID != planID || cursor != "" {
				return ErrResolutionStale
			}
			keys := []string{preview}
			if preview == "all" {
				keys = p.keys(false)
			}
			selected, err := p.selectEntries(keys, "revert")
			if err != nil {
				return err
			}
			result, err := p.simulate(ctx, selected, false, func(rev int64) (creativedocument.Current, error) {
				return creativedocument.ReadAtInSnapshot(ctx, tx, doc, TypeKey, rev)
			})
			if err != nil {
				return err
			}
			if err = result.image.checkReader(ctx); err != nil {
				return err
			}
			result.image.Composition = nil // Storage roots are never a public composition.
			p.Preview = &result.image
		}
		out, err = p.page(cursor)
		return err
	})
	return out, err
}

func (p *runPlan) page(cursor string) (RunChangesPage, error) {
	out := p.RunChangesPage
	start := 0
	if cursor != "" {
		for start = runPageSize; start < len(out.Entries); start += runPageSize {
			if cursor == digest(p.PlanID, start) {
				break
			}
		}
		if start >= len(out.Entries) {
			return RunChangesPage{}, ErrResolutionStale
		}
	}
	end := min(start+runPageSize, len(out.Entries))
	if end < len(out.Entries) {
		out.Next = digest(p.PlanID, end)
	}
	out.Entries = out.Entries[start:end]
	return out, nil
}

func projectRun(ctx context.Context, tx runReader, cur creativedocument.Current, run string) (*runPlan, error) {
	if cur.Document.TrashedAt != nil {
		return nil, creativedocument.ErrTrashed
	}
	image, err := decodeState(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	if err = image.checkReader(ctx); err != nil {
		return nil, err
	}
	doc := cur.Document.ID
	p := &runPlan{head: cur, RunChangesPage: RunChangesPage{TypeKey: TypeKey, DocumentID: doc, RunID: run, Revisions: []string{}, Entries: []RunEntry{}, Current: decimal(cur.Revision)}}
	p.Sealed, err = isSealed(ctx, tx, doc, run)
	if err != nil {
		return nil, err
	}
	revs, err := creativedocument.RunRevisions(ctx, tx, doc, run, historyLimit+1)
	if err != nil {
		return nil, err
	}
	first := cur.Revision
	if len(revs) > 0 {
		first = revs[0]
		if first > 1 {
			v := decimal(first - 1)
			p.Before = &v
		}
		if len(revs) > historyLimit {
			p.Truncated = true
			revs = revs[:historyLimit]
		}
	}
	p.events, err = tx.ImageEvents(ctx, doc, first, historyLimit+1)
	if err != nil {
		return nil, err
	}
	seq := int64(0)
	if len(p.events) > 0 {
		seq = p.events[0].Seq
	}
	p.Seq = decimal(seq)
	if len(p.events) > historyLimit {
		p.Truncated = true
		p.events = p.events[:historyLimit]
	}
	slices.Reverse(p.events)
	// Refuse an inverse when even one intervening edit or protection
	// event is missing. A baseline before the first attributed write is OK.
	if len(revs) > 0 {
		next := first
		for i, e := range p.events {
			if i > 0 && p.events[i-1].Seq+1 != e.Seq {
				p.Truncated = true
			}
			if e.ID != "" {
				if e.Revision != next {
					p.Truncated = true
				}
				next++
			}
		}
		if next != cur.Revision+1 {
			p.Truncated = true
		}
	}
	p.projectEntries(image, revs)
	if err = p.pending(ctx, tx, image); err != nil {
		return nil, err
	}
	p.PlanID = "plan_" + digest(tx.AccountID(), doc, run, p.Current, p.Seq, p.Sealed, p.Truncated, p.Entries[len(p.Entries)-p.Pending:])
	return p, nil
}

func (p *runPlan) pending(ctx context.Context, tx runReader, image DocumentState) error {
	rows, err := tx.QueryPage(ctx, "creative_image_run_steps", "step_id,dependencies", "document_id=$2 AND run_id=$3 AND state='pending'", []store.OrderBy{{Column: "step_id"}}, historyLimit+1, 0, p.DocumentID, p.RunID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var units []string
		if err = rows.Scan(&id, &units); err != nil {
			return err
		}
		e := RunEntry{Key: "pending_" + id, Units: units, Change: "modified", Status: "pending"}
		e.label(image)
		p.Entries = append(p.Entries, e)
		p.Pending++
		if p.Pending > historyLimit {
			p.Truncated = true
		}
	}
	return rows.Err()
}

func (e *RunEntry) label(image DocumentState) {
	for _, unit := range e.Units {
		if !strings.HasPrefix(unit, "layer:") {
			continue
		}
		id := strings.Split(unit, ":")[1]
		e.Target = map[string]string{"kind": "layer", "layer_id": id}
		e.Name = "图层"
		if l, err := image.find(id); err == nil {
			e.Name = l.Name
		}
		return
	}
	unit := "layers"
	switch {
	case slices.Contains(e.Units, MaterialUnit):
		unit = MaterialUnit
	case slices.Contains(e.Units, "canvas"):
		unit = "canvas"
	case slices.Contains(e.Units, "meta"):
		unit = "meta"
	}
	e.Target = map[string]string{"kind": "unit", "unit": unit}
	e.Name = map[string]string{MaterialUnit: "工程素材", "meta": "文档名称", "layers": "图层结构", "canvas": "画幅"}[unit]
}

func (p *runPlan) projectEntries(image DocumentState, revs []int64) {
	decisions := map[string]store.ImageEventRow{}
	reviewed := map[string]store.ImageEventRow{}
	originals := map[int64]store.ImageEventRow{}
	for _, e := range p.events {
		if e.DecisionRun == p.RunID {
			for _, id := range e.Targets {
				decisions[id] = e
				// A reviewed merge is a new, possibly partial delta. Keep
				// its endpoints through subsequent ordinary toggles and
				// status-only decisions, while retaining the public key.
				if e.ResolutionID != "" && e.ID != "" && len(e.Targets) == 1 && (e.Kind == "revert" || e.Kind == "reapply") {
					reviewed[id] = e
				}
			}
		} else if e.Run == p.RunID && e.Actor == "agent" {
			originals[e.Revision] = e
		}
	}
	for _, rev := range revs {
		p.Revisions = append(p.Revisions, decimal(rev))
		e, ok := originals[rev]
		if !ok {
			p.Truncated = true
			e = store.ImageEventRow{ID: fmt.Sprintf("missing_%d", rev), Revision: rev, Actor: "agent", Changed: []string{"*"}}
		}
		entry := RunEntry{Key: e.ID, Revision: decimal(rev), ActionIDs: []string{e.ID}, Change: "modified", Status: "applied", Units: slices.Concat(e.Changed, e.Removed), event: e}
		if slices.Contains(e.Operations, "add_layers") || slices.Contains(e.Operations, "duplicate_layers") {
			entry.Change = "added"
		} else if slices.Contains(e.Operations, "remove_layers") {
			entry.Change = "removed"
		}
		if delta, ok := reviewed[e.ID]; ok {
			if len(delta.Changed) != 1 || len(delta.Removed) != 0 || !slices.Equal(delta.Changed, entry.Units) {
				p.Truncated = true
			} else {
				delta.HardReads = slices.Concat(hardReads(e), hardReads(delta))
				delta.Checked = slices.Concat(e.Checked, delta.Checked)
				delta.Operations = e.Operations
				entry.event = delta
			}
		}
		entry.label(image)
		if decision, ok := decisions[e.ID]; ok {
			entry.DecisionSeq = decimal(decision.Seq)
			entry.reverted = decision.Kind == "revert"
			entry.Status = map[string]string{"revert": "reverted", "keep": "kept", "reapply": "reapplied"}[decision.Kind]
		}
		p.Entries = append(p.Entries, entry)
	}
	p.checkDependencies(image)
}

func (p *runPlan) restore(entries []*RunEntry) *RunRestore {
	if len(entries) == 0 {
		return nil
	}
	r := &RunRestore{At: p.Current, Expected: map[string]*string{}}
	for _, e := range entries {
		r.Keys = append(r.Keys, e.Key)
		for _, u := range slices.Concat(e.Units, e.event.Checked) {
			var v *string
			if rev, ok := p.head.UnitRevs[u]; ok {
				value := decimal(rev)
				v = &value
			}
			r.Expected[u] = v
		}
	}
	return r
}
func (p *runPlan) keys(reverted bool) []string {
	keys := []string{}
	for i := range p.Entries {
		e := &p.Entries[i]
		if e.Status != "pending" && e.reverted == reverted {
			keys = append(keys, e.Key)
		}
	}
	return keys
}
