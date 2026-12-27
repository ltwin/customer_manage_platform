//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent/subagent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func delegationDefinition(reg childRegistry) agentToolDefinition {
	return agentToolDefinition{
		entry:     ToolEntry{Key: delegateTool, Version: 1, DisplayName: "委托子代理", EffectClass: "read_only"},
		resources: func(string, map[string][]string, bool) []resource { return []resource{{keyRun, true}} },
		bind:      func(h *runtimeHandler) tool.InvokableTool { return &delegationTool{h, reg} },
	}
}

type childStage struct {
	subagent.Stage
	Image     *llmgateway.ImageInput
	SetImages []*llmgateway.ImageInput
	Revisions []string
}

// No parent callbacks, history, title, tools or stream are attached. The
// accounting group is intentionally shared and the key is stable on replay.
func (w *childWork) executeStage(ctx context.Context, s childStage) (string, error) {
	h := w.h
	held := h.held
	if w.stages >= 4 || w.Parent != held.RunID || w.ID == "" || w.ID != toolStepFrom(ctx) {
		return "", ErrRunState
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	key := w.Key(w.stages)
	turn := 0
	admit := func(tx store.TxAccountScope) error { return w.admit(ctx, tx, s) }
	if err := h.scope.WithTxScope(ctx, admit); err != nil {
		return "", err
	}
	m, err := h.service.gateway.NewEinoModel(llmgateway.ModelSession{
		RequireTool: held.Model.Capability.ToolChoice,
		CallSession: llmgateway.CallSession{
			Scope: h.scope, Limits: func(tx store.TxAccountScope) llmgateway.LimitView { return tx.LLMLimitView() },
			CallerService: callerService, CallerGroupID: held.RunID, GroupDeadline: held.Deadline,
			ModelKey: held.Model.ModelKey, ReasoningEffort: held.ReasoningEffort,
			OutputLimit: min(4096, held.Model.Capability.MaxOutputTokens), Deadline: held.Deadline,
			Prelock: func(ctx context.Context, tx store.TxAccountScope) error { return tx.LockCreativeWrite(ctx) },
			Admit:   admit,
		},
		BindMessages: func(_ context.Context, _ []*schema.Message, m []llmgateway.Message) ([]llmgateway.Message, error) {
			if len(m) != 2+2*turn || m[0].Role != llmgateway.RoleSystem || m[1].Role != llmgateway.RoleUser {
				return nil, ErrRunState
			}
			for _, im := range s.SetImages {
				m[1].Blocks = append(m[1].Blocks, llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: im})
			}
			if s.Image != nil {
				m[1].Blocks = append(m[1].Blocks, llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: s.Image})
			}
			return m, nil
		},
		TurnKey: func(_ context.Context, chat llmgateway.ChatRequest) (string, error) {
			if !stageToolsMatch(s.Stage, chat.Tools) {
				return "", ErrRunState
			}
			current := key
			if turn > 0 {
				current += "/" + strconv.Itoa(turn)
			}
			turn++
			b, e := json.Marshal(chat)
			if e != nil {
				return "", e
			}
			return current, checkPromptEnvelope(chat, len(b))
		},
	})
	if err != nil {
		return "", err
	}
	out, err := w.Run(ctx, m, s.Stage)
	if err != nil {
		return "", err
	}
	// Also applies to a replayed result, which needs no new dispatch permit.
	if err = h.scope.WithTxScope(ctx, admit); err != nil {
		return "", err
	}
	for _, id := range s.Revisions {
		if !slices.Contains(w.sources, id) {
			w.sources = append(w.sources, id)
		}
	}
	w.stages++
	return out, nil
}

func (w *childWork) admit(ctx context.Context, tx store.TxAccountScope, s childStage) error {
	h := w.h
	consent, err := h.service.admitDispatchConsentInTx(ctx, tx, h.held, slices.Concat(h.revisions, s.Revisions))
	if err != nil {
		return err
	}
	ok, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND id=$3 AND kind='tool' AND tool_key=$4 AND state='prepared'", w.Parent, w.ID, delegateTool)
	if err != nil {
		return err
	}
	if !ok || !h.allowed(delegateTool) {
		return ErrRunState
	}
	if !consentHas(consent, "text") {
		return ErrEgressRequired
	}
	if len(s.Revisions) > 0 && !consentHas(consent, "canvas_metadata") {
		return ErrEgressRequired
	}
	if (s.Image != nil || len(s.SetImages) > 0) && (!h.held.Model.Capability.ImageInput || !consentHas(consent, "image_preview") || !consentHas(consent, "canvas_metadata")) {
		return ErrEgressRequired
	}
	if len(s.SetImages) > 0 {
		if len(s.Revisions) != len(s.SetImages) {
			return ErrEgressRequired
		}
		for i, id := range s.Revisions {
			if s.SetImages[i].RevisionID != id {
				return ErrEgressRequired
			}
			if err := requireSetImage(ctx, tx, w.Parent, id); err != nil {
				return err
			}
		}
		return nil
	}
	for _, id := range s.Revisions {
		current, e := tx.Exists(ctx, "creative_nodes", "content_revision_id=$2 AND canvas_id IN (SELECT canvas_id FROM creative_agent_runs WHERE account_id=$1 AND id=$3)", id, w.Parent)
		if e != nil {
			return e
		}
		if !current {
			return ErrEgressRequired
		}
		if _, e := sourceText(ctx, tx, id, consent); e != nil {
			return e
		}
	}
	return nil
}

func stageToolsMatch(stage subagent.Stage, tools []llmgateway.ToolDefinition) bool {
	if stage.Reader == nil {
		return len(tools) == 1 && tools[0].Name == stage.Report.Name
	}
	if len(tools) != 2 {
		return false
	}
	first, second := tools[0].Name, tools[1].Name
	if second == stage.Report.Name {
		first, second = second, first
	}
	return first == stage.Report.Name && second == stage.Reader.Schema.Name
}
