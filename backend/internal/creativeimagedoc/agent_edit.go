package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// RecordAgentReadInTx runs at publication, after the tool's bounded response
// has been selected for the journal. Directory summaries confer no layer rights.
func RecordAgentReadInTx(ctx context.Context, tx store.TxAccountScope, run, step, result string) error {
	var out AgentRead
	if err := json.Unmarshal([]byte(result), &out); err != nil {
		return err
	}
	seq, err := strconv.ParseInt(out.EventSeq, 10, 64)
	if err != nil || out.DocumentID == "" || out.DetailIDs == nil || out.Revision < 1 {
		return creativeops.ErrValidation
	}
	var preview *string
	if out.PreviewID != "" {
		preview = &out.PreviewID
	}
	return out.recordDeliveryOffer(ctx, tx, run, step, result, seq, preview)
}

type agentScope struct {
	layers map[string]bool
	readAt map[string]int64
	seq    int64
}

// A sibling call in a single model response cannot have seen the result.
// Several detail pages at the same revision can be combined.
func priorImageRead(ctx context.Context, tx store.TxAccountScope, s RunStep, rev int64) (agentScope, error) {
	out := agentScope{layers: map[string]bool{}, readAt: map[string]int64{}, seq: -1}
	rows, err := tx.Query(ctx, "creative_image_agent_reads", "revision,layer_ids,event_seq", `
 run_id=$2 AND document_id=$3 AND revision>=$4 AND material_read IS NULL AND next_event=event_seq AND `+successfulDelivery+` AND EXISTS (
 SELECT 1 FROM creative_agent_steps a JOIN creative_agent_steps b ON (a.account_id,a.run_id)=(b.account_id,b.run_id)
 WHERE a.account_id=$1 AND a.id=creative_image_agent_reads.step_id AND a.run_id=$2
 AND a.tool_key='read_image_doc' AND a.state='succeeded' AND b.id=$5 AND b.state='prepared'
 AND a.ordinal<b.ordinal AND a.parent_model_step_id IS DISTINCT FROM b.parent_model_step_id)`, s.RunID, s.DocumentID, rev, s.StepID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var r, seq int64
		var ids []string
		if err = rows.Scan(&r, &ids, &seq); err != nil {
			return out, err
		}
		if r != rev {
			return out, ErrResolutionStale
		}
		out.seq = max(out.seq, seq)
		for _, id := range ids {
			out.layers[id] = true
			out.readAt[id] = max(out.readAt[id], seq)
		}
	}
	if err = rows.Err(); err != nil {
		return out, err
	}
	if out.seq < 0 {
		return out, creativeops.Explain(creativeops.ErrValidation, "先用 read_image_doc 读取目标文档，再根据返回的 revision 和图层详情编辑")
	}
	return out, nil
}

// Reading another layer must not skip a same-value stroke on a previously
// read target, even though the document revision stayed the same.
func (s agentScope) start(units []string) int64 {
	seq := s.seq
	for _, u := range units {
		if strings.HasPrefix(u, "layer:") {
			id, _, _ := strings.Cut(strings.TrimPrefix(u, "layer:"), ":")
			if at, ok := s.readAt[id]; ok {
				seq = min(seq, at)
			}
		}
	}
	return seq
}

type AgentEdit struct {
	Trial            bool                 `json:"trial,omitempty"`
	TrialDecisions   bool                 `json:"-"`
	LimitToSelection bool                 `json:"limit_to_selection,omitempty"`
	Library          bool                 `json:"-"`
	DocumentID       string               `json:"document_id"`
	Revision         creativeops.Revision `json:"based_on_revision"`
	Operations       []json.RawMessage    `json:"operations"`
	ResolutionID     string               `json:"-"`
}
type AgentEditResult struct {
	TrialID       string             `json:"trial_id,omitempty"`
	Discarded     bool               `json:"discarded,omitempty"`
	Layer         string             `json:"layer_id,omitempty"`
	EntryIDs      []string           `json:"entry_ids,omitempty"`
	EntryCount    int                `json:"entry_count,omitempty"`
	Authorization *MergeConfirmation `json:"authorization,omitempty"`
	DocumentID    string             `json:"document_id"`
	Written       string             `json:"written_revision,omitempty"`
	Layers        []string           `json:"layer_ids,omitempty"`
	Actions       []string           `json:"action_ids,omitempty"`
	Status        string             `json:"status,omitempty"`
	BasedOn       string             `json:"based_on_revision,omitempty"`
	Changes       []conflictChange   `json:"changes,omitempty"`
	MoreChanges   bool               `json:"more_changes,omitempty"`
	Message       string             `json:"message,omitempty"`
	Hint          string             `json:"hint,omitempty"`
	Revision      string             `json:"revision,omitempty"`
	Units         []string           `json:"units,omitempty"`
	Plan          *EditPlanSummary   `json:"image_plan,omitempty"`
	ResolutionID  string             `json:"resolution_id,omitempty"`
}

func AgentEditInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	if s.DocumentID != in.DocumentID || in.Revision < 1 || in.Trial {
		return out, creativeops.ErrValidation
	}
	op := singleOperation(in)
	if op == "resolve_conflict" {
		return AgentResolutionInTx(ctx, tx, s, in)
	}
	var scope agentScope
	var err error
	materials := materialOp(in.Operations)
	if !materials {
		scope, err = priorImageRead(ctx, tx, s, int64(in.Revision))
		if err != nil {
			return out, err
		}
	}
	// Sampling needs the page's pixels and normal read scope, but does not
	// consume an editing grant or resolve a pending write conflict.
	if in.ResolutionID == "" && !in.LimitToSelection && samplesOnly(in.Operations) {
		return out, ErrAgentPageRequired
	}
	cur, err := lockRun(ctx, tx, s.DocumentID, s.RunID)
	if err != nil {
		return out, err
	}
	sealed, err := isSealed(ctx, tx, s.DocumentID, s.RunID)
	if err != nil {
		return out, err
	}
	if sealed {
		return out, ErrResolutionStale
	}
	if err = RejectConflictBypassInTx(ctx, tx, s); err != nil {
		return out, err
	}
	if op == "apply_trial" || op == "discard_trial" {
		if (!in.TrialDecisions && in.ResolutionID == "") || in.LimitToSelection {
			return out, creativeops.ErrValidation
		}
		return in.decideTrial(ctx, tx, s, cur, scope)
	}
	if materials {
		if in.LimitToSelection {
			return out, creativeops.ErrValidation
		}
		return agentMaterialEdit(ctx, tx, s, in, cur)
	}
	if op == "revert_run" || op == "reapply_run" {
		if in.LimitToSelection {
			return out, creativeops.ErrValidation
		}
		return agentRunDecision(ctx, tx, s, in, cur)
	}
	return in.editNative(ctx, tx, s, cur, scope)
}

// Image edits consume an independent layer read and only apply precise
// coverage for this operation or an existing continuous restriction.
func (in AgentEdit) editNative(ctx context.Context, tx store.TxAccountScope, s RunStep, cur creativedocument.Current, scope agentScope) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	selection, err := AgentSelectionInTx(ctx, tx, s.RunID)
	if err != nil {
		return out, err
	}
	if in.LimitToSelection && selection == nil {
		return out, creativeops.Explain(creativeops.ErrValidation, "请先取得本轮精确选区")
	}
	base := cur
	if int64(in.Revision) != cur.Revision {
		base, err = creativedocument.ReadAtInTx(ctx, tx, s.DocumentID, TypeKey, int64(in.Revision))
		if err != nil {
			return out, err
		}
	}
	batch, err := compileAgentOps(ctx, base, in.Operations, scope.layers)
	if errors.Is(err, errImagePageRequired) {
		if in.LimitToSelection {
			return out, creativeops.ErrValidation
		}
		return out, ErrAgentPageRequired
	}
	if err != nil {
		return out, err
	}
	if selection != nil && (selection.Usage == "limited" || in.LimitToSelection) {
		batch, err = selection.restrictAdjustment(ctx, tx, base, batch, scope.layers)
		if err != nil {
			return out, err
		}
	}
	return batch.applyInTx(ctx, tx, s, in, base, cur, scope.start(batch.Touched))
}

func (batch agentBatch) applyInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit, base, cur creativedocument.Current, seq int64) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	conflicts, events, err := batch.conflicts(ctx, tx, base, cur, seq)
	if err != nil {
		return out, err
	}
	if len(conflicts) > 0 || (batch.Destructive && base.Revision != cur.Revision) {
		return conflictResult(s.DocumentID, base.Revision, cur.Revision, conflicts, events), nil
	}
	if batch.Destructive {
		if in.ResolutionID == "" {
			return proposeEditPlan(ctx, tx, s, in, batch, cur)
		}
		if err = consumeEditPlan(ctx, tx, s, in); err != nil {
			return out, err
		}
	} else if in.ResolutionID != "" {
		return out, creativeops.ErrValidation
	}
	return batch.commit(ctx, tx, s, cur)
}

