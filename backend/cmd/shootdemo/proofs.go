//go:build shootdemo

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strconv"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// A local, immutable receipt for an output node. The prompt and the image
// nodes retain the actual media. No file path or account ID comes from a body.
func proofPath(version string) string { return "/api/v1/creative/" + version + "/proofs/" }

// A styled choice pins the exact card revision as well as the single image
// sent to the generator. Later library edits cannot change an old receipt.
type pinnedStyle struct {
	Previous  bool   `json:"previous,omitempty"`
	Node      string `json:"node"`
	Character string `json:"character"`
	Style     string `json:"style"`
	Angle     string `json:"angle"`
}

type renderProof struct {
	Aspect    string                          `json:"aspect,omitempty"`
	Lighting  *creativescene.RenderCapability `json:"lighting,omitempty"`
	Scene     string                          `json:"scene"`
	Revision  string                          `json:"revision"`
	Marker    string                          `json:"marker"`
	Name      string                          `json:"name"`
	Output    string                          `json:"output"`
	Clay      string                          `json:"clay"`
	Lit       string                          `json:"lit"`
	Reference string                          `json:"reference,omitempty"`
	Wardrobe  *pinnedStyle                    `json:"wardrobe,omitempty"`
}

func (p renderProof) matches(n creativecanvas.Node) bool {
	if n.ID != p.Output || n.Prompt == nil || p.Clay == "" || p.Lit == "" || n.TypeKey != "core.image" {
		return false
	}
	want := []string{p.Clay, p.Lit}
	if p.Reference != "" {
		want = append(want, p.Reference)
	}
	if len(want) != len(n.Prompt.References) {
		return false
	}
	for i, r := range n.Prompt.References {
		if r.SourceNodeID != nil || r.ContentRevisionID == nil || *r.ContentRevisionID != want[i] {
			return false
		}
	}
	return true
}

func (p renderProof) validWardrobe(c creativecanvas.Canvas) bool {
	pin := p.Wardrobe
	if pin == nil {
		return true
	}
	if p.Reference == "" || pin.Character == "" || pin.Style == "" {
		return false
	}
	for _, n := range c.Nodes {
		if n.ID != pin.Node || n.TypeKey != "core.character" || n.ContentRevisionID == nil || *n.ContentRevisionID != pin.Character || n.Content == nil || n.Content.ID != pin.Character {
			continue
		}
		card := n.Content.Payload.Character
		if card == nil {
			return false
		}
		style := card.ViewStyle
		if style == "" {
			style = "unclassified"
		}
		views := card.Views
		if style != pin.Style {
			views = nil
			for _, group := range card.StyleGroups {
				if group.Style == pin.Style {
					views = group.Views
					break
				}
			}
		}
		for _, view := range views {
			if view.ContentRevisionID == p.Reference && view.View == pin.Angle {
				return true
			}
		}
		return false
	}
	return false
}

func (p renderProof) validSource(ctx context.Context, scope store.AccountScope, c creativecanvas.Canvas) bool {
	rev, err := strconv.ParseInt(p.Revision, 10, 64)
	if err != nil || creativescene.ValidateRenderCapability(p.Lighting, false) != nil || rev < 1 || c.Archived || p.Marker == "" {
		return false
	}
	for _, n := range c.Nodes {
		if n.DocumentID == nil || *n.DocumentID != p.Scene || n.TypeKey != "core.scene" {
			continue
		}
		found := false
		err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if e := tx.RequireCreativeCapability(ctx, "manual_write"); e != nil {
				return e
			}
			if strings.HasPrefix(p.Marker, "cshot_") {
				ctx = creativedocument.WithSceneShot(ctx, creativedocument.SceneTarget{DocumentID: p.Scene, ShotID: p.Marker})
			}
			doc, e := creativedocument.ReadAtInTx(ctx, tx, p.Scene, "scene", rev)
			if e != nil {
				return e
			}
			if doc.Document.ShotID != "" {
				frame, e := creativedocument.FramingInTx(ctx, tx, doc)
				if e != nil {
					return e
				}
				var cast []creativescene.CastReference
				if len(frame.CastRefs) > 0 && json.Unmarshal(frame.CastRefs, &cast) != nil {
					return creativedocument.ErrNotFound
				}
				found = !frame.Missing && doc.Document.TrashedAt == nil && p.checkWardrobe(ctx, tx, c, cast)
				return nil
			}
			var scene struct {
				Timeline struct {
					Markers []struct {
						ID     string                        `json:"id"`
						Camera string                        `json:"camera_object_id"`
						Cast   []creativescene.CastReference `json:"cast_refs"`
					} `json:"markers"`
				} `json:"timeline"`
			}
			if e = json.Unmarshal(doc.Content.Payload.Scene, &scene); e != nil {
				return e
			}
			for _, m := range scene.Timeline.Markers {
				if m.ID == p.Marker && m.Camera != "" {
					found = p.checkWardrobe(ctx, tx, c, m.Cast)
					break
				}
			}
			return nil
		})
		return err == nil && found
	}
	return false
}

