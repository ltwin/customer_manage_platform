//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"

	"github.com/cloudwego/eino/components/tool"

	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var reviewStudio bool

func EnableReviewStudio(allowFakeIP bool) {
	setupDirections(allowFakeIP)
	sheetDir = "var/v24/contact"
	enableReviewer()
}

func setupDirections(allowFakeIP bool) {
	EnablePhotographer(allowFakeIP)
	previous := extensionCurrentInputsOnly
	extensionCurrentInputsOnly = func(s *creativeskill.Snapshot) bool {
		if s.Origin == "platform" {
			switch meta := s.Manifest.Metadata["metadata"].(type) {
			case map[string]string:
				if meta["prompt-scope"] == "confirmed-direction" {
					return true
				}
			case map[string]any:
				if meta["prompt-scope"] == "confirmed-direction" {
					return true
				}
			}
		}
		return previous(s)
	}
}

// V24 compatibility only. V25 installs the delegation tool without redirects.
func enableReviewer() {
	reviewStudio = true
	extensionDelegate = dispatchVisual
	extensionTurnTools = reviewPriorities
	extensionRestrictedTool = isolatedTool
	beforeExtensionTool = reviewAdmission
	extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: directionTool, Version: 1, DisplayName: "确认分镜方向", EffectClass: "read_only"}, bind: func(*runtimeHandler) tool.InvokableTool { return &proposeShots{} }})
	for _, item := range []struct{ key, label string }{{delegateTool, "派遣视觉评审"}, {observeTool, "独立观察白模"}, {critiqueTool, "复核动作与构图"}} {
		extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: item.key, Version: 1, DisplayName: item.label, EffectClass: "read_only"}, bind: func(h *runtimeHandler) tool.InvokableTool { return &reviewTool{h, item.key} }})
	}
}
func isolatedTool(msgs []llmgateway.Message) string {
	if len(msgs) != 2 || msgs[0].Role != llmgateway.RoleSystem || len(msgs[0].Blocks) == 0 {
		return ""
	}
	return reviewerKey(msgs[0].Blocks[0].Text)
}
func reviewerKey(prompt string) string {
	switch prompt {
	case blindFrames:
		return observeTool
	case visualGuide:
		return critiqueTool
	default:
		return ""
	}
}

func reviewAdmission(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, name, args string) error {
	step, _ := h.current.get()
	for _, rule := range []struct{ prompt, tool string }{{blindFrames, observeTool}, {visualGuide, critiqueTool}} {
		blind, err := tx.Exists(ctx, "creative_agent_steps", "id=$2 AND run_id=$3 AND kind='model' AND input->'Messages'->0->'Blocks'->0->>'Text'=$4", step, h.held.RunID, rule.prompt)
		if err != nil {
			return err
		}
		if blind {
			if name != rule.tool {
				return refuseTool("视觉评审只能返回本阶段报告。")
			}
			return nil
		}
	}
	if name == observeTool || name == critiqueTool {
		return refuseTool("不能代替子代理签发审片结果。")
	}
	return checkReviewScope(ctx, tx, h, name, args)
}
func addsScene(raw string) bool {
	var in struct {
		Actions []struct {
			TypeKey string `json:"node_type"`
		}
	}
	if json.Unmarshal([]byte(raw), &in) != nil {
		return false
	}
	for _, a := range in.Actions {
		if a.TypeKey == "scene" {
			return true
		}
	}
	return false
}
func checkReviewScope(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, name, args string) error {
	if name == trialTool || (name == delegateTool && !childStudio) {
		maxCalls := 2
		if name == delegateTool {
			maxCalls = 1
		}
		over, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key=$3 AND state IN ('prepared','succeeded') AND (SELECT count(*) FROM creative_agent_steps WHERE account_id=$1 AND run_id=$2 AND tool_key=$3 AND state IN ('prepared','succeeded'))>$4", h.held.RunID, name, maxCalls)
		if err != nil {
			return err
		}
		if over {
			return refuseTool("已到本轮审片上限，交还创作者。")
		}
	}
	if name == editCanvasTool || name == trialTool || name == "compose_shots" {
		hold, readErr := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key=$3 AND state IN ('prepared','succeeded')", h.held.RunID, directionTool)
		if readErr != nil {
			return readErr
		}
		if hold {
			return refuseTool("已给出方向，先等创作者确认，不继续搭景或试摆。")
		}
	}
	if name == editCanvasTool && h.requiresCharacter() && h.allowed(directionTool) && addsScene(args) {
		if _, err := confirmedDirection(ctx, tx, h.held.RunID); err != nil {
			return err
		}
	}
	return outfitAdmission(ctx, tx, h, name, args)
}