var ErrAgentPageRequired = errors.New("image editor required")

func (b agentBatch) conflicts(ctx context.Context, tx store.TxAccountScope, base, cur creativedocument.Current, seq int64) ([]string, []store.ImageEventRow, error) {
	var conflicts []string
	for _, unit := range b.Touched {
		if cur.UnitRevs[unit] != base.UnitRevs[unit] {
			conflicts = append(conflicts, unit)
		}
	}
	head, err := tx.ImageEventHead(ctx, cur.Document.ID)
	if err != nil || head == seq {
		return conflicts, nil, err
	}
	if head < seq || head-seq > historyLimit {
		return nil, nil, ErrResolutionStale
	}
	events, err := tx.ImageEvents(ctx, cur.Document.ID, base.Revision, int(head-seq))
	if err != nil {
		return nil, nil, err
	}
	if int64(len(events)) != head-seq {
		return nil, nil, ErrResolutionStale
	}
	for i, e := range events {
		if e.Seq != head-int64(i) {
			return nil, nil, ErrResolutionStale
		}
		if e.Kind == "restore" || e.Kind == "unknown" || slices.Contains(e.Changed, "*") {
			return []string{"*"}, events, nil
		}
		// A later human decision changes intent without necessarily changing
		// the target revision. Ignore unrelated ordinary edits only after the
		// complete intervening sequence and touched units have been checked.
		if e.DecisionRun != "" || e.ResolutionID != "" {
			return []string{"*"}, events, nil
		}
		if e.Kind != "protection" {
			continue
		}
		if e.Layer == "" {
			return []string{"*"}, events, nil
		}
		conflicts = b.protectionConflicts(e, conflicts)
	}
	if len(conflicts) > 0 && b.independentPatch(ctx, base, cur, events, conflicts) {
		return nil, events, nil
	}
	return conflicts, events, nil
}

func (b agentBatch) protectionConflicts(e store.ImageEventRow, conflicts []string) []string {
	key := faceUnit(e.Layer, e.Face)
	for _, unit := range b.Touched {
		if unit == key || unit == "layer:"+e.Layer && !slices.Contains(b.Touched, key) {
			if !slices.Contains(conflicts, unit) {
				conflicts = append(conflicts, unit)
			}
			break
		}
	}
	return conflicts
}

func (b agentBatch) commit(ctx context.Context, tx store.TxAccountScope, s RunStep, base creativedocument.Current) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID, Layers: b.LayerIDs}
	expected := map[string]any{}
	reads, _ := ctx.Value(pageReadsKey{}).([]string)
	for _, unit := range slices.Concat(b.Touched, reads) {
		expected[unit] = nil
		if rev, ok := base.UnitRevs[unit]; ok {
			expected[unit] = decimal(rev)
		}
	}
	raw, err := json.Marshal(map[string]any{"document_id": s.DocumentID, "operations": b.Ops, "expected": expected})
	if err != nil {
		return out, err
	}
	var intent string
	if materialOp(b.Ops) {
		intent, err = materialIntent(ctx, tx, s, b.Ops[0])
	} else {
		intent, err = authorizedIntent(ctx, tx, s, b.RangeKey, b.Effects)
	}
	if err != nil {
		return out, err
	}
	result, err := creativedocument.CommandInTx(ctx, tx, creativedocument.Actor{Kind: "agent", RunID: &s.RunID}, raw)
	if err != nil {
		return out, err
	}
	var action string
	err = tx.QueryRow(ctx, "creative_image_actions", "action_id", "document_id=$2 AND revision=$3 AND run_id=$4 AND ordinal=0", s.DocumentID, int64(result.Revision), s.RunID).Scan(&action)
	if err != nil {
		return out, err
	}
	if intent != "" {
		if _, err = tx.Update(ctx, "creative_image_actions", "agent_intent=$4,agent_effects=$5", "document_id=$2 AND action_id=$3", s.DocumentID, action, intent, b.Effects); err != nil {
			return out, err
		}
	}
	out.Written, out.Actions = decimal(int64(result.Revision)), []string{action}
	return out, nil
}