func (p renderProof) checkWardrobe(ctx context.Context, tx store.TxAccountScope, c creativecanvas.Canvas, cast []creativescene.CastReference) bool {
	if len(cast) == 0 {
		return p.validWardrobe(c)
	}
	pin := p.Wardrobe
	if pin == nil || pin.Angle == "detail" {
		return false
	}
	for _, ref := range cast {
		if ref.NodeID != pin.Node {
			continue
		}
		if !pin.Previous {
			return p.validWardrobe(c)
		}
		if pin.Character != ref.RevisionID {
			continue
		}
		exists, err := tx.Exists(ctx, "creative_node_versions", "canvas_id=$2 AND node_id=$3 AND content_revision_id=$4 AND deleted_at IS NULL", c.ID, pin.Node, pin.Character)
		if err != nil || !exists {
			return false
		}
		for _, n := range c.Nodes {
			if n.ID != pin.Node || n.TypeKey != "core.character" {
				continue
			}
			old, err := creativecontent.RequireUsable(ctx, tx, pin.Character, "display")
			if err != nil {
				return false
			}
			n.ContentRevisionID, n.Content = &old.ID, &old
			return p.validWardrobe(creativecanvas.Canvas{Nodes: []creativecanvas.Node{n}})
		}
	}
	return false
}

func handleProof(w http.ResponseWriter, r *http.Request, origin, version string, service *auth.Service, db *store.Store) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	fail := func(code int, message string) {
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": "render_proof", "message": message}})
	}
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	account, err := service.ParseToken(token)
	if !ok || err != nil {
		fail(401, "请重新登录演示库")
		return
	}
	if r.Method != http.MethodGet && (r.Method != http.MethodPost || r.Header.Get("Origin") != origin) {
		fail(403, "只能在本机演示内保存来源")
		return
	}
	canvasID, output, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, proofPath(version)), "/")
	if !ok || len(output) > 80 || len(canvasID) > 80 || !strings.HasPrefix(output, "cwnode_") || !strings.HasPrefix(canvasID, "cccv_") {
		fail(400, "请选择画布和渲染节点")
		return
	}
	scope := db.ScopeFor(auth.AccountContext{AccountID: account})
	c, err := creativecanvas.GetCanvas(r.Context(), scope, canvasID)
	if err != nil {
		fail(404, "画布不可用")
		return
	}
	var node creativecanvas.Node
	for _, n := range c.Nodes {
		if n.ID == output {
			node = n
			break
		}
	}
	if node.ID == "" {
		fail(404, "渲染节点不可用")
		return
	}
	path := proofFile(version, account, canvasID, output)
	var p renderProof
	if r.Method == http.MethodGet {
		raw, e := os.ReadFile(path)
		if errors.Is(e, os.ErrNotExist) {
			_ = json.NewEncoder(w).Encode(nil)
			return
		}
		if e != nil || json.Unmarshal(raw, &p) != nil || !p.matches(node) || (isGeneration(version) && !p.currentOutput(r.Context(), scope, canvasID, node)) {
			fail(409, "参考图已变，无法确认原镜")
			return
		}
		_ = json.NewEncoder(w).Encode(p)
		return
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&p) != nil || !p.matches(node) || !p.validSource(r.Context(), scope, c) || isGeneration(version) && (!p.ready(node.Prompt) || node.LatestExecutionID != nil || !p.targets(node.Config)) {
		fail(409, "无法确认来源或参考图，请重新固定画面")
		return
	}
	b, err := json.Marshal(p)
	if err != nil || attachOnce(path, b) != nil {
		fail(409, "来源保存失败，已保留原记录")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
