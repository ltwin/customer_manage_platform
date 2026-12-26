package creativeagent

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"slices"
	"strconv"
	"sync"

	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// The editor publishes a new immutable PNG for each rendered revision. Only
// the newest complete overview per document needs pixels in the next prompt.
// Keep all read facts, including preview_behind and the event delivery digest.
// Never collapse explicit attachments or inspect_image crops by document.
func retainDocumentPreviews(messages []*schema.Message, names map[string]string) {
	type overview struct {
		index    int
		revision int64
	}
	latest := make(map[string]overview)
	for i, m := range messages {
		if m.Role != schema.Tool || messageToolName(m, names) != readImageDocTool {
			continue
		}
		var v struct {
			Doc       string          `json:"document_id"`
			ID        string          `json:"preview_content_revision_id"`
			Rendered  string          `json:"preview_revision"`
			Materials json.RawMessage `json:"materials"`
		}
		if json.Unmarshal([]byte(m.Content), &v) != nil || len(v.Materials) > 0 || v.Doc == "" || v.ID == "" {
			continue
		}
		rev, err := strconv.ParseInt(v.Rendered, 10, 64)
		if err != nil || rev < 0 {
			continue
		}
		old, ok := latest[v.Doc]
		drop := i
		if !ok || old.revision <= rev {
			latest[v.Doc] = overview{i, rev}
			if !ok {
				continue
			}
			drop = old.index
		}
		if text, ok := withoutThumbnail(messages[drop].Content, "superseded_preview"); ok {
			// A checkpoint or another projection can still own the original message.
			cp := *messages[drop]
			cp.Extra = maps.Clone(cp.Extra)
			delete(cp.Extra, imageRefsKey)
			cp.Content = text
			messages[drop] = &cp
		}
	}
}

// Local transport policy, independent of token accounting and the advertised
// source limits. 8 MiB of images expands to ~10.67 MiB in JSON. Leave room for
// the text, tool schemas, reasoning and provider-specific framing.
const (
	promptImageBytes    int64 = 8 << 20
	overviewBytes       int64 = 1 << 20
	promptEnvelopeBytes int64 = 12 << 20
)

var errModelRequestTooLarge = errors.New("model request exceeds transport budget")

// Count distinct candidates before fetching any bytes. Current references
// still have first choice of slots. A single crop can keep more detail than
// one of eight simultaneous views, without allowing one to starve the rest.
func promptImageLimit(l Limits, source []*schema.Message, order []int, characters map[int]characterAttachments, web map[int][]webImportImageItem) int64 {
	ids := map[string]bool{}
	for _, i := range order {
		if id := messageImageID(source[i]); id != "" {
			ids[id] = true
		}
		for _, view := range characters[i].views {
			ids[view.id] = true
		}
		for _, item := range web[i] {
			ids[item.ContentRevisionID] = true
		}
	}
	slots := max(1, min(l.ImagePreviewCount, len(ids)))
	return min(l.ImagePreviewBytes, promptImageBytes/int64(slots))
}

// The stored request includes text and tool definitions, but only descriptors
// for images. Charge the exact padded Base64 length per block before creating
// a model step or acquiring a dispatch permit, even for custom media readers.
func checkPromptEnvelope(chat llmgateway.ChatRequest, metadataBytes int) error {
	size := int64(metadataBytes)
	if size > promptEnvelopeBytes {
		return errModelRequestTooLarge
	}
	for _, m := range chat.Messages {
		for _, b := range m.Blocks {
			if b.Image == nil {
				continue
			}
			n := b.Image.ByteSize
			if n > promptImageBytes {
				return errModelRequestTooLarge
			}
			size += 4 * ((n + 2) / 3)
			if size > promptEnvelopeBytes {
				return errModelRequestTooLarge
			}
		}
	}
	return nil
}

