package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Only read payloads are replaceable. Writes, interruptions, plans, loaded
// instructions and images with their own multi-attachment protocol stay intact.
func (s *Service) foldableReads() map[string]bool {
	reads := map[string]bool{}
	for _, d := range s.toolDefinitions() {
		switch d.entry.Key {
		case loadSkillTool, readAssetTool, renderViewTool, inspectImageTool, getImageSelectionTool, recallViewsTool:
			continue
		}
		if d.entry.EffectClass == "read_only" {
			reads[d.entry.Key] = true
		}
	}
	return reads
}

type oldRead struct {
	step, item string
}

// Match a prior, successful *model input*, not just a tool marked complete.
// Called only under pressure, in the bound run. A fresh or redacted result,
// or a page not actually sent, cannot acquire a retrieval marker here.
func (h *runtimeHandler) priorReads(ctx context.Context, messages []*schema.Message) (map[string]oldRead, error) {
	if h.current == nil || !h.allowed(readResultTool) {
		return nil, nil
	}
	step, _ := h.current.get()
	if step == "" {
		return nil, nil
	}
	reads := h.service.foldableReads()
	names := toolNameMap(messages)
	candidates := map[string]string{}
	for _, m := range messages {
		if m.Role != schema.Tool || m.Extra["creative_history_group"] != nil || len(m.Content) <= 1024 || !reads[names[m.ToolCallID]] {
			continue
		}
		if names[m.ToolCallID] == readImageDocTool && creativeimagedoc.ImageProjectionDigest(m.Content) == "" {
			continue
		}
		candidates[m.ToolCallID] = m.Content
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	out := map[string]oldRead{}
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var raw []byte
		err := tx.QueryRow(ctx, "creative_agent_steps", "input", "run_id=$2 AND id=$3 AND kind='model' AND state='succeeded'", h.held.RunID, step).Scan(&raw)
		if errors.Is(err, store.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var prev llmgateway.ChatRequest
		if err = json.Unmarshal(raw, &prev); err != nil {
			return err
		}
		parents := deliveredParents(prev.Messages, names, candidates)
		if len(parents) == 0 {
			return nil
		}
		rows, err := tx.Query(ctx, "creative_agent_steps", "id,parent_model_step_id,tool_call_index,tool_key,output", `run_id=$2 AND parent_model_step_id=ANY($3::text[]) AND kind='tool' AND state='succeeded' AND retry_of_step_id IS NULL
 AND EXISTS (SELECT 1 FROM creative_agent_context_items x WHERE x.account_id=$1 AND x.run_id=$2 AND x.source_step_id_snapshot=creative_agent_steps.id AND x.id=creative_agent_steps.output->>'item_id' AND x.retained_until>clock_timestamp())`, h.held.RunID, parents)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var id, parent, name string
			var index int
			var payload []byte
			if err = rows.Scan(&id, &parent, &index, &name, &payload); err != nil {
				return err
			}
			call := runtimeCallID(parent, index)
			var p toolProjection
			if names[call] == name && candidates[call] != "" && json.Unmarshal(payload, &p) == nil && p.Result == candidates[call] && p.ItemID != "" {
				out[call] = oldRead{id, p.ItemID}
			}
		}
		return rows.Err()
	})
	return out, err
}

func deliveredParents(sent []llmgateway.Message, names, candidates map[string]string) []string {
	calls := map[string]string{}
	verified := map[string]bool{}
	var parents []string
	for _, m := range sent {
		if m.Role == llmgateway.RoleAssistant {
			for _, c := range m.ToolCalls {
				calls[c.ID] = c.Name
			}
		}
		id := m.ToolCallID
		if m.Role != llmgateway.RoleTool || candidates[id] == "" || calls[id] != names[id] || len(m.Blocks) == 0 {
			continue
		}
		body := m.Blocks[0].Text
		if body != candidates[id] {
			if names[id] != readImageDocTool {
				continue
			}
			digest := creativeimagedoc.ImageProjectionDigest(body)
			if digest == "" || digest != creativeimagedoc.ImageProjectionDigest(candidates[id]) {
				continue
			}
		}
		if i := strings.LastIndexByte(id, '_'); i > 0 {
			parents = append(parents, id[:i])
			verified[id] = true
		}
	}
	for id := range candidates {
		if !verified[id] {
			delete(candidates, id)
		}
	}
	return parents
}

