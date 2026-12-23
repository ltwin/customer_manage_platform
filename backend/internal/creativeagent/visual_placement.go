package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A tool result owns the pixels it returned, even after another edit.
// A later recall, or pixels that didn't fit before, are a new observation.
// Keep no image handles here. The previous step can locate an attachment,
// but it never grants access or constitutes a document read.
type toolImageKey struct{ call, id, digest string }
type toolImageHistory struct {
	step string
	near map[toolImageKey]bool
}

const linkedImagePrefix = "工具附图 · call_id="

func previousToolImages(step string, messages []llmgateway.Message) toolImageHistory {
	result := toolImageHistory{step: step, near: make(map[toolImageKey]bool)}
	var batch []string
	for i, m := range messages {
		id := m.ToolCallID
		switch m.Role {
		case llmgateway.RoleTool:
			if i == 0 || messages[i-1].Role != llmgateway.RoleTool {
				batch = nil
			}
			batch = append(batch, id)
		case llmgateway.RoleUser:
			// Compatibility envelopes are emitted by put. A batch review,
			// recall or later user image is never a prior tool attachment.
			if len(m.Blocks) < 2 || m.Blocks[0].Kind != llmgateway.BlockText {
				continue
			}
			label, call, tagged := strings.Cut(m.Blocks[0].Text, "\n"+linkedImagePrefix)
			id = call
			generated := strings.HasPrefix(label, "<<<") || strings.HasPrefix(label, "import_web_images 导入的网页参考图")
			if !tagged || !slices.Contains(batch, id) || !generated {
				continue
			}
		default:
			batch = nil
			continue
		}
		for _, b := range m.Blocks {
			if img := b.Image; img != nil {
				result.near[toolImageKey{id, img.RevisionID, img.Digest}] = true
			}
		}
	}
	return result
}

// The in-memory hint is scoped to one execution and one step. After a
// checkpoint resume, recover it from the last successful request only.
func (h *runtimeHandler) recoverToolImages(ctx context.Context, tx store.TxAccountScope) error {
	if h.current == nil {
		return nil
	}
	step, _ := h.current.get()
	if step == "" || h.toolImages.step == step {
		return nil
	}
	var raw, composition []byte
	var input *int64
	err := tx.QueryRow(ctx, "creative_agent_steps", "input,input_tokens,context_composition", "run_id=$2 AND id=$3 AND kind='model' AND state='succeeded'", h.held.RunID, step).Scan(&raw, &input, &composition)
	if errors.Is(err, store.ErrNoRows) {
		h.toolImages = toolImageHistory{}
		h.window = requestWindow{}
		return nil
	}
	if err != nil {
		return err
	}
	var saved llmgateway.ChatRequest
	if err = json.Unmarshal(raw, &saved); err != nil {
		return err
	}
	var meta contextComposition
	if len(composition) > 0 && json.Unmarshal(composition, &meta) != nil {
		return errCheckpointJournal
	}
	h.toolImages = previousToolImages(step, saved.Messages)
	h.window.remember(saved)
	h.restoreWindowUsage(input, meta.Continuity)
	return nil
}

type visualPlacement struct {
	native   bool
	previous toolImageHistory
	fresh    map[string]bool
	extra    []llmgateway.Message
	after    map[int]string
	sets     []imageSet
}

func (h *runtimeHandler) visualPlacement(src []*schema.Message) *visualPlacement {
	p := &visualPlacement{after: map[int]string{}, previous: h.toolImages}
	if h.preViews || h.preDiscovery {
		return p
	}
	switch h.held.Model.Provider {
	case llmgateway.ProviderOpenAIResponses, llmgateway.ProviderAnthropicMessage, llmgateway.ProviderGoogleGemini:
		p.native = true
	}
	p.fresh = map[string]bool{}
	for i := len(src) - 1; i >= 0; i-- {
		if src[i].Extra["creative_history_group"] != nil {
			break
		}
		if src[i].Role == schema.Assistant {
			for _, call := range src[i].ToolCalls {
				p.fresh[call.ID] = true
			}
			break
		}
	}
	return p
}

