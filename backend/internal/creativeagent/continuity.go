package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// Model-step diagnostics never contain prompts, image locators or reasoning.
// Provider observations are independent of local comparisons. nil means unknown.
type windowStats struct {
	Change      string `json:"change"`
	First       int    `json:"first,omitempty"` // one based
	Definitions bool   `json:"definitions_changed,omitempty"`
	Estimate    int    `json:"estimated_input"`
	Incremental bool   `json:"incremental,omitempty"`
	Reserve     int64  `json:"reserve"`
	Reasoning   int    `json:"reasoning_bytes,omitempty"`
	Primary     bool   `json:"primary_deployment,omitempty"`
	Envelope    int64  `json:"envelope_bytes"`
	Transition  string `json:"transition,omitempty"`
	Mismatches  *int   `json:"provider_prefix_mismatches,omitempty"`
	Encoded     int    `json:"encoded_bytes,omitempty"`
	Cached      *int64 `json:"cached_tokens,omitempty"`
	Output      *int64 `json:"output_tokens,omitempty"`
}

// Only signatures of the immediately preceding request survive in memory.
// They can select a measurement baseline, never authorize any content.
type requestWindow struct {
	model, effort, tools string
	messages             []string
	input                int
	output               int
	transition           string
}

func signature(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	// Only these two projections contain raw JSON. Normalize object keys
	// and exact numbers after PostgreSQL JSONB, preserving array order.
	switch msg := v.(type) {
	case llmgateway.Message:
		if len(msg.ToolCalls) == 0 {
			return digestBytes(b)
		}
	case []llmgateway.ToolDefinition:
	default:
		return digestBytes(b)
	}
	canonical, err := llmgateway.ReplayJSON(b)
	if err != nil {
		return ""
	}
	return digestBytes(canonical)
}

func (w *requestWindow) remember(chat llmgateway.ChatRequest) {
	*w = requestWindow{model: chat.ModelKey, effort: chat.ReasoningEffort, tools: signature(chat.Tools), messages: make([]string, len(chat.Messages))}
	for j, m := range chat.Messages {
		w.messages[j] = signature(m)
	}
}

// Old rows and unknown routes still provide order and attachment evidence.
// Only matching, successful measurements can seed an incremental estimate.
func (h *runtimeHandler) restoreWindowUsage(input *int64, stats *windowStats) {
	h.window.input, h.window.output = 0, 0
	if stats == nil || !stats.Primary || input == nil || *input <= 0 || h.held.FrozenSnapshot.DeploymentKey == "" || h.held.FrozenSnapshot.DeploymentKey != h.held.Model.DeploymentKey {
		return
	}
	h.window.input = int(*input)
	if stats.Output != nil && *stats.Output > 0 {
		h.window.output = int(*stats.Output)
	}
}

func (w *requestWindow) comparePrefix(chat llmgateway.ChatRequest, c *windowStats) {
	if len(w.messages) == 0 {
		return
	}
	c.Change = "append"
	c.Definitions = w.tools == "" || w.tools != signature(chat.Tools)
	for j, prev := range w.messages {
		if j >= len(chat.Messages) {
			c.Change, c.First = "shorter", j+1
			return
		}
		m := chat.Messages[j]
		if prev != "" && prev == signature(m) {
			continue
		}
		c.Change, c.First = "message", j+1
		if m.Role == llmgateway.RoleTool {
			c.Change = "tool_result"
		}
		return
	}
}

func (w *requestWindow) compare(chat llmgateway.ChatRequest, ratio tokenRatio) *windowStats {
	if ratio <= 0 {
		ratio = defaultTokensPerByte
	}
	c := &windowStats{Change: "initial", Transition: w.transition, Reserve: llmgateway.EstimateInputTokens(chat)}
	w.comparePrefix(chat, c)
	c.Incremental = c.Change == "append" && !c.Definitions && w.model == chat.ModelKey && w.effort == chat.ReasoningEffort && w.input > 0 && w.transition == ""
	text := toolDefinitionBytes(chat.Tools)
	if c.Incremental {
		text = 0
		c.Estimate = w.input
	}
	if metadata, err := json.Marshal(chat); err == nil {
		c.Envelope = int64(len(metadata))
	} else {
		// The dispatch validator rejects malformed JSON. Do not reuse a
		// baseline for a request we could not encode.
		c.Incremental = false
		c.Estimate = 0
		text = toolDefinitionBytes(chat.Tools)
	}
	for j, m := range chat.Messages {
		c.Reasoning += max(0, len(m.Reasoning)-len(llmgateway.WindowReplayMetadata(m.Reasoning)))
		for _, b := range m.Blocks {
			if b.Image != nil {
				c.Envelope += 4 * ((b.Image.ByteSize + 2) / 3)
			}
		}
		if !c.Incremental || j >= len(w.messages) {
			n, images := messageBytes(m)
			if c.Incremental && j == len(w.messages) && m.Role == llmgateway.RoleAssistant && w.output > 0 {
				// Measured completion already includes the assistant text,
				// its calls and any billed reasoning. Never add cached input twice.
				c.Estimate += w.output
				n = 0
			}
			text += n
			c.Estimate += images * imageInputTokens
		}
	}
	c.Estimate += ratio.tokens(text)
	return c
}

