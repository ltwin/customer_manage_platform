package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A review request is scoped at submission. It stays scoped even if a grant
// expires or is revoked, a request is compressed, or the tool changes.
func RejectConflictBypassInTx(ctx context.Context, tx store.TxAccountScope, s RunStep) error {
	limited, err := tx.Exists(ctx, "creative_run_inputs", `run_id=$2 AND input_role='selection'
 AND source_revision_snapshot->>'kind'='image_context' AND source_revision_snapshot->>'resolution_id' IS NOT NULL`, s.RunID)
	if err != nil {
		return err
	}
	if limited {
		return creativeops.Explain(creativeops.ErrValidation, "本轮只可解释或申请合并指定冲突，不能执行其他图像改动")
	}
	return nil
}

func agentReview(ctx context.Context, tx store.TxAccountScope, s RunStep, id string) (reviewRecord, error) {
	var r reviewRecord
	valid, err := tx.Exists(ctx, "creative_run_inputs", `run_id=$2 AND input_role='selection' AND batch_ordinal=0
 AND source_revision_snapshot->>'kind'='image_context' AND source_revision_snapshot->>'document_id'=$3
 AND source_revision_snapshot->>'resolution_id'=$4 AND source_revision_snapshot->>'selection_input_id' IS NULL`, s.RunID, s.DocumentID, id)
	if err != nil {
		return r, err
	}
	if !valid {
		return r, creativeops.ErrValidation
	}
	cur, err := lockRun(ctx, tx, s.DocumentID, s.RunID)
	if err != nil {
		return r, err
	}
	r, err = loadReview(ctx, tx, s.DocumentID, id)
	if err != nil {
		return r, err
	}
	if r.At != cur.Revision || r.Grantee != "" && r.Grantee != s.RunID {
		return r, ErrResolutionStale
	}
	return r, r.check(ctx, tx, cur)
}

// ExplainResolutionInTx only returns facts about the reviewed target. The
// three images, code, manifest roots and the decision mask stay local.
func ExplainResolutionInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, id string) (any, error) {
	r, err := agentReview(ctx, tx, s, id)
	if errors.Is(err, ErrResolutionStale) {
		return completedMerge(ctx, tx, s, id)
	}
	if err != nil {
		return nil, err
	}
	var sourceRevision int64
	var actor string
	if err = tx.QueryRow(ctx, "creative_image_actions", "revision,actor_kind", "document_id=$2 AND action_id=$3", r.Doc, r.Key).Scan(&sourceRevision, &actor); err != nil {
		return nil, err
	}
	reason := "请创作者在冲突面板对比共同基线、当前结果和候选。"
	switch {
	case r.Alignment:
		reason = "图层移动后还有绘制操作。请检查轮廓是否对齐。"
	case len(r.Evidence) > 0:
		reason = "同一目标上存在后续笔迹，颜色相同的笔迹也需要保护。"
	case sourceRevision < r.At:
		reason = "在该步骤之后文档又有修改。" + reason
	}
	guidance := "只能解释。是否保留或另存由创作者在本地决定。"
	if r.CopyOnly {
		reason = "图层已锁定或依赖已变化，不能直接合并。"
	} else if r.Pixel != nil {
		guidance = "若创作者要求代办，请单独申请 resolve_conflict，strategy 取 apply_proposal。请创作者在局部合并面板标明采纳范围，涂回需要保留的区域（如眼睛），核对羽化边缘后确认。未授权时不改图。"
	}
	return map[string]any{
		"resolution_id": id, "at_revision": decimal(r.At), "layer_id": r.Base.ID, "face": r.Face,
		"direction": r.Direction, "source_action_id": r.Key, "source_revision": decimal(sourceRevision), "source_actor": actor,
		"alignment_risk": r.Alignment, "protected_strokes": len(r.Evidence),
		"state": r.State, "reason": reason, "guidance": guidance,
		"can_request_merge": !r.CopyOnly && r.Pixel != nil && r.State != "delegated",
	}, nil
}

