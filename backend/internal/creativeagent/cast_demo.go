//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type studioRole struct {
	ID       string `json:"id"`
	Revision string `json:"character_revision_id"`
}
type castInput struct {
	Cast    []studioRole `json:"cast"`
	From    string       `json:"from"`
	Subject string       `json:"subject"`
	UseOld  bool         `json:"use_previous_cards"`
}
type wardrobe struct {
	ID       string `json:"id"`
	NodeID   string `json:"node_id"`
	Revision string `json:"revision_id"`
}

func (h *runtimeHandler) setCanvas(ctx context.Context, tx store.TxAccountScope, doc string) (string, error) {
	var canvas string
	if err := tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", h.held.ConversationID).Scan(&canvas); err != nil {
		return "", err
	}
	if _, err := creativecanvas.DocumentNodeInTx(ctx, tx, canvas, doc); err != nil {
		return "", refuseTool("请使用本次画布中的场景。")
	}
	return canvas, nil
}

func availableCard(ctx context.Context, tx store.TxAccountScope, revision string) error {
	r, err := creativecontent.RequireUsable(ctx, tx, revision, "display")
	if err != nil || r.Kind != creativecontent.CharacterKind || !creativecanvas.HasCharacterView(r.Payload.Character) {
		return refuseTool("造型主图不可用。请先让创作者补齐画布卡，不要绕过或猜测参考。")
	}
	card := r.Payload.Character
	check := func(views []creativecontent.CharacterView) bool {
		for _, v := range views {
			if v.View == "detail" {
				continue
			}
			pic, err := creativecontent.RequireUsable(ctx, tx, v.ContentRevisionID, "generation_reference")
			if err == nil && pic.Kind == "image" {
				return true
			}
		}
		return false
	}
	if check(card.Views) {
		return nil
	}
	for _, g := range card.StyleGroups {
		if check(g.Views) {
			return nil
		}
	}
	return refuseTool("没有可用造型主图，请让创作者更换图片。")
}

// Read the frozen Skill's declaration rather than its translated title.
// A directive can only tighten the default for unnamed practice figures.
func (h *runtimeHandler) requiresCharacter() bool {
	skill := h.held.Skill
	if skill == nil {
		return false
	}
	switch metadata := skill.Manifest.Metadata["metadata"].(type) {
	case map[string]string:
		return metadata["character-binding"] == "required"
	case map[string]any:
		return metadata["character-binding"] == "required"
	}
	return false
}

// Validate in both the rehearsal and commit transaction. The model cannot
// make a bare library ID, draft, or node on a different canvas count as a card.
func (h *runtimeHandler) verifiedCast(ctx context.Context, tx store.TxAccountScope, a seriesArgs, base json.RawMessage) ([]wardrobe, error) {
	var design castInput
	if json.Unmarshal([]byte(a.Design), &design) != nil {
		return nil, refuseTool("请检查角色列表与来源标记")
	}
	canvas, err := h.setCanvas(ctx, tx, a.ID)
	if err != nil {
		return nil, err
	}
	if design.Subject == "anonymous" && design.From == "" {
		proposed, err := tx.Exists(ctx, "creative_agent_steps", "tool_key='propose_character' AND state='succeeded' AND run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=$2)", h.held.ConversationID)
		if err != nil {
			return nil, err
		}
		if proposed || h.requiresCharacter() {
			return nil, refuseTool("本次已有角色委托，请确认角色卡。")
		}
		return nil, nil
	}
	refs, err := refsOnCanvas(ctx, tx, canvas, design.Cast)
	if err != nil {
		return nil, err
	}
	return verifySource(ctx, tx, base, design, canvas, refs)
}

func refsOnCanvas(ctx context.Context, tx store.TxAccountScope, canvas string, roles []studioRole) ([]wardrobe, error) {
	var refs []wardrobe
	for _, role := range roles {
		if strings.TrimSpace(role.ID) == "" || !strings.HasPrefix(role.Revision, "ccrv_") {
			return nil, refuseTool("人物分镜缺少已确认造型。读取 read_canvas，在 cast 每人填 character_revision_id，取画布 character 的 content_revision_id。没有画布卡就 propose_character 后停下等人选图。")
		}
		var id string
		rows, err := tx.QueryPage(ctx, "creative_nodes", "id", "canvas_id=$2 AND type_key='core.character' AND content_revision_id=$3", []store.OrderBy{{Column: "id"}}, 1, 0, canvas, role.Revision)
		if err != nil {
			return nil, err
		}
		if rows.Next() {
			err = rows.Scan(&id)
		}
		if err == nil {
			err = rows.Err()
		}
		rows.Close()
		if err != nil {
			return nil, err
		}
		if id == "" {
			return nil, refuseTool("角色卡未确认、已变更或不在本画布。请刷新核对，不能用文字卡或外部编号代替。")
		}
		if err = availableCard(ctx, tx, role.Revision); err != nil {
			return nil, err
		}
		refs = append(refs, wardrobe{ID: role.ID, NodeID: id, Revision: role.Revision})
	}
	return refs, nil
}
func verifySource(ctx context.Context, tx store.TxAccountScope, base json.RawMessage, design castInput, canvas string, refs []wardrobe) ([]wardrobe, error) {
	if design.From == "" {
		return refs, nil
	}
	var data struct {
		Timeline struct {
			Markers []creativescene.Marker `json:"markers"`
		} `json:"timeline"`
	}
	if err := json.Unmarshal(base, &data); err != nil {
		return nil, err
	}
	for _, m := range data.Timeline.Markers {
		if m.ID != design.From {
			continue
		}
		for _, ref := range m.CastRefs {
			var current string
			err := tx.QueryRow(ctx, "creative_nodes", "content_revision_id", "canvas_id=$2 AND id=$3 AND type_key='core.character'", canvas, ref.NodeID).Scan(&current)
			if errors.Is(err, store.ErrNoRows) {
				return nil, refuseTool("原镜的角色卡被移除，先请创作者恢复画布卡。")
			}
			if err != nil {
				return nil, err
			}
			if current != ref.RevisionID {
				present, err := tx.Exists(ctx, "creative_node_versions", "canvas_id=$2 AND node_id=$3 AND content_revision_id=$4 AND deleted_at IS NULL", canvas, ref.NodeID, ref.RevisionID)
				if err != nil {
					return nil, err
				}
				if !present || !design.UseOld {
					return nil, refuseTool("这镜的造型已经改变。先确认是否沿用旧卡，明确沿用旧版后才能传 use_previous_cards:true。")
				}
			}
			if err = availableCard(ctx, tx, ref.RevisionID); err != nil {
				return nil, err
			}
		}
		break
	}
	return refs, nil
}