// A regenerated, identical capacity notice should stay where it was first
// delivered. Never move a changed notice, a user's message or part of a batch.
func (w *requestWindow) pinOmission(messages []llmgateway.Message, start int) {
	for j := len(messages) - 1; j >= start; j-- {
		m := messages[j]
		if m.Role != llmgateway.RoleUser || len(m.Blocks) != 2 || m.Blocks[0].Text != omissionLabel {
			continue
		}
		digest := signature(m)
		if digest == "" {
			return
		}
		for k := 0; k < min(j, len(w.messages)); k++ {
			if w.messages[k] == digest {
				copy(messages[k+1:j+1], messages[k:j])
				messages[k] = m
				return
			}
			if signature(messages[k]) != w.messages[k] {
				return
			}
		}
		return
	}
}

var (
	errTurnReserve  = fmt.Errorf("%w: request reserve", ErrLimit)
	errTurnWindow   = fmt.Errorf("%w: model input", ErrLimit)
	errTurnMessages = fmt.Errorf("%w: message count", ErrLimit)
)

func (h *runtimeHandler) windowLimit(chat llmgateway.ChatRequest, excess int) error {
	reason := ErrLimit
	if len(h.window.messages) > 0 {
		reason = errTurnWindow
		if llmgateway.EstimateInputTokens(chat) > int64(requestByteCeiling(h.service.limits, h.held.Model)) {
			reason = errTurnReserve
		}
	}
	return fmt.Errorf("%w: excess=%d messages=%d reserve=%d", reason, excess, len(chat.Messages), llmgateway.EstimateInputTokens(chat))
}

// This boundary occurs after collecting tool answers, before declaring fewer
// tools or binding any images. The real dispatch still checks for prepared
// journal entries under the run lock. Never compact a partial parallel batch.
func closedWindow(messages []*schema.Message) bool {
	outstanding := map[string]bool{}
	for _, m := range messages {
		if m.Extra["creative_history_group"] != nil {
			continue
		}
		if m.Role == schema.Tool {
			if !outstanding[m.ToolCallID] {
				return false
			}
			delete(outstanding, m.ToolCallID)
		}
		for _, c := range m.ToolCalls {
			outstanding[c.ID] = true
		}
	}
	return len(outstanding) == 0
}

const handoffHint = "本轮上下文已整理。继续原委托，以最新补充和手修为准。按已完成的回执接续，不重复执行。写入前核对目标版本和必要画面，缺失时按引用取回。"
const handoffKey = "creative_window_boundary"

// Include the newly completed batch, user supplements and prospective
// images. The draft can overestimate repeated pictures; the final gate uses
// the exact bound prefix. A model switch or changed definitions resets it.
func (h *runtimeHandler) projectedUse(messages []*schema.Message, defs []llmgateway.ToolDefinition) int {
	w := &h.window
	if w.input <= 0 || w.model != h.held.Model.ModelKey || w.effort != h.held.ReasoningEffort || w.tools == "" || w.tools != signature(defs) {
		return 0
	}
	for j := len(messages) - 1; j >= 0; j-- {
		if messages[j].Role != schema.Assistant {
			continue
		}
		if messages[j].Extra["creative_history_group"] != nil {
			return 0
		}
		if w.output > 0 {
			j++
		}
		text, images := h.draftSize(messages[j:], false)
		if images > 0 {
			_, previous := h.draftSize(messages[:j], false)
			_, all := h.draftSize(messages, false)
			images = max(0, all-previous)
		}
		return w.input + w.output + h.promptRatio().tokens(text) + images*imageInputTokens
	}
	return 0
}

func (h *runtimeHandler) promptRatio() tokenRatio {
	if h.measure.Ratio > 0 {
		return h.measure.Ratio
	}
	return defaultTokensPerByte
}

// Work only on a candidate. The gateway separates the replayable sequence
// from private reasoning. Its local envelope is not a measured token credit.
func clearWindowReasoning(messages []*schema.Message) int {
	saved := 0
	for _, m := range messages {
		if m.Role != schema.Assistant || m.ReasoningContent == "" {
			continue
		}
		before := len(m.ReasoningContent)
		m.ReasoningContent = llmgateway.WindowReplayMetadata(m.ReasoningContent)
		saved += before - len(m.ReasoningContent)
	}
	return saved
}

func withWindowCue(messages []*schema.Message) []*schema.Message {
	if hasWindowCue(messages) {
		return messages
	}
	cue := schema.UserMessage(handoffHint)
	cue.Extra = map[string]any{handoffKey: "1"}
	return append(messages, cue)
}