// Follow-up reads after adoption are common. The UI no longer serves a
// writable review, but the original grantee can still verify its receipt.
func completedMerge(ctx context.Context, tx store.TxAccountScope, s RunStep, id string) (any, error) {
	var rev int64
	var state string
	err := tx.QueryRow(ctx, "creative_image_resolutions", "revision,state", `document_id=$2 AND id=$3 AND state IN ('applied','kept')
 AND EXISTS (SELECT 1 FROM creative_image_edit_plans p WHERE p.account_id=$1 AND p.document_id=$2
 AND p.id=$3 AND p.run_id=$4 AND p.state='applied' AND p.summary->>'strategy'='apply_proposal')`, s.DocumentID, id, s.RunID).Scan(&rev, &state)
	if errors.Is(err, store.ErrNoRows) {
		return nil, ErrResolutionStale
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"resolution_id": id, "at_revision": decimal(rev), "state": state, "can_request_merge": false,
		"confirmed_by": "photographer", "scope": "verified_region_only",
		"reason": "创作者已授权本次合并。服务端已验证并消费该范围，不能再次执行。请根据实际预览版本说明能核实的内容。"}, nil
}

type resolutionRequest struct {
	Op       string `json:"op"`
	ID       string `json:"resolution_id"`
	Strategy string `json:"strategy"`
}

// AgentResolutionInTx handles both the initial request and the trusted
// resumption. The tool supplies no mask, pixels, operation identity or grant.
func AgentResolutionInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	var req resolutionRequest
	if s.DocumentID != in.DocumentID || len(in.Operations) != 1 || creativeops.Decode(in.Operations[0], &req) != nil ||
		req.Op != "resolve_conflict" || req.ID == "" || req.Strategy != "apply_proposal" {
		return out, creativeops.ErrValidation
	}
	scope, err := priorImageRead(ctx, tx, s, int64(in.Revision))
	if err != nil {
		return out, err
	}
	r, err := agentReview(ctx, tx, s, req.ID)
	if err != nil {
		return out, err
	}
	if r.Pixel == nil || r.CopyOnly || int64(in.Revision) != r.At || !scope.layers[r.Base.ID] {
		return out, creativeops.ErrValidation
	}
	read, err := tx.Exists(ctx, "creative_image_agent_reads", `run_id=$2 AND document_id=$3 AND revision=$4 AND resolution_id=$5
 AND event_seq=$6 AND next_event=event_seq AND `+successfulDelivery, s.RunID, s.DocumentID, r.At, r.ID, scope.seq)
	if err != nil {
		return out, err
	}
	if !read {
		return out, creativeops.Explain(creativeops.ErrValidation, "请先用 read_image_doc 携带 resolution_id 核对冲突")
	}
	if in.ResolutionID != "" {
		return r.adoptGrant(ctx, tx, s, in)
	}
	if err = CheckAgentEventHeadInTx(ctx, tx, s, scope.seq); err != nil {
		return out, err
	}
	return r.requestGrant(ctx, tx, s, in, scope.seq)
}

func (r reviewRecord) requestGrant(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit, seq int64) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	exists, err := tx.Exists(ctx, "creative_image_edit_plans", "id=$2", r.ID)
	if err != nil {
		return out, err
	}
	if exists || r.State == "delegated" {
		return out, ErrResolutionStale
	}
	fp, err := in.fingerprint()
	if err != nil {
		return out, err
	}
	var expiry time.Time
	if err = tx.QueryRow(ctx, "creative_image_resolutions", "expires_at", "id=$2 AND document_id=$3", r.ID, r.Doc).Scan(&expiry); err != nil {
		return out, err
	}
	if err = StartRunStepInTx(ctx, tx, s, []string{r.Unit}); err != nil {
		return out, err
	}
	plan := &EditPlanSummary{ID: r.ID, At: decimal(r.At), Run: s.RunID, Targets: []string{r.Base.Name + " · " + r.Base.ID}, Operations: []string{"resolve_conflict"}, State: "open", Strategy: "apply_proposal"}
	err = tx.Insert(ctx, "creative_image_edit_plans", []string{"id", "document_id", "revision", "event_seq", "run_id", "step_id", "digest", "targets", "summary", "expires_at", "state"},
		r.ID, r.Doc, r.At, seq, s.RunID, s.StepID, fp, []string{r.Base.ID}, plan, expiry, "open")
	out.Plan, out.ResolutionID, out.Status = plan, r.ID, "awaiting_approval"
	return out, err
}

// A successful parked result is returned only after the same transaction
// has consumed the photographer's grant. Attest to scope, not visual intent.
type MergeConfirmation struct {
	ConfirmedBy string `json:"confirmed_by"`
	Revision    string `json:"at_revision"`
	Strategy    string `json:"strategy"`
	Face        string `json:"face"`
	Scope       string `json:"scope"`
}