func (r oldRead) marker(name, args, body string) string {
	// Keep observation identity, not the delivery cursor. The marker can never
	// be mistaken for a newly delivered full image-document projection.
	v := map[string]any{"success": true, "shortened": true, "source_tool": name, "step_id": r.step, "item_id": r.item, "byte_size": len(body), "read_tool": readResultTool, "contains_library": payloadContainsLibrary(name, args, body)}
	var src map[string]json.RawMessage
	if json.Unmarshal([]byte(body), &src) != nil {
		return body
	}
	if name == searchToolsTool {
		// Preserve only names, in the returned order. Selection still checks
		// current eligibility; a receipt is never permission to call a tool.
		var page toolPage
		if json.Unmarshal([]byte(body), &page) != nil {
			return body
		}
		matches := make([]map[string]string, 0, len(page.Matches))
		for _, match := range page.Matches {
			matches = append(matches, map[string]string{"name": match.Name})
		}
		v["matches"] = matches
	}
	if name == readImageDocTool {
		if src["materials"] != nil || src["resolution"] != nil || src["changes_run_id"] != nil {
			return body
		}
		// The decision and recovery trail belongs to the creator. Only the bulky
		// layer projection is replaceable. Keep page progress as historical data.
		for k, data := range src {
			switch k {
			case "layers":
				continue
			case "next_event":
				v["delivered_through_event"] = data
			default:
				v[k] = data
			}
		}
	}
	for _, key := range []string{"document_id", "revision", "canvas", "preview_content_revision_id", "preview_revision", "preview_behind", "next_offset", "more", "eof"} {
		if src[key] != nil {
			v[key] = src[key]
		}
	}
	if name == readResultTool {
		var q struct {
			Item   string `json:"item_id"`
			Offset int    `json:"offset"`
			Limit  int    `json:"limit"`
		}
		if json.Unmarshal([]byte(args), &q) != nil || q.Item == "" {
			return body
		}
		v["item_id"], v["offset"], v["limit"] = q.Item, q.Offset, q.Limit
		delete(v, "byte_size")
	}
	b, err := json.Marshal(v)
	if err != nil || len(b) >= len(body) {
		return body
	}
	return string(b)
}

func (h *runtimeHandler) foldReads(ctx context.Context, messages []*schema.Message, need int) error {
	if need <= 0 || h.preDiscovery {
		return nil
	}
	eligible, err := h.priorReads(ctx, messages)
	if err != nil || len(eligible) == 0 {
		return err
	}
	calls := map[string]schema.FunctionCall{}
	latest := map[string]string{}
	var order []*schema.Message
	for _, m := range messages {
		for _, c := range m.ToolCalls {
			calls[c.ID] = c.Function
		}
		if m.Role != schema.Tool {
			continue
		}
		if calls[m.ToolCallID].Name == readImageDocTool {
			latest[stringArgument(m.Content, "document_id")] = m.ToolCallID
		}
		if _, ok := eligible[m.ToolCallID]; ok {
			order = append(order, m)
		}
	}
	// Keep the newest document detail ahead of bulky catalog and older pages.
	recent := map[string]bool{}
	for _, id := range latest {
		recent[id] = true
	}
	for _, keepLast := range []bool{false, true} {
		for _, m := range order {
			if recent[m.ToolCallID] != keepLast {
				continue
			}
			c := calls[m.ToolCallID]
			body := eligible[m.ToolCallID].marker(c.Name, c.Arguments, m.Content)
			need -= len(m.Content) - len(body)
			m.Content = body
			if need <= 0 {
				return nil
			}
		}
	}
	return nil
}