func (h *runtimeHandler) beginPromptWindow(ctx context.Context, messages []*schema.Message, defs []llmgateway.ToolDefinition, hint string) ([]*schema.Message, error) {
	if h.preDiscovery || len(h.window.messages) == 0 {
		return messages, nil
	}
	limits, model := h.service.limits, h.held.Model
	text, images := h.draftSize(messages, false)
	text += toolDefinitionBytes(defs) + hintBytes(hint)
	ceiling := requestByteCeiling(limits, model)
	reserve := text + routeReserve(model.ModelKey) + images*imageHold
	percent := limits.AutoCompactPercent
	if percent <= 0 {
		percent = 100
	}
	room := h.textRoom(images)
	force := h.service.testFirstHandoff && !hasWindowCue(messages)
	projected := h.projectedUse(messages, defs)
	why := ""
	switch {
	case force:
		why = "trial"
	case reserve*100 >= ceiling*percent:
		why = "reserve"
	case text*100 >= room*percent:
		why = "input_estimate"
	case projected >= model.InputWindowTokens()*percent/100:
		why = "measured"
	case len(messages) > requestMessageCap:
		why = "messages"
	default:
		return messages, nil
	}
	if !closedWindow(messages) {
		return nil, errCheckpointJournal
	}
	candidate := copyForPrompt(messages)
	saved := clearWindowReasoning(candidate)
	cueBytes := len(handoffHint) + perMessageOverhead
	if hasWindowCue(messages) {
		cueBytes = 0
	}
	need := text - room + cueBytes
	// A high measured input can include provider-specific overhead. Only
	// visible, delivered reads can offset a measured deficit. Reclaiming
	// opaque bytes helps the local reserve but proves no token reduction.
	measuredNeed := 0
	if projected > model.InputWindowTokens() {
		measuredNeed = h.promptRatio().bytesFor(projected-model.InputWindowTokens()) + cueBytes + 1
	}
	reclaimed := 0
	if missing := max(need-saved, measuredNeed); missing > 0 {
		if err := h.foldReads(ctx, candidate, missing+min(max(0, room/8), 32<<10)); err != nil {
			return nil, err
		}
		now, _ := h.draftSize(candidate, false)
		reclaimed = text - saved - (now + toolDefinitionBytes(defs) + hintBytes(hint))
	}
	// Draft estimates cannot reject a request. Keep the original prefix on
	// an inconclusive trial; TurnKey checks it after actual image binding,
	// current consent, notice insertion and stable tool selection.
	if reclaimed < measuredNeed || !force && (saved+reclaimed <= cueBytes || (need <= 0 && measuredNeed == 0 && saved+reclaimed < min(room/16, 16<<10))) {
		return messages, nil
	}
	h.window.transition = why
	return withWindowCue(candidate), nil
}

// A paid turn may outlive the framework checkpoint that preceded it. Apply
// only the recorded boundary to that state. Never promote wire attachments,
// redactions, system hints or claims of delivery into framework input.
func restoreWindowBoundary(messages []*schema.Message, sent []llmgateway.Message) []*schema.Message {
	next := copyForPrompt(messages)
	clearWindowReasoning(next)
	byCall := make(map[string]*schema.Message)
	names := toolNameMap(next)
	for _, m := range next {
		if m.Role == schema.Tool && m.Extra["creative_history_group"] == nil {
			byCall[m.ToolCallID] = m
		}
	}
	for _, m := range sent {
		target := byCall[m.ToolCallID]
		if target == nil || m.Role != llmgateway.RoleTool || len(m.Blocks) == 0 || m.Blocks[0].Kind != llmgateway.BlockText {
			continue
		}
		var marker struct {
			Shortened bool   `json:"shortened"`
			Source    string `json:"source_tool"`
			Item      string `json:"item_id"`
			Step      string `json:"step_id"`
		}
		body := m.Blocks[0].Text
		if len(body) < len(target.Content) && json.Unmarshal([]byte(body), &marker) == nil && marker.Shortened && marker.Item != "" && marker.Step != "" && marker.Source != "" && marker.Source == names[m.ToolCallID] {
			target.Content = body
		}
	}
	return withWindowCue(next)
}

func hasWindowCue(messages []*schema.Message) bool {
	for _, m := range messages {
		if m.Extra[handoffKey] != nil {
			return true
		}
	}
	return false
}

func checkMeasuredWindow(s *windowStats, limit int) error {
	// A transport label or an extra bound image may put an otherwise
	// irreducible prefix over the limit. Never pay for a knowingly oversized
	// call or re-dispatch the same batch.
	if s.Incremental && s.Estimate > limit {
		return fmt.Errorf("%w: estimated=%d limit=%d", errTurnWindow, s.Estimate, limit)
	}
	return nil
}
