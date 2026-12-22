package creativeimagedoc

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type AgentReadRequest struct {
	Materials    *MaterialQuery `json:"materials,omitempty"`
	Library      bool           `json:"-"`
	Doc          string         `json:"document_id"`
	Preview      bool           `json:"include_preview"`
	IDs          []string       `json:"layer_ids"`
	After        string         `json:"after_event,omitempty"`
	Run          string         `json:"changes_run_id,omitempty"`
	Cursor       string         `json:"cursor,omitempty"`
	ResolutionID string         `json:"resolution_id,omitempty"`
}

type AgentCollaboration struct {
	ReadID       string       `json:"read_id"`
	Events       []agentEvent `json:"events"`
	Next         string       `json:"next_event"`
	MoreEvents   bool         `json:"has_more"`
	Gap          bool         `json:"history_gap"`
	Decisions    []agentEvent `json:"recent_decisions,omitempty"`
	ResolutionID string       `json:"resolution_id,omitempty"`
	Resolution   any          `json:"resolution,omitempty"`
	*AgentLedger
}

type agentEvent struct {
	Seq        string   `json:"seq"`
	Revision   string   `json:"revision"`
	Actor      string   `json:"actor"`
	Kind       string   `json:"kind"`
	Run        string   `json:"run_id,omitempty"`
	TargetRun  string   `json:"target_run_id,omitempty"`
	Scope      string   `json:"scope,omitempty"`
	Actions    []string `json:"action_ids,omitempty"`
	Targets    []string `json:"target_action_ids,omitempty"`
	Operations []string `json:"operations,omitempty"`
	Units      []string `json:"units,omitempty"`
	Reason     string   `json:"reason,omitempty"`
	Resolution string   `json:"resolution_id,omitempty"`
	Truncated  bool     `json:"targets_truncated,omitempty"`
}

func projectEvent(r store.ImageEventRow) agentEvent {
	e := agentEvent{Seq: decimal(r.Seq), Revision: decimal(r.Revision), Actor: r.Actor, Kind: r.Kind, Run: r.Run, TargetRun: r.DecisionRun, Scope: r.Scope, Resolution: r.ResolutionID}
	if r.ResolutionID != "" && r.Kind == "delegate" {
		e.Reason = "创作者已明确授权本次代办。实际应用以前台工具的采用回执为准。"
	}
	if r.ResolutionID != "" && r.Kind == "revoke" {
		e.Reason = "创作者拒绝或撤回了本次授权，不可继续。"
	}
	if r.ID != "" {
		e.Actions = []string{r.ID}
	}
	units := slices.Concat(r.Changed, r.Removed)
	if r.Layer != "" && len(units) == 0 {
		units = []string{"layer:" + r.Layer + ":" + r.Face}
	}
	for dst, items := range map[*[]string][]string{&e.Targets: r.Targets, &e.Units: units, &e.Operations: r.Operations} {
		if len(items) > 16 {
			items = items[:16]
			e.Truncated = true
		}
		*dst = items
	}
	return e
}

const successfulDelivery = `delivered_by IS NOT NULL AND EXISTS (
 SELECT 1 FROM creative_agent_steps m WHERE m.account_id=$1 AND m.id=creative_image_agent_reads.delivered_by
 AND m.run_id=creative_image_agent_reads.run_id AND m.state='succeeded')`

func deliveredCursor(ctx context.Context, tx store.TxAccountScope, s RunStep) (int64, error) {
	var n int64
	rows, err := tx.QueryPage(ctx, "creative_image_agent_reads", "next_event", `document_id=$2 AND next_event IS NOT NULL AND `+successfulDelivery+` AND run_id IN (
 SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=(
 SELECT conversation_id FROM creative_agent_runs WHERE account_id=$1 AND id=$3))`, []store.OrderBy{{Column: "next_event", Desc: true}}, 1, 0, s.DocumentID, s.RunID)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	if rows.Next() {
		if err = rows.Scan(&n); err != nil {
			return 0, err
		}
	}
	return n, rows.Err()
}

func (out *AgentRead) collaboration(ctx context.Context, tx store.TxAccountScope, s RunStep, cur creativedocument.Current, in AgentReadRequest, head int64, limit int) error {
	out.ReadID = digest(s.RunID, s.StepID)
	if in.Cursor != "" && in.Run == "" {
		return creativeops.Explain(creativeops.ErrValidation, "cursor 需与同一产物清单的 changes_run_id 一起传入，事件翻页请使用 after_event")
	}
	if in.ResolutionID != "" {
		v, err := ExplainResolutionInTx(ctx, tx, s, in.ResolutionID)
		if err != nil {
			return err
		}
		out.ResolutionID, out.Resolution = in.ResolutionID, v
	}
	if in.Run != "" {
		ledger, err := readAgentLedger(ctx, tx, s, cur, in, limit/3)
		if err != nil {
			return err
		}
		out.AgentLedger = ledger
	}
	return out.eventPage(ctx, tx, s, in.After, head, limit)
}

