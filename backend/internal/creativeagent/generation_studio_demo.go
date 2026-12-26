//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// One process hosts one demo, selected before building the tool registry.
// V15 and ordinary workspace runs keep their own admission rules.
var generationStudio bool

func EnableGenerationStudio() {
	EnableStudio()
	generationStudio = true
	beforeExtensionTool = generationStudioAdmission
	extensionToolVisible = func(h *runtimeHandler, key string) bool {
		return key != generateNodeTool && key != setNodePromptTool && studioVisible(h, key)
	}
	registerOfferTools()
}

// A read-only discussion does not require a card. When a Skill asks for a
// role, hold the dependent writes, including idea text, across model turns.
// A proposal in this batch takes precedence even if another role is present.
func generationStudioAdmission(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, name, args string) error {
	switch name {
	case generateNodeTool, setNodePromptTool:
		return refuseTool("请推送生成选项，等待创作者在模型卡确认。")
	case generationOfferTool, "propose_character", suggestTool, updatePlanTool:
		return nil
	case importWebImagesTool:
		if extensionImageImport != nil {
			var in struct {
				ID string `json:"selection_id"`
			}
			if json.Unmarshal([]byte(args), &in) == nil && in.ID != "" {
				p, err := latestProposal(ctx, tx, "", h.held.RunID)
				if err != nil {
					return err
				}
				if p.Selection == in.ID && len(p.References) == 0 && p.Question == "" && p.Asset == "" && p.Turnaround == "" {
					return nil
				}
			}
		}
		return studioAdmission(ctx, tx, h, name, args)
	}
	for _, def := range agentToolDefinitions() {
		if def.entry.Key == name && def.entry.EffectClass == "read_only" && name != trialTool && name != renderViewTool && name != presentVisual {
			return nil
		}
	}
	hold, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key IN ('propose_character','propose_generation') AND state IN ('prepared','succeeded')", h.held.RunID)
	if err != nil {
		return err
	}
	if hold {
		return refuseTool("当前正在确认造型。不要写方向卡、搭景或输出拍法。只完成造型资料后交给创作者。")
	}
	proposal, err := latestProposal(ctx, tx, h.held.ConversationID, "")
	if err != nil {
		return err
	}
	if visualStudio && name == presentVisual && proposal.Name == "" && diagramOnly(args) {
		return nil
	}
	if !h.requiresCharacter() && proposal.Name == "" {
		return nil
	}
	var canvas string
	if err := tx.QueryRow(ctx, "creative_agent_conversations", "canvas_id", "id=$2", h.held.ConversationID).Scan(&canvas); err != nil {
		return err
	}
	rows, err := tx.QueryPage(ctx, "creative_nodes", "content_revision_id", "canvas_id=$2 AND type_key='core.character' AND content_revision_id IS NOT NULL", []store.OrderBy{{Column: "id"}}, 100, 0, canvas)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var rev string
		if err := rows.Scan(&rev); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, rev)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if proposal.Name != "" {
			revision, readErr := creativecontent.RequireUsable(ctx, tx, id, "display")
			if readErr != nil || id == proposal.Base {
				continue
			}
			if !sameProposedIdentity(proposal, id, revision.Payload.Character) {
				// The photographer can correct the name or costume before
				// accepting. Only their save receipt for this proposal and
				// this live revision overrides a mismatch, never another card.
				accepted, err := tx.Exists(ctx, "creative_operation_receipts",
					"operation_type='shootdemo.project_card' AND result_kind='canvas_change' AND response->>'proposal_run_id'=$2 AND response->>'revision'=$3", proposal.SourceRun, id)
				if err != nil {
					return err
				}
				if !accepted {
					continue
				}
			}
		}
		if availableCard(ctx, tx, id) == nil {
			return nil
		}
	}
	return refuseTool("先确认本次角色卡。请核对画布与造型资料，先完成建卡提案，在画布卡就绪前不要列出创意方向、写文字卡或制作分镜。")
}

// Match the role and outfit, not a favorite style. The photographer may
// choose a different style group, or use an existing library revision.
func sameProposedIdentity(p characterProposal, id string, card *creativecontent.CharacterPayload) bool {
	if card == nil || id == p.Base {
		return false
	}
	if id == p.AssetRevision {
		return true
	}
	if p.IP != "" && card.IP != nil && !strings.EqualFold(strings.TrimSpace(p.IP), card.IP.Name) {
		return false
	}
	if !strings.EqualFold(strings.TrimSpace(p.Name), card.Name) && !slices.ContainsFunc(card.Aliases, func(name string) bool { return strings.EqualFold(name, p.Name) }) {
		return false
	}
	return p.Variant == "" || strings.EqualFold(strings.TrimSpace(p.Variant), card.Variant)
}
