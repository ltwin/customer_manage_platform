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
	return tx.Insert(ctx, "creative_image_agent_reads", []string{"run_id", "step_id", "document_id", "revision", "event_seq", "layer_ids", "preview_content_revision_id"}, run, step, out.DocumentID, int64(out.Revision), seq, out.DetailIDs, preview)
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
 run_id=$2 AND document_id=$3 AND revision>=$4 AND EXISTS (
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
	DocumentID   string               `json:"document_id"`
	Revision     creativeops.Revision `json:"based_on_revision"`
	Operations   []json.RawMessage    `json:"operations"`
	ResolutionID string               `json:"-"`
}
type AgentEditResult struct {
	DocumentID   string           `json:"document_id"`
	Written      string           `json:"written_revision,omitempty"`
	Layers       []string         `json:"layer_ids,omitempty"`
	Actions      []string         `json:"action_ids,omitempty"`
	Status       string           `json:"status,omitempty"`
	Revision     string           `json:"revision,omitempty"`
	Units        []string         `json:"units,omitempty"`
	Plan         *EditPlanSummary `json:"image_plan,omitempty"`
	ResolutionID string           `json:"resolution_id,omitempty"`
}

func AgentEditInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	if s.DocumentID != in.DocumentID || in.Revision < 1 {
		return out, creativeops.ErrValidation
	}
	scope, err := priorImageRead(ctx, tx, s, int64(in.Revision))
	if err != nil {
		return out, err
	}
	selection, err := AgentSelectionInTx(ctx, tx, s.RunID)
	if err != nil {
		return out, err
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
	base := cur
	if int64(in.Revision) != cur.Revision {
		base, err = creativedocument.ReadAtInTx(ctx, tx, s.DocumentID, TypeKey, int64(in.Revision))
		if err != nil {
			return out, err
		}
	}
	batch, err := compileAgentOps(ctx, base, in.Operations, scope.layers)
	if errors.Is(err, errImagePageRequired) {
		return out, ErrAgentPageRequired
	}
	if err != nil {
		return out, err
	}
	if selection != nil && selection.Usage == "limited" {
		batch, err = selection.restrictAdjustment(ctx, tx, base, batch, scope.layers)
		if err != nil {
			return out, err
		}
	}
	conflicts, err := batch.conflicts(ctx, tx, base, cur, scope.start(batch.Touched))
	if err != nil {
		return out, err
	}
	if len(conflicts) > 0 || (batch.Destructive && base.Revision != cur.Revision) {
		out.Status, out.Revision, out.Units = "conflict", decimal(cur.Revision), conflicts
		return out, nil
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
	return batch.commit(ctx, tx, s, base)
}

var ErrAgentPageRequired = errors.New("image editor required")

func (b agentBatch) conflicts(ctx context.Context, tx store.TxAccountScope, base, cur creativedocument.Current, seq int64) ([]string, error) {
	var conflicts []string
	for _, unit := range b.Touched {
		if cur.UnitRevs[unit] != base.UnitRevs[unit] {
			conflicts = append(conflicts, unit)
		}
	}
	head, err := tx.ImageEventHead(ctx, cur.Document.ID)
	if err != nil || head == seq {
		return conflicts, err
	}
	if head < seq || head-seq > historyLimit {
		return nil, ErrResolutionStale
	}
	events, err := tx.ImageEvents(ctx, cur.Document.ID, base.Revision, int(head-seq))
	if err != nil {
		return nil, err
	}
	if int64(len(events)) != head-seq {
		return nil, ErrResolutionStale
	}
	for i, e := range events {
		if e.Seq != head-int64(i) {
			return nil, ErrResolutionStale
		}
		if e.Kind == "restore" || e.Kind == "unknown" || slices.Contains(e.Changed, "*") {
			return []string{"*"}, nil
		}
		if e.Kind != "protection" {
			continue
		}
		prefix := "layer:" + e.Layer
		for _, unit := range b.Touched {
			if e.Layer == "" || unit == prefix || strings.HasPrefix(unit, prefix+":") {
				return []string{unit}, nil
			}
		}
	}
	return conflicts, nil
}

func (b agentBatch) commit(ctx context.Context, tx store.TxAccountScope, s RunStep, base creativedocument.Current) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID, Layers: b.LayerIDs}
	expected := map[string]any{}
	for _, unit := range b.Touched {
		expected[unit] = nil
		if rev, ok := base.UnitRevs[unit]; ok {
			expected[unit] = decimal(rev)
		}
	}
	raw, err := json.Marshal(map[string]any{"document_id": s.DocumentID, "operations": b.Ops, "expected": expected})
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
	out.Written, out.Actions = decimal(int64(result.Revision)), []string{action}
	return out, nil
}
