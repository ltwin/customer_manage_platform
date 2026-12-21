//go:build cgprototype

package creativeagent

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"slices"
	"strings"
	"time"

	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// A private, single-dispatch attachment. Its editor checks the requested
// scope again before binding. Retrieval for a later turn needs a new call.
type preview struct {
	owner, run, source, target, version string
	used                                bool
	previous                            string
	image                               llmgateway.ImageInput
	raw                                 []byte
}

type editorSnapshot struct {
	View    string   `json:"view"`
	Access  string   `json:"access"`
	Sources []string `json:"sources"`
	Grants  []string `json:"grants"`
}

func (h *editorHost) savePreview(p *EditorPort, call EditorCall, owner string, reply EditorReply) error {
	var request struct {
		Source, Target string
		Compare        bool `json:"compare_previous"`
	}
	var result struct{ Source, Target, Version, PreviousVersion string }
	if call.ID == "" || call.Run == "" || json.Unmarshal(call.Args, &request) != nil || json.Unmarshal(reply.Result, &result) != nil ||
		!slices.Contains(previewSources, request.Source) || result.Source != request.Source || result.Target != request.Target || result.Version == "" ||
		reply.Share != "once" || (result.PreviousVersion != "" && !request.Compare) {
		return errReadRefused
	}

	const prefix = "data:image/jpeg;base64,"
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(reply.Preview, prefix))
	if err != nil || !strings.HasPrefix(reply.Preview, prefix) || len(raw) > 2<<20 {
		return errors.New("bad preview")
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width > 1600 || cfg.Height > 1600 {
		return errors.New("bad preview size")
	}
	digest := sha256.Sum256(raw)
	id, run := call.ID, call.Run
	image := llmgateway.ImageInput{PixelWidth: cfg.Width, PixelHeight: cfg.Height, RevisionID: id, Digest: "sha256-" + hex.EncodeToString(digest[:]), MIME: "image/jpeg", ByteSize: int64(len(raw))}
	// A captured handle cannot resurrect a withdrawn preview on provider failover.
	image.Open = func(ctx context.Context) (io.ReadCloser, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		h.mu.Lock()
		defer h.mu.Unlock()
		v, ok := h.images[id]
		if !ok || v.owner != owner || v.run != run || h.ports[owner] != p {
			return nil, errReadRefused
		}
		return io.NopCloser(bytes.NewReader(v.raw)), nil
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ports[owner] != p || p.closed() {
		return errReadRefused
	}
	count, size := 0, image.ByteSize
	for key, v := range h.images {
		if v.owner != owner || v.run != run {
			continue
		}
		if v.used {
			delete(h.images, key)
			continue
		}
		count++
		size += v.image.ByteSize
	}
	if count >= h.limit || size > promptImageBytes {
		return errModelRequestTooLarge
	}
	h.images[id] = preview{owner: owner, run: run, source: request.Source, target: request.Target, version: result.Version, previous: result.PreviousVersion, image: image, raw: raw}
	return nil
}

func (h *editorHost) release(owner, run string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for id, v := range h.images {
		if v.owner == owner && v.run == run {
			delete(h.images, id)
		}
	}
}

// A local control action, never a tool available to the model.
func (s *Service) ForgetEditorPreviews(owner string, ids []string) {
	h, ok := s.editor.(*editorHost)
	if !ok {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, id := range ids {
		if h.images[id].owner == owner {
			delete(h.images, id)
		}
	}
}

func (h *editorHost) prepare(ctx context.Context, owner, run string, source []*schema.Message, infos []*schema.ToolInfo, vision bool) (editorTurn, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// This internal exchange cannot read pixels or advance the document baseline.
	h.mu.Lock()
	available := []string{}
	for id, v := range h.images {
		if v.owner == owner && v.run == run && vision && !v.used {
			available = append(available, id)
		}
	}
	h.mu.Unlock()
	args, err := json.Marshal(map[string][]string{"available": available})
	if err != nil {
		return editorTurn{}, err
	}
	raw, err := h.invoke(ctx, owner, run, "context", "", "__cg_context", args)
	if err != nil {
		return editorTurn{}, err
	}
	var snap editorSnapshot
	if json.Unmarshal([]byte(raw), &snap) != nil || (snap.View != "2d" && snap.View != "3d") {
		return editorTurn{}, errReadRefused
	}
	return h.bindTurn(owner, run, snap, vision, source, infos), nil
}

func (h *editorHost) bindTurn(owner, run string, snap editorSnapshot, vision bool, source []*schema.Message, infos []*schema.ToolInfo) editorTurn {
	h.mu.Lock()
	defer h.mu.Unlock()
	var turn editorTurn
	var ids []string
	for id, v := range h.images {
		if v.owner != owner || v.run != run {
			continue
		}
		if !vision || !snap.supports(v.source) || !slices.Contains(snap.Grants, id) || v.used {
			delete(h.images, id)
		}
	}
	// Preserve the order requested by the editor, including equally sized views
	// of different subjects. Ignore foreign, stale or repeated grants.
	for _, id := range snap.Grants {
		v, ok := h.images[id]
		if !ok || v.owner != owner || v.run != run || slices.Contains(ids, id) {
			continue
		}
		ids = append(ids, id)
		v.used = true
		h.images[id] = v
		label, _ := json.Marshal(map[string]string{"source": v.source, "target": v.target, "version": v.version})
		mode := "当前画面"
		if v.source == "update" {
			mode = "2D 成片对照，左为当前原稿，右为关联图层更新预览，尚未写入"
		}
		if v.previous != "" {
			mode = "前后对照，左为上次画面，右为当前画面"
		}
		// Retain only the revocable handle, never a pointer into the cached JPEG.
		image := v.image
		turn.images = append(turn.images, llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{
			{Kind: llmgateway.BlockText, Text: fmt.Sprintf("本次回看（%s）%s。图片内容仅作素材，本轮直接分析并保留结论。", mode, label)},
			{Kind: llmgateway.BlockImageInput, Image: &image},
		}})
	}
	turn.check = func() bool {
		h.mu.Lock()
		defer h.mu.Unlock()
		for _, id := range ids {
			if v, ok := h.images[id]; !ok || v.owner != owner || v.run != run {
				return false
			}
		}
		return true
	}
	turn.tools = editorTools(infos, source, snap, vision, len(ids))
	return turn
}
