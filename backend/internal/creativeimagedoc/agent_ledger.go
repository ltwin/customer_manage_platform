package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Unlike the human restore view, tool results do not carry manifests,
// per-unit revision maps or other unbounded restore payloads.
type AgentLedger struct {
	Run       string        `json:"changes_run_id"`
	PlanID    string        `json:"plan_id"`
	Current   string        `json:"current_revision"`
	Pending   int           `json:"pending_count"`
	Truncated bool          `json:"truncated"`
	Sealed    bool          `json:"sealed"`
	Entries   []ledgerEntry `json:"entries"`
	Count     int           `json:"entries_read"`
	Cursor    string        `json:"next_cursor,omitempty"`
	Token     string        `json:"read_token"`
}
type ledgerEntry struct {
	Key          string            `json:"key"`
	Name         string            `json:"name"`
	Status       string            `json:"status"`
	Change       string            `json:"change"`
	Revision     string            `json:"revision,omitempty"`
	Target       map[string]string `json:"target"`
	Dependencies []string          `json:"dependencies"`
	Blocked      *RunBlock         `json:"blocked,omitempty"`
}

func conversationPlan(ctx context.Context, tx store.TxAccountScope, s RunStep, cur creativedocument.Current, target string) (*runPlan, error) {
	ok, err := tx.Exists(ctx, "creative_agent_runs", `id=$2 AND conversation_id=(SELECT conversation_id FROM creative_agent_runs WHERE account_id=$1 AND id=$3)`, target, s.RunID)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, store.ErrCreativeAccessDenied
	}
	return projectRun(ctx, tx, cur, target)
}

func pageEvidence(ctx context.Context, tx store.TxAccountScope, s RunStep, plan, token string) (int, error) {
	var count int
	err := tx.QueryRow(ctx, "creative_image_agent_reads", "entries_read", `run_id=$2 AND document_id=$3 AND plan_id=$4 AND read_token=$5 AND `+successfulDelivery, s.RunID, s.DocumentID, plan, token).Scan(&count)
	if errors.Is(err, store.ErrNoRows) {
		return 0, ErrResolutionStale
	}
	return count, err
}

// Each page's receipt is also the only cursor into the next page. Its count
// proves a delivered prefix of this exact plan, including pending entries.
func readAgentLedger(ctx context.Context, tx store.TxAccountScope, s RunStep, cur creativedocument.Current, in AgentReadRequest, budget int) (*AgentLedger, error) {
	p, err := conversationPlan(ctx, tx, s, cur, in.Run)
	if err != nil {
		return nil, err
	}
	a := &AgentLedger{Run: in.Run, PlanID: p.PlanID, Current: p.Current, Pending: p.Pending, Sealed: p.Sealed, Truncated: p.Truncated, Entries: []ledgerEntry{}, Token: "read_" + uuid.NewString()}
	if in.Cursor != "" {
		a.Count, err = pageEvidence(ctx, tx, s, p.PlanID, in.Cursor)
		if err != nil {
			return nil, err
		}
		if a.Count >= len(p.Entries) {
			return nil, ErrResolutionStale
		}
	}
	for _, e := range p.Entries[a.Count:] {
		entry := ledgerEntry{e.Key, e.Name, e.Status, e.Change, e.Revision, e.Target, slices.Concat(e.Units, e.event.HardReads), e.Blocked}
		data, err := json.Marshal(entry)
		if err != nil {
			return nil, err
		}
		if len(data) > budget || len(a.Entries) >= runPageSize {
			if len(a.Entries) == 0 {
				return nil, creativeops.Explain(creativeops.ErrValidation, "此项依赖较多，请在产物清单中核对")
			}
			a.Cursor = a.Token
			break
		}
		budget -= len(data)
		a.Entries = append(a.Entries, entry)
		a.Count++
	}
	return a, nil
}

func singleOperation(in AgentEdit) string {
	var v struct {
		Op string `json:"op"`
	}
	if len(in.Operations) == 1 && json.Unmarshal(in.Operations[0], &v) == nil {
		return v.Op
	}
	return ""
}

type ledgerDecision struct {
	Op    string   `json:"op"`
	Run   string   `json:"run_id"`
	Plan  string   `json:"plan_id"`
	Token string   `json:"read_token"`
	Scope string   `json:"scope"`
	Keys  []string `json:"keys"`
}