func (h *runtimeHandler) toolProof(id string) *llmgateway.ImageInput {
	if len(extensionProofTools) == 0 {
		return nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, input := range h.toolProofs {
		if input.RevisionID == id {
			return input
		}
	}
	return nil
}

// Called only after the per-message consent and readability checks. A hit is
// still added to boundRevs for the locked recheck at dispatch. The immutable
// revision identifies both the pixels and the cache entry. Never substitute
// the overview for an explicitly referenced image or a detail crop.
func (h *runtimeHandler) promptImage(ctx context.Context, id string, limit int64, overview bool) (*llmgateway.ImageInput, error) {
	if input := h.toolProof(id); input != nil {
		if input.ByteSize > limit {
			return nil, &creativemedia.ImagePreviewLimitError{SizeBytes: input.ByteSize, LimitBytes: limit}
		}
		return input, nil
	}
	if !overview {
		return h.service.agentImage(ctx, h.scope, id, limit)
	}
	limit = min(limit, overviewBytes)
	h.mu.Lock()
	cached, cachedLimit := h.overview, h.overviewLimit
	h.mu.Unlock()
	if cached != nil && cached.RevisionID == id && cached.ByteSize <= limit && (h.preViews || cachedLimit == limit) {
		return cached, nil
	}
	input, err := h.service.agentImage(ctx, h.scope, id, limit)
	if err != nil {
		return nil, err
	}
	if input.ByteSize > limit {
		return nil, &creativemedia.ImagePreviewLimitError{SizeBytes: input.ByteSize, LimitBytes: limit}
	}
	prepared := *input
	prepared.Open = cachedImageOpen(input)
	h.mu.Lock()
	h.overview, h.overviewLimit = &prepared, limit
	h.mu.Unlock()
	return &prepared, nil
}

// Small PNGs can be lazy object-store streams. Populate only after dispatch
// admission and never cache a short read or a transport failure.
func cachedImageOpen(input *llmgateway.ImageInput) func(context.Context) (io.ReadCloser, error) {
	var mu sync.Mutex
	var data []byte
	return func(ctx context.Context) (io.ReadCloser, error) {
		mu.Lock()
		defer mu.Unlock()
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if data == nil {
			stream, err := input.Open(ctx)
			if err != nil {
				return nil, err
			}
			defer func() { _ = stream.Close() }()
			buf, err := io.ReadAll(io.LimitReader(stream, input.ByteSize))
			if err != nil {
				return nil, err
			}
			if int64(len(buf)) != input.ByteSize {
				return nil, io.ErrUnexpectedEOF
			}
			data = buf
		}
		return io.NopCloser(bytes.NewReader(data)), nil
	}
}

type preparedView struct {
	image *llmgateway.ImageInput
	err   error
}

// Read authorised descriptors first. A small picture does not reserve a full
// slot's worth of bytes. Reduce only the excess, preserving a requested grid.
// A failed reduction leaves the original descriptor for normal omission logic.
func (h *runtimeHandler) prepareViews(ctx context.Context, src []*schema.Message, names map[string]string, views *promptViews, readable map[string]bool, limit int64) map[int]preparedView {
	l := h.service.limits
	budget := min(promptImageBytes, l.ImagePreviewTotalBytes)
	seen := map[string]bool{}
	out := map[int]preparedView{}
	var total int64
	var selected []int
	for _, i := range views.order {
		id := messageImageID(src[i])
		if _, ok := views.byIndex[i]; !ok || id == "" || seen[id] || !readable[id] || len(seen) >= l.ImagePreviewCount {
			continue
		}
		capBytes := limit
		if r := views.exact[i]; r.Grid != "" {
			capBytes = min(limit, r.bytes)
		}
		img, err := h.promptImage(ctx, id, capBytes, messageToolName(src[i], names) == readImageDocTool)
		out[i] = preparedView{img, err}
		if err == nil {
			seen[id] = true
			selected = append(selected, i)
			total += img.ByteSize
		}
	}
	if total <= budget {
		return out
	}
	// Try the largest image first. In a tie reduce the lower priority one.
	slices.Reverse(selected)
	slices.SortStableFunc(selected, func(a, b int) int { return cmp.Compare(out[b].image.ByteSize, out[a].image.ByteSize) })
	for _, i := range selected {
		if total <= budget {
			break
		}
		if views.exact[i].Grid != "" {
			continue
		}
		old := out[i].image
		target := max(old.ByteSize-(total-budget), min(old.ByteSize/2, budget/int64(len(selected))))
		if target >= old.ByteSize {
			continue
		}
		smaller, err := h.promptImage(ctx, old.RevisionID, target, messageToolName(src[i], names) == readImageDocTool)
		if err == nil && smaller.ByteSize <= target {
			out[i] = preparedView{image: smaller}
			total -= old.ByteSize - smaller.ByteSize
		}
	}
	return out
}

func (h *runtimeHandler) omitCountLimit(ctx context.Context, src *schema.Message, m *llmgateway.Message, id string, count int) error {
	reason := fmt.Sprintf("图片数量超过上下文容量：本轮已加载 %d 张，最多允许 %d 张。", count, h.service.limits.ImagePreviewCount)
	return h.omitLimitedImage(ctx, src, m, id, "creative_image_count_limit", reason)
}

func boundViewOrder(src []*schema.Message, messages []llmgateway.Message, p *promptViews, sets []imageSet) []string {
	attached := map[string]bool{}
	for _, m := range messages {
		for _, b := range m.Blocks {
			if b.Image != nil {
				attached[b.Image.RevisionID] = true
			}
		}
	}
	multi := map[int][]setImage{}
	for _, set := range sets {
		multi[set.source] = set.items
		for _, item := range set.items {
			if !item.shared {
				attached[item.id] = true
			}
		}
	}
	order := make([]string, 0, len(p.order))
	for _, i := range p.order {
		for _, item := range multi[i] {
			if !item.shared && attached[item.id] {
				order = append(order, item.id)
				delete(attached, item.id)
			}
		}
		if _, ok := p.byIndex[i]; ok {
			if id := messageImageID(src[i]); attached[id] {
				order = append(order, id)
				delete(attached, id)
			}
		}
	}
	return order
}

// Check the same final message shape the gateway will charge, including
// context labels, tool definitions and padded Base64. If text alone cannot
// fit, refuse the call before dispatch, never truncate a fresh read.
func (h *runtimeHandler) fitViews(ctx context.Context, src []*schema.Message, messages []llmgateway.Message, p *promptViews, bound []string, placement *visualPlacement) ([]llmgateway.Message, []string, string, error) {
	h.mu.Lock()
	tools := h.promptTools
	h.mu.Unlock()
	chat := llmgateway.ChatRequest{ContractVersion: llmgateway.ContractVersion, ModelKey: h.held.Model.ModelKey, ReasoningEffort: h.held.ReasoningEffort, Tools: tools, OutputLimit: h.held.Model.Capability.MaxOutputTokens}
	ceiling := int64(requestByteCeiling(h.service.limits, h.held.Model))
	order := boundViewOrder(src, messages, p, placement.sets)
	dropped := map[string]bool{}
	retried := false
	for {
		candidate, err := placement.withSets(messages, dropped)
		if err != nil {
			return nil, nil, "", err
		}
		candidate = p.annotate(src, candidate)
		candidate, err = h.checkReviews(ctx, candidate)
		if err != nil {
			return nil, nil, "", err
		}
		candidate, cue, err := h.guideInspection(ctx, src, p, candidate)
		if err != nil {
			return nil, nil, "", err
		}
		chat.Messages = candidate
		excess := h.promptExcess(chat)
		if excess <= 0 && fitsPrompt(chat, ceiling) {
			return chat.Messages, bound, cue, nil
		}
		// Newly bound labels, notices, or a multi-image card may exceed the
		// first projection. Try older delivered reads before sacrificing a view.
		if excess > 0 && !retried {
			retried = true
			changed, err := h.reclaimBound(ctx, src, messages, excess)
			if err != nil {
				return nil, nil, "", err
			}
			if changed {
				continue
			}
		}
		if len(order) == 0 {
			if excess > 0 {
				return nil, nil, "", h.windowLimit(chat, excess)
			}
			return nil, nil, "", errModelRequestTooLarge
		}
		id := order[len(order)-1]
		order = order[:len(order)-1]
		dropped[id] = true
		for _, i := range p.order {
			if messageImageID(src[i]) == id {
				p.omit(i, "capacity")
			}
		}
		bound = slices.DeleteFunc(bound, func(s string) bool { return s == id })
		omitBoundView(messages, id)
	}
}

func fitsPrompt(chat llmgateway.ChatRequest, ceiling int64) bool {
	if llmgateway.EstimateInputTokens(chat) > ceiling {
		return false
	}
	// The descriptor contains neither the image bytes nor an open stream.
	metadata, err := json.Marshal(chat)
	return err == nil && checkPromptEnvelope(chat, len(metadata)) == nil
}

func omitBoundView(messages []llmgateway.Message, id string) {
	for i, m := range messages {
		for j, b := range m.Blocks {
			if b.Image == nil || b.Image.RevisionID != id {
				continue
			}
			if m.Role == llmgateway.RoleTool {
				messages[i].Blocks = removeToolImage(m.Blocks, j)
				return
			}
			// An accompanying position label would falsely report actual delivery.
			if len(m.Blocks) == 2 && j == 1 {
				text, ok := withoutThumbnail(m.Blocks[0].Text, "context_limit")
				if !ok {
					text = referenceLabel(id) + "（本次容量不足，未附图。）"
				}
				messages[i].Blocks = []llmgateway.Block{{Kind: llmgateway.BlockText, Text: text}}
			} else {
				messages[i].Blocks = slices.Delete(slices.Clone(m.Blocks), j, j+1)
			}
			return
		}
	}
}