func (p *visualPlacement) put(m *llmgateway.Message, blocks []llmgateway.Block, recall bool) {
	id := m.ToolCallID
	link := !recall && m.Role == llmgateway.RoleTool && id != "" && p.fresh != nil
	if link && !p.fresh[id] {
		for _, b := range blocks {
			if img := b.Image; img != nil && !p.previous.near[toolImageKey{id, img.RevisionID, img.Digest}] {
				link = false
				break
			}
		}
	}
	if link && p.native {
		m.Blocks = append(m.Blocks, blocks...)
		return
	}
	if link {
		blocks = slices.Clone(blocks)
		blocks[0].Text += "\n" + linkedImagePrefix + id
		p.after[len(p.extra)] = id
	}
	p.extra = append(p.extra, llmgateway.Message{Role: llmgateway.RoleUser, Blocks: blocks})
}

// Compatibility images were already charged as independent messages. Move
// them only after measuring the aligned source and fitting the final bytes.
func (p *visualPlacement) ordered(msgs []llmgateway.Message, start int) []llmgateway.Message {
	if len(p.after) == 0 {
		return msgs
	}
	destinations := map[string]int{}
	for index, id := range p.after {
		destinations[id] = start + index
	}
	out := make([]llmgateway.Message, 0, len(msgs))
	var pending []int
	for i, m := range msgs {
		if i >= start {
			if _, moved := p.after[i-start]; moved {
				continue
			}
		}
		out = append(out, m)
		if m.Role != llmgateway.RoleTool {
			continue
		}
		if j, ok := destinations[m.ToolCallID]; ok {
			pending = append(pending, j)
		}
		if i+1 < len(msgs) && msgs[i+1].Role == llmgateway.RoleTool {
			continue
		}
		for _, j := range pending {
			out = append(out, msgs[j])
		}
		pending = pending[:0]
	}
	if len(msgs) != len(out) {
		return msgs
	}
	return out
}

func removeToolImage(blocks []llmgateway.Block, at int) []llmgateway.Block {
	// The first block is always the original business result. Additional
	// labels describe just this attachment, before annotate adds its grid.
	from := at
	if at > 1 && blocks[at-1].Kind == llmgateway.BlockText && strings.HasPrefix(blocks[at-1].Text, referenceLabel(blocks[at].Image.RevisionID)) {
		from--
	}
	return slices.Delete(slices.Clone(blocks), from, at+1)
}

// Cards and imports can expand to multiple independent images. Keep the
// descriptor and the original position together through the last budget pass.
type imageSet struct {
	source, wire int
	card         string
	items        []setImage
}
type setImage struct {
	id, pos string
	blocks  []llmgateway.Block // includes the web node locator when applicable
	shared  bool
}

func (p *visualPlacement) addSet(index int, card string, views []characterAttachmentView, web []webImportImageItem, blocks []llmgateway.Block, seen map[string]bool) {
	set := imageSet{source: index, wire: index, card: card}
	owned := map[string][]llmgateway.Block{}
	from := 0
	for i, b := range blocks {
		if b.Image == nil {
			continue
		}
		owned[b.Image.RevisionID] = blocks[from : i+1]
		from = i + 1
	}
	add := func(id string, pos int) {
		if !seen[id] {
			return
		}
		part := owned[id]
		set.items = append(set.items, setImage{id: id, pos: strconv.Itoa(pos), blocks: part, shared: len(part) == 0})
		delete(owned, id)
	}
	for _, v := range views {
		add(v.id, v.position)
	}
	for i, w := range web {
		add(w.ContentRevisionID, i+1)
	}
	p.sets = append(p.sets, set)
}