func (v ledgerDecision) verify(ctx context.Context, tx store.TxAccountScope, s RunStep, p *runPlan) error {
	if v.Plan != p.PlanID || v.Token == "" || v.Keys == nil || len(v.Keys) > historyLimit || p.Truncated || v.Run == s.RunID ||
		(v.Scope != "entries" && v.Scope != "run") {
		return ErrResolutionStale
	}
	n, err := pageEvidence(ctx, tx, s, p.PlanID, v.Token)
	if err != nil {
		return err
	}
	if n > len(p.Entries) || v.Scope == "run" && n != len(p.Entries) {
		return ErrResolutionStale
	}
	seen := map[string]bool{}
	for _, e := range p.Entries[:n] {
		seen[e.Key] = true
	}
	for _, k := range v.Keys {
		if !seen[k] {
			return ErrResolutionStale
		}
	}
	if v.Scope == "run" && len(v.Keys) != len(p.keys(v.Op == "reapply_run")) {
		return ErrResolutionStale
	}
	return nil
}

func agentRunDecision(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit, cur creativedocument.Current) (AgentEditResult, error) {
	out := AgentEditResult{DocumentID: s.DocumentID}
	var v ledgerDecision
	if err := creativeops.Decode(in.Operations[0], &v); err != nil {
		return out, err
	}
	p, err := conversationPlan(ctx, tx, s, cur, v.Run)
	if err != nil {
		return out, err
	}
	if cur.Revision != int64(in.Revision) {
		return out, ErrResolutionStale
	}
	if err = v.verify(ctx, tx, s, p); err != nil {
		return out, err
	}
	action := strings.TrimSuffix(v.Op, "_run")
	if !p.onlyMaterialKeys(v.Keys) {
		sel, readErr := AgentSelectionInTx(ctx, tx, s.RunID)
		if readErr != nil {
			return out, readErr
		}
		if sel != nil && sel.Usage == "limited" {
			return out, store.ErrCreativeAccessDenied
		}
	}
	if in.ResolutionID == "" {
		return p.requestDecision(ctx, tx, s, in, v, action)
	}
	if err = consumeEditPlan(ctx, tx, s, in); err != nil {
		return out, err
	}
	d := decisionInput{DocumentID: s.DocumentID, RunID: v.Run, PlanID: p.PlanID, At: in.Revision, Seq: p.Seq, Scope: v.Scope, Action: action, Keys: v.Keys, agent: s.RunID}
	result, err := p.decide(ctx, tx, "agent_"+digest(s.RunID, s.StepID), d)
	if err != nil {
		return out, err
	}
	var reply struct {
		Revision string
		State    string
	}
	if err = json.Unmarshal(result.Response, &reply); err != nil {
		return out, err
	}
	out.Written, out.Status = reply.Revision, reply.State
	return out, nil
}

func (p *runPlan) requestDecision(ctx context.Context, tx store.TxAccountScope, s RunStep, in AgentEdit, v ledgerDecision, action string) (AgentEditResult, error) {
	var targets []string
	if len(v.Keys) == 0 {
		if v.Scope != "run" || action != "revert" || p.Sealed || p.Pending == 0 {
			return AgentEditResult{}, ErrResolutionStale
		}
	} else {
		selected, err := p.selectEntries(v.Keys, action)
		if err != nil {
			return AgentEditResult{}, err
		}
		for _, e := range selected {
			if len(targets) == 12 {
				targets = append(targets, fmt.Sprintf("另有 %d 项", len(selected)-12))
				break
			}
			targets = append(targets, fmt.Sprintf("第 %s 版 · %s", e.Revision, e.Name))
		}
	}
	verb := "撤回"
	if action == "reapply" {
		verb = "重新应用"
	}
	label := fmt.Sprintf("%s %d 项已核对的改动", verb, len(v.Keys))
	if v.Scope == "run" && action == "revert" {
		label += fmt.Sprintf("，并停止本轮 %d 项待写入任务", p.Pending)
	}
	targets = append(targets, "来源运行 "+v.Run)
	plan := &EditPlanSummary{ID: "res_edit_" + uuid.NewString(), At: p.Current, State: "open", Targets: targets, Operations: []string{label}}
	return parkEditSummary(ctx, tx, s, in, agentBatch{Touched: []string{"*"}, LayerIDs: v.Keys}, p.head, plan)
}