func (out *AgentRead) eventPage(ctx context.Context, tx store.TxAccountScope, s RunStep, after string, head int64, limit int) error {
	at, err := deliveredCursor(ctx, tx, s)
	if err != nil {
		return err
	}
	if after != "" {
		n, err := strconv.ParseInt(after, 10, 64)
		if err != nil || n < 0 || decimal(n) != after {
			return creativeops.ErrValidation
		}
		if n > at {
			return creativeops.Explain(ErrResolutionStale, "上页尚未确认，请省略 after_event 从已读处继续。")
		}
		at = n
	}
	if at > head {
		return ErrResolutionStale
	}
	if at > 0 {
		// Carry decisions across compaction even when there are no new events.
		facts, err := tx.ImageDecisionsThrough(ctx, s.DocumentID, at, 8)
		if err != nil {
			return err
		}
		for _, r := range facts {
			out.Decisions = append(out.Decisions, projectEvent(r))
		}
		slices.Reverse(out.Decisions)
	}
	events, err := tx.ImageEventsAfter(ctx, s.DocumentID, at, 100)
	if err != nil {
		return err
	}
	out.Events = []agentEvent{}
	size := 0
	for _, r := range events {
		if r.Seq != at+1 {
			out.Gap = true
			break
		}
		e := projectEvent(r)
		data, err := json.Marshal(e)
		if err != nil {
			return err
		}
		if size > 0 && size+len(data) > limit/4 {
			break
		}
		out.Events = append(out.Events, e)
		size += len(data)
		at = r.Seq
	}
	out.Next = decimal(at)
	out.MoreEvents = at < head
	if out.MoreEvents && len(events) < 100 && len(events) == len(out.Events) {
		out.Gap = true
	}
	return nil
}

// Compare the actual outbound projection, not a call id or an untrusted
// cursor. The gateway may strip the optional preview when its budget is full.
func ImageProjectionDigest(body string) string {
	var v map[string]any
	if json.Unmarshal([]byte(body), &v) != nil || v["next_event"] == nil || v["document_id"] == nil {
		return ""
	}
	delete(v, "preview_content_revision_id")
	delete(v, "thumbnail_omitted")
	return digest(v)
}
func (out *AgentRead) recordDeliveryOffer(ctx context.Context, tx store.TxAccountScope, run, step, result string, seq int64, preview *string) error {
	next, err := strconv.ParseInt(out.Next, 10, 64)
	if err != nil || next > seq || next < 0 {
		return creativeops.ErrValidation
	}
	var plan, token *string
	var entries *int
	if out.AgentLedger != nil {
		plan, token, entries = &out.PlanID, &out.Token, &out.Count
	}
	var materialRead []byte
	if out.Materials != nil {
		materialRead, err = json.Marshal(out.Materials.evidence(preview))
		if err != nil {
			return err
		}
	}
	return tx.Insert(ctx, "creative_image_agent_reads", []string{"material_read", "run_id", "step_id", "document_id", "revision", "event_seq", "layer_ids", "preview_content_revision_id", "next_event", "projection_digest", "resolution_id", "plan_id", "entries_read", "read_token"}, materialRead, run, step, out.DocumentID, int64(out.Revision), seq, out.DetailIDs, preview, next, ImageProjectionDigest(result), out.ResolutionID, plan, entries, token)
}

func CheckAgentEventHeadInTx(ctx context.Context, tx store.TxAccountScope, s RunStep, seq int64) error {
	head, err := tx.ImageEventHead(ctx, s.DocumentID)
	if err != nil {
		return err
	}
	if head != seq {
		return ErrResolutionStale
	}
	return nil
}

// Check exact retries and structured effects under the head lock, even on
// adoption after rendering. Task id, base revision and wait mode can all
// change on retry. Only an explicit reapply clears a previous veto.
func authorizedIntent(ctx context.Context, tx store.TxAccountScope, s RunStep, region string, effects []string) (string, error) {
	if s.StepID == "" {
		return "", nil
	}
	var raw []byte
	var key string
	if err := tx.QueryRow(ctx, "creative_agent_steps", "tool_key,input", "id=$2 AND run_id=$3 AND kind='tool'", s.StepID, s.RunID).Scan(&key, &raw); err != nil {
		return "", err
	}
	var call struct{ Arguments map[string]any }
	if json.Unmarshal(raw, &call) != nil || call.Arguments == nil {
		return "", creativeops.ErrValidation
	}
	if err := expandImageFields(key, call.Arguments); err != nil {
		return "", err
	}
	delete(call.Arguments, "based_on_revision")
	delete(call.Arguments, "run_in_background")
	fp := digest(key, call.Arguments)
	if region != "" {
		fp = digest(fp, region)
	}
	return checkActionIntent(ctx, tx, s, fp, effects)
}

func checkActionIntent(ctx context.Context, tx store.TxAccountScope, s RunStep, fp string, effects []string) (string, error) {
	blocked, err := tx.Exists(ctx, "creative_image_actions", `document_id=$2 AND (agent_intent=$3 OR agent_effects && $4::text[]) AND (
 SELECT e.kind FROM creative_image_collaboration_events e
 WHERE e.account_id=$1 AND e.document_id=$2 AND creative_image_actions.action_id=ANY(e.target_action_ids)
 AND e.kind IN ('revert','reapply') ORDER BY e.seq DESC LIMIT 1)='revert'`, s.DocumentID, fp, effects)
	if err != nil {
		return "", err
	}
	if blocked {
		return "", creativeops.Explain(creativeops.ErrValidation, "这项改动已被撤回。请保留当前结果，只有创作者明确要求时才可读取原产物清单并申请 reapply_run 重新应用。")
	}
	return fp, nil
}
