package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type imagePageDispatch func(context.Context, *runtimeHandler, string, creativeimagedoc.RunStep, string) (string, error)

func imageBlock(ctx context.Context, tx store.TxAccountScope, run string, p *toolPayload, prepared bool) error {
	var input []byte
	if err := tx.QueryRow(ctx, "creative_agent_steps", "input", "id=$2 AND run_id=$3", p.StepID, run).Scan(&input); err != nil {
		return err
	}
	var call llmgateway.ToolCall
	if err := json.Unmarshal(input, &call); err != nil {
		return err
	}
	p.DocumentID = stringArgument(string(call.Arguments), "document_id")
	if p.ToolKey == editImageDocTool || p.ToolKey == paintImageTool || p.ToolKey == inspectImageTool {
		describeTrialBlock(p, call.Arguments)
	}
	if (prepared && p.ToolKey == editImageDocTool) || p.ToolKey == exportImageTool {
		var summary []byte
		var state string
		err := tx.QueryRow(ctx, "creative_image_edit_plans", "summary,state", "step_id=$2 AND run_id=$3", p.StepID, run).Scan(&summary, &state)
		if errors.Is(err, store.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var plan creativeimagedoc.EditPlanSummary
		if err = json.Unmarshal(summary, &plan); err != nil {
			return err
		}
		plan.State = state
		p.ImagePlan = &plan
	}
	return nil
}

func (s *Service) parkImagePlan(ctx context.Context, tx store.TxAccountScope, step creativeimagedoc.RunStep, p *creativeimagedoc.EditPlanSummary) error {
	// Keep the handle on the prepared step: even a purged plan must release
	// its waiter. Only the plan validated against the step can resume it.
	data, err := json.Marshal(map[string]string{"pending_image_plan": p.ID})
	if err != nil {
		return err
	}
	n, err := tx.Update(ctx, "creative_agent_steps", "output=$4", "run_id=$2 AND id=$3 AND state='prepared'", step.RunID, step.StepID, data)
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrRunState
	}
	return s.writeToolBlockInTx(ctx, tx, step.RunID, step.StepID)
}

type waitingImagePlan struct{ step, id string }

func readyImagePlans(ctx context.Context, tx store.TxAccountScope, run string) ([]waitingImagePlan, error) {
	rows, err := tx.Query(ctx, "creative_agent_steps", "id,output", `run_id=$2 AND state='prepared' AND tool_key='edit_image_doc' AND output->>'pending_image_plan' IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM creative_image_edit_plans p JOIN creative_image_run_steps r
 ON (r.account_id,r.run_id,r.step_id,r.document_id)=(p.account_id,p.run_id,p.step_id,p.document_id)
 WHERE p.account_id=$1 AND p.run_id=$2 AND p.step_id=creative_agent_steps.id AND p.state='open'
 AND p.expires_at>clock_timestamp() AND r.state='pending'
 AND EXISTS(SELECT 1 FROM creative_documents d WHERE d.account_id=$1 AND d.id=p.document_id AND d.revision=p.revision AND d.trashed_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM creative_image_collaboration_events e WHERE e.account_id=$1 AND e.document_id=p.document_id AND e.seq>p.event_seq))`, run)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var pending []waitingImagePlan
	for rows.Next() {
		var step string
		var raw []byte
		if err := rows.Scan(&step, &raw); err != nil {
			return nil, err
		}
		var v struct {
			ID string `json:"pending_image_plan"`
		}
		if err := json.Unmarshal(raw, &v); err != nil {
			return nil, err
		}
		pending = append(pending, waitingImagePlan{step, v.ID})
	}
	return pending, rows.Err()
}

