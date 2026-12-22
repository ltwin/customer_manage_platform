package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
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

// Called only after the per-message consent and readability checks. A hit is
// still added to boundRevs for the locked recheck at dispatch. The immutable
// revision identifies both the pixels and the cache entry. Never substitute
// the overview for an explicitly referenced image or a detail crop.
func (h *runtimeHandler) promptImage(ctx context.Context, id string, limit int64, overview bool) (*llmgateway.ImageInput, error) {
	if !overview {
		return h.service.agentImage(ctx, h.scope, id, limit)
	}
	limit = min(limit, overviewBytes)
	h.mu.Lock()
	cached := h.overview
	h.mu.Unlock()
	if cached != nil && cached.RevisionID == id && cached.ByteSize <= limit {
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
	h.overview = &prepared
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
