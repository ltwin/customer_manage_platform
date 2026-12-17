package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type EditPlanSummary struct {
	Strategy   string   `json:"strategy,omitempty"`
	ID         string   `json:"resolution_id"`
	At         string   `json:"at_revision"`
	Run        string   `json:"run_id"`
	Targets    []string `json:"targets"`
	Operations []string `json:"operations"`
	State      string   `json:"state"`
}

func (in AgentEdit) fingerprint() (string, error) {
	// A parked call is recovered from JSONB, which reorders object keys.
	var operations []map[string]any
	for _, raw := range in.Operations {
		var item map[string]any
		if err := creativeops.Decode(raw, &item); err != nil {
			return "", err
		}
		operations = append(operations, item)
	}
	return digest(in.DocumentID, in.Revision, operations), nil
}

func destructiveSummary(in AgentEdit, b agentBatch, d DocumentState) (*EditPlanSummary, error) {
	plan := &EditPlanSummary{ID: "res_edit_" + uuid.NewString(), At: decimal(int64(in.Revision)), State: "open"}
	for _, raw := range in.Operations {
		var op struct {
			Op   string
			Mask json.RawMessage
		}
		if json.Unmarshal(raw, &op) != nil {
			return nil, creativeops.ErrValidation
		}
		var label string
		switch op.Op {
		case "remove_layers":
			label = "删除图层及其下级图层和蒙版"
		case "ungroup":
			label = "取消编组并调整图层顺序"
		case "mask":
			if string(op.Mask) == "null" {
				label = "删除蒙版，显示原图层内容"
			}
		}
		if label == "" {
			return nil, creativeops.Explain(creativeops.ErrValidation, "请将删除、取消编组与普通编辑分开提交，便于创作者核对范围")
		}
		if !slices.Contains(plan.Operations, label) {
			plan.Operations = append(plan.Operations, label)
		}
	}
	for _, l := range d.Layers {
		if slices.Contains(b.LayerIDs, l.ID) {
			name := l.Name
			if l.Mask != nil {
				name += "（含蒙版）"
			}
			plan.Targets = append(plan.Targets, name+" · "+l.ID)
		}
	}
	if len(plan.Targets) == 0 {
		return nil, creativeops.ErrValidation
	}
	return plan, nil
}

func proposeEditPlan(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit, b agentBatch, cur creativedocument.Current) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID, Status: "awaiting_approval"}
	d, err := reviewImage(ctx, cur)
	if err != nil {
		return out, err
	}
	plan, err := destructiveSummary(in, b, d)
	if err != nil {
		return out, err
	}
	return parkEditSummary(ctx, tx, s, in, b, cur, plan)
}

func parkEditSummary(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit, b agentBatch, cur creativedocument.Current, plan *EditPlanSummary) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID, Status: "awaiting_approval"}
	plan.Run = s.RunID
	fp, err := in.fingerprint()
	if err != nil {
		return out, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return out, err
	}
	if err = StartRunStepInTx(ctx, tx, s, b.Touched); err != nil {
		return out, err
	}
	seq, err := tx.ImageEventHead(ctx, s.DocumentID)
	if err != nil {
		return out, err
	}
	err = tx.Insert(ctx, "creative_image_edit_plans", []string{"id", "document_id", "revision", "event_seq", "run_id", "step_id", "digest", "targets", "summary", "expires_at", "state"},
		plan.ID, s.DocumentID, cur.Revision, seq, s.RunID, s.StepID, fp, b.LayerIDs, plan, now.Add(10*time.Minute), "open")
	out.Plan, out.ResolutionID = plan, plan.ID
	return out, err
}

func consumeEditPlan(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit) error {
	fp, err := in.fingerprint()
	if err != nil {
		return err
	}
	seq, err := tx.ImageEventHead(ctx, s.DocumentID)
	if err != nil {
		return err
	}
	n, err := tx.Update(ctx, "creative_image_edit_plans", "state='applied'", `id=$2 AND document_id=$3 AND revision=$4 AND run_id=$5 AND step_id=$6
 AND digest=$7 AND event_seq=$8 AND state='delegated' AND expires_at>clock_timestamp()`,
		in.ResolutionID, s.DocumentID, int64(in.Revision), s.RunID, s.StepID, fp, seq)
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrResolutionStale
	}
	_, err = FinishRunStepInTx(ctx, tx, s, nil)
	return err
}