func (set imageSet) caption(attached, shared []string) string {
	var desc []string
	if len(attached) > 0 {
		prefix := "依次为 views 第 "
		if set.card == "" {
			prefix = "依次为导入成功的第 "
		}
		desc = append(desc, prefix+strings.Join(attached, "、")+" 张")
	}
	if len(shared) > 0 {
		desc = append(desc, "第 "+strings.Join(shared, "、")+" 张与其他引用是同一张图，已在别处附上")
	}
	if len(desc) == 0 {
		return ""
	}
	names := strings.Join(desc, "；")
	if set.card != "" {
		return referenceLabel(set.card) + " 的角色卡参考图（" + names + "）"
	}
	return "import_web_images 导入的网页参考图（" + names + "；每张图上方标明对应 node_id 与修订）"
}

func (p *visualPlacement) renderSet(set imageSet, m *llmgateway.Message, dropped map[string]bool) error {
	var here, later []llmgateway.Block
	var now, late, shared []string
	var omitted []characterImageOmission
	for _, item := range set.items {
		switch {
		case dropped[item.id]:
			omitted = append(omitted, characterImageOmission{item.id, "context_image_byte_limit"})
		case item.shared:
			shared = append(shared, item.pos)
		case m.Role == llmgateway.RoleTool && !p.fresh[m.ToolCallID] && !p.previous.near[toolImageKey{m.ToolCallID, item.id, item.blocks[len(item.blocks)-1].Image.Digest}]:
			late = append(late, item.pos)
			later = append(later, item.blocks...)
		default:
			now = append(now, item.pos)
			here = append(here, item.blocks...)
		}
	}
	m.Blocks = slices.Clone(m.Blocks)
	if len(omitted) > 0 {
		if err := mergeSetOmissions(m, omitted); err != nil {
			return err
		}
	}
	if title := set.caption(now, shared); title != "" {
		blocks := append([]llmgateway.Block{{Kind: llmgateway.BlockText, Text: title}}, here...)
		if m.Role == llmgateway.RoleTool {
			p.put(m, blocks, false)
		} else {
			m.Blocks = append(m.Blocks, blocks...)
		}
	}
	if title := set.caption(late, nil); title != "" {
		p.put(m, append([]llmgateway.Block{{Kind: llmgateway.BlockText, Text: title}}, later...), true)
	}
	return nil
}

// Merge only this request's omission list. Preserve all other JSON fields,
// including IDs and the reasons for previously withheld images.
func mergeSetOmissions(m *llmgateway.Message, extra []characterImageOmission) error {
	if len(m.Blocks) == 0 {
		return nil
	}
	header, body, found := strings.Cut(m.Blocks[0].Text, "\n")
	if found && strings.HasPrefix(header, "<<<") {
		header += "\n"
	} else {
		body = m.Blocks[0].Text
		header = ""
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(body), &fields) != nil || (fields["items"] == nil && fields["character"] == nil) {
		return nil
	}
	var omitted []characterImageOmission
	if raw := fields["images_omitted"]; len(raw) > 0 {
		if err := json.Unmarshal(raw, &omitted); err != nil {
			return err
		}
	}
	data, err := json.Marshal(append(omitted, extra...))
	if err != nil {
		return err
	}
	fields["images_omitted"] = data
	raw, err := json.Marshal(fields)
	if err != nil {
		return err
	}
	m.Blocks[0].Text = header + string(raw)
	return nil
}

func (p *visualPlacement) withSets(messages []llmgateway.Message, dropped map[string]bool) ([]llmgateway.Message, error) {
	if len(p.sets) == 0 {
		return slices.Clone(messages), nil
	}
	out := slices.Clone(messages)
	// Every attempt starts at the same unmodified text receipts and handles.
	base := len(p.extra)
	for k := range p.after {
		if k >= base {
			delete(p.after, k)
		}
	}
	defer func() { p.extra = p.extra[:base] }()
	for _, set := range p.sets {
		if err := p.renderSet(set, &out[set.wire], dropped); err != nil {
			return nil, err
		}
	}
	return append(out, p.extra[base:]...), nil
}