type resolutionGrant struct {
	Candidate  string
	RegionRoot string
}

func (r reviewRecord) adoptGrant(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: r.Doc, ResolutionID: r.ID}
	if in.ResolutionID != r.ID || r.Grant == nil || r.Grantee != s.RunID || r.Strategy != "apply_proposal" || r.Region == "" {
		return out, ErrResolutionStale
	}
	if err := consumeEditPlan(ctx, tx, s, in); err != nil {
		return out, err
	}
	w := reviewedWrite{Agent: s.RunID, Operation: r.Operation, Root: r.Grant.Candidate, RegionRoot: r.Grant.RegionRoot,
		reviewInput: reviewInput{Doc: r.Doc, ID: r.ID, At: in.Revision, Action: "manual", Region: r.Region}}
	result, err := w.apply(ctx, tx, uuid.NewString())
	if err != nil {
		return out, err
	}
	var applied struct {
		State   string   `json:"state"`
		Written string   `json:"written_revision"`
		Actions []string `json:"action_ids"`
	}
	if err = json.Unmarshal(result.Response, &applied); err != nil {
		return out, err
	}
	out.Written, out.Actions, out.Status = applied.Written, applied.Actions, applied.State
	out.Layers = []string{r.Base.ID}
	out.Authorization = &MergeConfirmation{ConfirmedBy: "photographer", Revision: decimal(r.At), Strategy: r.Strategy, Face: r.Face, Scope: "verified_region_only"}
	return out, nil
}

// Transfer the already verified mask and candidate to the exact parked step.
// The only event between read and adoption may be this photographer grant.
func (w *reviewedWrite) bindResolutionGrant(ctx context.Context, tx store.TxAccountScope, r *reviewRecord, seq, current int64) error {
	if w.Action == "revoke" {
		n, err := tx.Update(ctx, "creative_image_edit_plans", "state='revoked'", "id=$2 AND document_id=$3 AND state IN ('open','delegated')", r.ID, r.Doc)
		if err != nil {
			return err
		}
		if n != 1 && r.State != "delegated" {
			return ErrResolutionStale
		}
		return nil
	}
	if w.Action != "delegate" {
		return nil
	}
	if !w.withCandidate() {
		// A stand-alone grant has no authority to release a parked tool.
		parked, err := tx.Exists(ctx, "creative_image_edit_plans", "id=$2", r.ID)
		if err != nil {
			return err
		}
		if parked {
			return creativeops.ErrValidation
		}
		return nil
	}
	if current != r.At {
		return ErrResolutionStale
	}
	n, err := tx.Update(ctx, "creative_image_edit_plans", "state='delegated',event_seq=$6", `id=$2 AND document_id=$3 AND run_id=$4 AND revision=$5 AND event_seq=$7
 AND state='open' AND expires_at>clock_timestamp() AND summary->>'strategy'='apply_proposal'
 AND EXISTS (SELECT 1 FROM creative_image_run_steps p WHERE p.account_id=$1 AND p.document_id=$3 AND p.run_id=$4 AND p.step_id=creative_image_edit_plans.step_id AND p.state='pending')
 AND EXISTS (SELECT 1 FROM creative_agent_runs a WHERE a.account_id=$1 AND a.id=$4 AND a.state IN ('running','waiting_client','queued') AND a.cancel_requested_at IS NULL AND a.deadline_at>clock_timestamp())`,
		r.ID, r.Doc, w.Run, r.At, seq+1, seq)
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrResolutionStale
	}
	if w.Root != "" {
		m, err := readManifest(ctx, tx, w.Root)
		if err != nil {
			return err
		}
		if err = checkSlots(ctx, tx, m); err != nil {
			return err
		}
		_, err = tx.Update(ctx, "creative_image_tiles", "staged_expires_at=GREATEST(staged_expires_at,clock_timestamp()+interval '10 minutes')", `id IN (SELECT tile_id FROM creative_image_manifest_tiles WHERE account_id=$1 AND manifest_id=$2)`, w.Root)
		if err != nil {
			return err
		}
	}
	r.Grant = &resolutionGrant{Candidate: w.Root, RegionRoot: w.RegionRoot}
	return nil
}