// The regular waiting-client sweep already owns the project, slot and run.
// Adoption and publication are one transaction. Transient failures roll back.
func (s *Service) settleImagePlans(ctx context.Context, tx store.TxAccountScope, c controlledRun, now time.Time) error {
	plans, err := readyImagePlans(ctx, tx, c.ID)
	if err != nil || len(plans) == 0 {
		return err
	}
	if err = tx.RequireCreativeCapability(ctx, "agent_start"); err != nil {
		return err
	}
	held, err := s.parkedClaimInTx(ctx, tx, c)
	if err != nil {
		return err
	}
	consent, err := s.admitParkedRunInTx(ctx, tx, held, now)
	if err != nil {
		return err
	}
	if !consentHas(consent, "canvas_metadata") {
		return ErrEgressRequired
	}
	if err = s.admitImageDispatchInTx(ctx, tx, held, consent); err != nil {
		return err
	}
	g := &sceneGate{c: c, held: held}
	for _, p := range plans {
		err = s.publishParkedStepWithInTx(ctx, tx, g, p.step, func(args string) (string, bool, error) {
			return p.finish(ctx, tx, c.ID, args)
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (p waitingImagePlan) finish(ctx context.Context, tx store.TxAccountScope, run, args string) (string, bool, error) {
	var in creativeimagedoc.AgentEdit
	if err := creativeops.Decode([]byte(args), &in); err != nil {
		return "", false, err
	}
	in.ResolutionID = p.id
	step := creativeimagedoc.RunStep{DocumentID: in.DocumentID, RunID: run, StepID: p.step}
	approved, err := tx.Exists(ctx, "creative_image_edit_plans", "id=$2 AND run_id=$3 AND step_id=$4 AND state='delegated' AND expires_at>clock_timestamp()", p.id, run, p.step)
	if err != nil {
		return "", false, err
	}
	if approved {
		var result creativeimagedoc.AgentEditResult
		err := tx.Savepoint(ctx, "apply_image_grant", func() error {
			var err error
			result, err = creativeimagedoc.AgentEditInTx(ctx, tx, step, in)
			return err
		})
		if err == nil && (result.Written != "" || result.Status == "kept") {
			raw, err := json.Marshal(result)
			return string(raw), false, err
		}
		if err != nil && !errors.Is(err, creativeimagedoc.ErrResolutionStale) && !errors.Is(err, creativeops.ErrValidation) {
			return "", false, err
		}
	}
	if err := creativeimagedoc.DiscardEditPlanInTx(ctx, tx, step, p.id); err != nil {
		return "", false, err
	}
	return `{"status":"not_applied","message":"计划已失效或未获授权，未写入。不得自动重新申请或改写。" }`, true, nil
}

func (s *Service) resumeImageWaiters(ctx context.Context, tx store.TxAccountScope, c controlledRun, now time.Time) error {
	if err := s.settleImagePlans(ctx, tx, c, now); err != nil {
		if runGateRefusal(err) {
			return s.endControlledRun(ctx, tx, c, RunFailed, failureCode(err), now)
		}
		return err
	}
	_, err := s.resumeClientWait(ctx, tx, c, now)
	return err
}

func cancelImagePlans(ctx context.Context, tx store.TxAccountScope, run string) error {
	if _, err := tx.Update(ctx, "creative_image_jobs", "input='{}'::jsonb", "run_id=$2 AND state='succeeded' AND kind='edit_image_doc' AND input<>'{}'::jsonb", run); err != nil {
		return err
	}
	if err := creativeimagedoc.CancelPagesInTx(ctx, tx, run); err != nil {
		return err
	}
	rows, err := tx.Query(ctx, "creative_image_run_steps", "document_id,step_id", `run_id=$2 AND state='pending' AND step_id IN (
 SELECT id FROM creative_agent_steps WHERE account_id=$1 AND run_id=$2 AND output->>'pending_image_plan' IS NOT NULL)`, run)
	if err != nil {
		return err
	}
	var steps []creativeimagedoc.RunStep
	for rows.Next() {
		step := creativeimagedoc.RunStep{RunID: run}
		if err := rows.Scan(&step.DocumentID, &step.StepID); err != nil {
			rows.Close()
			return err
		}
		steps = append(steps, step)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	if len(steps) == 0 {
		return nil
	}
	if _, err = tx.Update(ctx, "creative_image_edit_plans", "state='revoked'", `run_id=$2 AND state IN ('open','delegated')
 AND NOT EXISTS (SELECT 1 FROM creative_agent_tool_tasks t WHERE t.account_id=$1 AND t.source_run_id=$2
 AND t.tool_step_id=creative_image_edit_plans.step_id AND t.mode='background' AND t.state='running')`, run); err != nil {
		return err
	}
	for _, step := range steps {
		if err := creativeimagedoc.DiscardEditPlanInTx(ctx, tx, step, ""); err != nil {
			return err
		}
	}
	return nil
}

// Refresh all plan states, including completed background exports. Never use these
// presentation fields as authority to adopt an edit.
func projectImagePlans(ctx context.Context, tx store.ReadTxAccountScope, blocks []RunBlock) error {
	positions := map[string]int{}
	var ids []string
	for i, b := range blocks {
		if b.Type != BlockTool {
			continue
		}
		var p toolPayload
		if json.Unmarshal(b.Payload, &p) == nil && p.ImagePlan != nil {
			positions[p.ImagePlan.ID] = i
			ids = append(ids, p.ImagePlan.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, "creative_image_edit_plans", "id,state", "id=ANY($2::text[]) AND (state='applied' OR expires_at>clock_timestamp())", ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	states := map[string]string{}
	for rows.Next() {
		var id, state string
		if err = rows.Scan(&id, &state); err != nil {
			return err
		}
		states[id] = state
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for id, i := range positions {
		var fields map[string]json.RawMessage
		if err = json.Unmarshal(blocks[i].Payload, &fields); err != nil {
			return err
		}
		var plan creativeimagedoc.EditPlanSummary
		if err = json.Unmarshal(fields["image_plan"], &plan); err != nil {
			return err
		}
		plan.State = states[id]
		if plan.State == "" {
			plan.State = "revoked"
		}
		if fields["image_plan"], err = json.Marshal(plan); err != nil {
			return err
		}
		if blocks[i].Payload, err = json.Marshal(fields); err != nil {
			return err
		}
	}
	return nil
}

// Only the task receipt is evidence of an actual trial. A request can
// label the operation, but cannot supply a preview or a success state.
func describeTrialBlock(p *toolPayload, raw json.RawMessage) {
	var args struct {
		Trial      bool   `json:"trial"`
		TrialID    string `json:"trial_id"`
		Operations []struct {
			Op string
			ID string `json:"trial_id"`
		} `json:"operations"`
	}
	if json.Unmarshal(raw, &args) != nil {
		return
	}
	if args.Trial {
		p.TrialAction, p.Title = "draw", "试画"
		return
	}
	if p.ToolKey == inspectImageTool && args.TrialID != "" {
		p.TrialAction, p.Title = "inspect", "回看试画"
		return
	}
	if p.ToolKey != editImageDocTool || len(args.Operations) != 1 {
		return
	}
	op := args.Operations[0]
	if len(op.ID) != 42 || !strings.HasPrefix(op.ID, "trial_") {
		return
	}
	switch op.Op {
	case "apply_trial":
		p.TrialAction, p.TrialID, p.Title = "apply", op.ID, "采用试画"
	case "discard_trial":
		p.TrialAction, p.TrialID, p.Title = "discard", op.ID, "放弃试画"
	}
}