// Past runs have no read_run_result authority here. Keep the creator and
// paired calls, with a history locator instead of an unusable item_id.
func (s *Service) fitPastReads(ctx context.Context, tx store.TxAccountScope, p *historyProjection, b historyBudget) error {
	need := p.fixedBytes() - b.availableBytes()
	var steps []string
	reads := s.foldableReads()
	for _, t := range p.Turns {
		need += t.Bytes
		for _, m := range t.Items {
			if m.Body.ToolCallID != "" && m.Role == "tool" && len(m.Text) > 1024 && reads[m.Body.ToolName] {
				steps = append(steps, m.Body.ToolCallID)
			}
		}
	}
	if need <= 0 || len(steps) == 0 {
		return nil
	}
	done, err := pastReceipts(ctx, tx, steps)
	if err != nil {
		return err
	}
	for i := range p.Turns {
		turn := &p.Turns[i]
		for j := range turn.Items {
			m := &turn.Items[j]
			if !done[m.Body.ToolCallID] {
				continue
			}
			before := itemBytes(*m)
			m.Text = fmt.Sprintf("历史读取 %s 已缩短。用 read_history 查询第 %d 条摘录，需要最新内容时重新读取来源。", m.Body.ToolName, m.Ordinal)
			for k, block := range m.Body.Blocks {
				if block.Type == "text" {
					m.Body.Blocks[k].Text = m.Text
				}
			}
			saved := before - itemBytes(*m)
			turn.Bytes -= saved
			turn.Tokens = b.Ratio.tokens(turn.Bytes)
			need -= saved
			if need <= 0 {
				return nil
			}
		}
	}
	return nil
}

// Late binding must never re-introduce redacted text or change the
// framework state. Identify the wire copy by its call, never by position
// (a retired summary may have been removed from this dispatch).
func (h *runtimeHandler) reclaimBound(ctx context.Context, src []*schema.Message, wire []llmgateway.Message, need int) (bool, error) {
	shortened := copyForPrompt(src)
	if err := h.foldReads(ctx, shortened, need); err != nil {
		return false, err
	}
	byID := map[string]int{}
	for i, m := range shortened {
		if m.Role == schema.Tool && m.Content != src[i].Content {
			byID[m.ToolCallID] = i
		}
	}
	changed := false
	for i, m := range wire {
		j, ok := byID[m.ToolCallID]
		if ok && m.Role == llmgateway.RoleTool && len(m.Blocks) > 0 && m.Blocks[0].Text == src[j].Content {
			wire[i].Blocks[0].Text = shortened[j].Content
			changed = true
		}
	}
	return changed, nil
}

// Limit the query to parents of the projected reads. A successful later
// request must contain this exact call's tool answer. A failed, unpaired
// or merely prepared result cannot justify shortening the payload.
func pastReceipts(ctx context.Context, tx store.TxAccountScope, ids []string) (map[string]bool, error) {
	var parents []string
	wanted := map[string]bool{}
	for _, id := range ids {
		if i := strings.LastIndexByte(id, '_'); i > 0 {
			parents = append(parents, id[:i])
			wanted[id] = true
		}
	}
	if len(parents) == 0 {
		return nil, nil
	}
	rows, err := tx.Query(ctx, "creative_agent_steps", "parent_model_step_id,tool_call_index", `
 parent_model_step_id=ANY($2::text[]) AND state='succeeded' AND kind='tool' AND retry_of_step_id IS NULL
 AND EXISTS (SELECT 1 FROM creative_agent_steps m
 WHERE m.account_id=$1 AND m.run_id=creative_agent_steps.run_id AND m.kind='model'
 AND m.state='succeeded' AND m.ordinal>creative_agent_steps.ordinal
 AND m.input->'Messages' @> jsonb_build_array(jsonb_build_object('Role','tool','ToolCallID',
 creative_agent_steps.parent_model_step_id||'_'||creative_agent_steps.tool_call_index::text)))`, parents)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sent := map[string]bool{}
	for rows.Next() {
		var parent string
		var index int
		if err = rows.Scan(&parent, &index); err != nil {
			return nil, err
		}
		id := runtimeCallID(parent, index)
		if wanted[id] {
			sent[id] = true
		}
	}
	return sent, rows.Err()
}

func (h *runtimeHandler) historicalReads(ctx context.Context, messages []*schema.Message, names map[string]string) (map[string]bool, error) {
	reads := h.service.foldableReads()
	var ids []string
	for _, m := range messages {
		if m.Extra["creative_history_group"] != nil && m.Role == schema.Tool && len(m.Content) > 1024 && reads[messageToolName(m, names)] {
			ids = append(ids, m.ToolCallID)
		}
	}
	if len(ids) == 0 {
		return nil, nil
	}
	var done map[string]bool
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		done, err = pastReceipts(ctx, tx, ids)
		return err
	})
	return done, err
}
