//go:build shootdemo

package creativeagent

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func (h *runtimeHandler) studioCanvas(ctx context.Context) (creativecanvas.Canvas, error) {
	var id string
	if err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		return tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", h.held.ConversationID).Scan(&id)
	}); err != nil {
		return creativecanvas.Canvas{}, err
	}
	return creativecanvas.GetCanvas(ctx, h.scope, id)
}

// Resolve by node or revision but publish only immutable, visible revisions.
// A URL, library key or model-invented attachment cannot become a reference.
func visibleRevision(c creativecanvas.Canvas, key string, types ...string) (string, error) {
	for _, n := range c.Nodes {
		if n.Unavailable || n.ContentRevisionID == nil || n.Content == nil || n.Content.ID != *n.ContentRevisionID || (key != n.ID && key != *n.ContentRevisionID) {
			continue
		}
		for _, kind := range types {
			if n.TypeKey == "core."+kind && n.Content.Kind == kind {
				return *n.ContentRevisionID, nil
			}
		}
	}
	return "", refuseTool("本画布无法核对所选素材，请从 read_canvas 读取现有且可用的修订，不猜编号。")
}
func (t *proposalTool) checkRole(ctx context.Context, v *characterProposal) error {
	v.Appearance = strings.TrimSpace(v.Appearance)
	v.Question = strings.TrimSpace(v.Question)
	if utf8.RuneCountInString(v.Question) > 160 || len(v.References) > 9 || len(v.Asset) > 100 {
		return refuseTool("请仅保留一个造型问题和至多九个参考。")
	}
	if v.Appearance == "" && v.Question == "" && v.Asset == "" {
		return refuseTool("请先把查到的外貌整理进 appearance。没有可靠依据时用 question 询问关键缺口。")
	}
	if v.Asset != "" {
		if err := t.h.requireLibrary(ctx, false); err != nil {
			return err
		}
		item, err := creativelibrary.GetAsset(ctx, t.h.scope, v.Asset)
		if err != nil || item.DeletedAt != nil || item.Kind != "character" || item.Unavailable {
			return refuseTool("请选择可读且在用的角色卡。")
		}
		v.AssetRevision = item.ContentRevisionID
	}
	if v.Base == "" && v.Turnaround == "" && len(v.References) == 0 {
		return nil
	}
	c, err := t.h.studioCanvas(ctx)
	if err != nil {
		return err
	}
	if v.Base != "" {
		if v.Base, err = visibleRevision(c, v.Base, "character"); err != nil {
			return err
		}
	}
	if v.Turnaround != "" {
		if v.Turnaround, err = visibleRevision(c, v.Turnaround, "image"); err != nil {
			return err
		}
	}
	seen := map[string]bool{v.Turnaround: true}
	refs := []string{}
	var uses []string
	for i, key := range v.References {
		id, err := visibleRevision(c, key, "image")
		if err != nil {
			return err
		}
		if !seen[id] {
			refs = append(refs, id)
			if len(v.Uses) > 0 {
				uses = append(uses, v.Uses[i])
			}
			seen[id] = true
		}
	}
	v.Uses = uses
	v.References = refs
	return nil
}