func decideEditPlan(ctx context.Context, tx store.TxAccountScope, in reviewInput) (creativeops.Outcome, error) {
	var zero creativeops.Outcome
	if in.Region != "" || in.Candidate != nil || in.Doc == "" || in.At < 1 {
		return zero, creativeops.ErrValidation
	}
	var run, step string
	err := tx.QueryRow(ctx, "creative_image_edit_plans", "run_id,step_id", "id=$2 AND document_id=$3 AND revision=$4 AND expires_at>clock_timestamp()", in.ID, in.Doc, int64(in.At)).Scan(&run, &step)
	if errors.Is(err, store.ErrNoRows) {
		return zero, ErrResolutionStale
	}
	if err != nil {
		return zero, err
	}
	next := "revoked"
	switch in.Action {
	case "delegate":
		if in.Run != run || in.Strategy != "apply_destructive" {
			return zero, store.ErrCreativeAccessDenied
		}
		next = "delegated"
	case "revoke":
		if in.Run != "" || in.Strategy != "" {
			return zero, creativeops.ErrValidation
		}
	default:
		return zero, creativeops.ErrValidation
	}
	cur, err := lockRun(ctx, tx, in.Doc, run)
	if err != nil {
		return zero, err
	}
	seq, err := tx.ImageEventHead(ctx, in.Doc)
	if err != nil {
		return zero, err
	}
	if next == "delegated" && cur.Revision != int64(in.At) {
		return zero, ErrResolutionStale
	}
	n, err := tx.Update(ctx, "creative_image_edit_plans", "state=$3", `id=$2 AND (state='open' OR (state='delegated' AND $3='revoked')) AND expires_at>clock_timestamp()
 AND ($3='revoked' OR event_seq=$4)
 AND EXISTS (SELECT 1 FROM creative_image_run_steps WHERE account_id=$1 AND document_id=$5 AND run_id=$6 AND step_id=$7 AND state='pending')
 AND (EXISTS (SELECT 1 FROM creative_agent_runs WHERE account_id=$1 AND id=$6 AND state IN ('running','waiting_client','queued') AND cancel_requested_at IS NULL AND deadline_at>clock_timestamp())
  OR EXISTS (SELECT 1 FROM creative_agent_tool_tasks t JOIN creative_image_jobs j
    ON (j.account_id,j.id,j.run_id,j.tool_step_id,j.kind)=(t.account_id,t.source_id,t.source_run_id,t.tool_step_id,t.tool_key)
    WHERE t.account_id=$1 AND t.source_run_id=$6 AND t.tool_step_id=$7 AND t.mode='background' AND t.state='running'
    AND j.kind='export_image' AND j.document_id=$5 AND j.state IN ('queued','running') AND j.deadline_at>clock_timestamp()))`,
		in.ID, next, seq, in.Doc, run, step)
	if err != nil {
		return zero, err
	}
	if n != 1 {
		return zero, ErrResolutionStale
	}
	if _, err = tx.Update(ctx, "creative_agent_tool_tasks", "next_check_at=clock_timestamp()", "tool_step_id=$2 AND state='running'", step); err != nil {
		return zero, err
	}
	if next == "delegated" {
		err = tx.NotifyImageWork(ctx)
	} else {
		err = tx.NotifyImageChange(ctx, in.Doc)
	}
	if err != nil {
		return zero, err
	}
	return cmdOutcome(map[string]string{"resolution_id": in.ID, "state": next, "at_revision": decimal(int64(in.At))})
}

func isEditPlan(id string) bool { return strings.HasPrefix(id, "res_edit_") }

func DiscardEditPlanInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, id string) error {
	if _, err := tx.Update(ctx, "creative_image_edit_plans", "state='revoked'", "id=$2 AND run_id=$3 AND step_id=$4 AND state IN ('open','delegated')", id, s.RunID, s.StepID); err != nil {
		return err
	}
	n, err := tx.Update(ctx, "creative_image_run_steps", "state='revoked'", "document_id=$2 AND run_id=$3 AND step_id=$4 AND state='pending'", s.DocumentID, s.RunID, s.StepID)
	if err == nil && n == 1 {
		return tx.NotifyImageChange(ctx, s.DocumentID)
	}
	return err
}
