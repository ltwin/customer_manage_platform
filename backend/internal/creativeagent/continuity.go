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
	return digestBytes(b)
}

func (w *requestWindow) remember(chat llmgateway.ChatRequest) {
	*w = requestWindow{model: chat.ModelKey, effort: chat.ReasoningEffort, tools: signature(chat.Tools), messages: make([]string, len(chat.Messages))}
	for j, m := range chat.Messages {
		w.messages[j] = signature(m)
	}
}

func (w *requestWindow) compare(chat llmgateway.ChatRequest, ratio tokenRatio) *windowStats {
	if ratio <= 0 {
		ratio = defaultTokensPerByte
	}
	c := &windowStats{Change: "initial", Transition: w.transition, Reserve: llmgateway.EstimateInputTokens(chat)}
	if len(w.messages) > 0 {
		c.Change = "append"
		c.Definitions = w.tools != signature(chat.Tools)
		for j, prev := range w.messages {
			if j >= len(chat.Messages) {
				c.Change = "shorter"
				c.First = j + 1
				break
			}
			m := chat.Messages[j]
			if prev != "" && prev == signature(m) {
				continue
			}
			c.Change = "message"
			if m.Role == llmgateway.RoleTool {
				c.Change = "tool_result"
			}
			c.First = j + 1
			break
		}
	}
	c.Incremental = c.Change == "append" && !c.Definitions && w.model == chat.ModelKey && w.effort == chat.ReasoningEffort && w.input > 0 && w.transition == ""
	text := toolDefinitionBytes(chat.Tools)
	if c.Incremental {
		text = 0
		c.Estimate = w.input
	}
	metadata, _ := json.Marshal(chat)
	c.Envelope = int64(len(metadata))
	for j, m := range chat.Messages {
		c.Reasoning += len(m.Reasoning)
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
	if w.input <= 0 || w.model != h.held.Model.ModelKey || w.effort != h.held.ReasoningEffort || w.tools != signature(defs) {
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

func (h *runtimeHandler) reclaimableBytes(messages []*schema.Message, measured bool) int {
	saved, last := 0, 0
	for _, m := range messages {
		if m.Role == schema.Assistant {
			last = len(m.ReasoningContent)
			saved += last
		}
	}
	if measured && h.window.output > 0 {
		saved -= max(0, last-h.promptRatio().bytesFor(h.window.output))
	}
	return saved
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
	// Only use an already confirmed earlier input. No summary call, content
	// extraction from private reasoning or synthetic edit/read acknowledgement.
	saved := h.reclaimableBytes(messages, projected > model.InputWindowTokens())
	cueBytes := len(handoffHint) + perMessageOverhead
	if hasWindowCue(messages) {
		cueBytes = 0
	}
	need := text - room + cueBytes
	// Resetting an incremental estimate must not erase a known deficit.
	// The last answer contributed at most its measured output, even if
	// its encrypted transport envelope is many times larger.
	measuredNeed := 0
	if projected > model.InputWindowTokens() {
		measuredNeed = h.promptRatio().bytesFor(projected-model.InputWindowTokens()) + cueBytes + 1
		need = max(need, measuredNeed)
	}
	// Reclaim a useful margin at a hard limit rather than folding on every
	// consecutive turn. Keep an intact newest layer projection when possible.
	if saved < need {
		before := text
		if err := h.foldReads(ctx, messages, need-saved+min(max(0, room/8), 32<<10)); err != nil {
			return nil, err
		}
		now, _ := h.draftSize(messages, false)
		saved += before - (now + toolDefinitionBytes(defs) + hintBytes(hint))
	}
	if measuredNeed > saved {
		return nil, fmt.Errorf("%w: projected=%d required=%d recovered=%d", errTurnWindow, projected, measuredNeed, saved)
	}
	if !force && (saved <= cueBytes || (need <= 0 && saved < min(room/16, 16<<10))) {
		return messages, nil
	}
	for _, m := range messages {
		if m.Role == schema.Assistant {
			m.ReasoningContent = ""
		}
	}
	h.window.transition = why
	// Exactly one bounded orientation cue. It is a framework note, not a
	// creator decision, a credential, a substitute for pixels or a new action.
	if hasWindowCue(messages) {
		return messages, nil
	}
	cue := schema.UserMessage(handoffHint)
	cue.Extra = map[string]any{handoffKey: "1"}
	return append(messages, cue), nil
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
