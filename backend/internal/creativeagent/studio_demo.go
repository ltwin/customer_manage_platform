//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const suggestTool = "push_suggestions"

// The demo process chooses a single version before constructing the service.
var collaborativeStudio bool

func EnableStudio() {
	EnableShotSeries()
	collaborativeStudio = true
	beforeExtensionTool = studioAdmission
	extensionToolVisible = studioVisible
	extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: shotReadTool, Version: 1, DisplayName: "核对机位与现场", EffectClass: "read_only"}, bind: func(h *runtimeHandler) tool.InvokableTool { return &shotReader{h} }, resources: sceneResources(false)})
	extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: trialTool, Version: 1, DisplayName: "同机位试摆", EffectClass: "read_only"}, bind: func(h *runtimeHandler) tool.InvokableTool { return &auditionTool{h} }, resources: sceneResources(false)})
	extensionTools = append(extensionTools, agentToolDefinition{
		entry: ToolEntry{Key: suggestTool, Version: 1, DisplayName: "建议回复", EffectClass: "read_only"},
		bind:  func(*runtimeHandler) tool.InvokableTool { return &suggestionsTool{} },
	})
}

// Opt-in only for an explicitly selected, frozen platform package in this
// demo. A tool list can narrow the offered surface, never grant a capability.
// Keep normal runtime, ACL and deployment checks in allowed and dispatch.
func studioVisible(h *runtimeHandler, name string) bool {
	s := h.held.Skill
	if s == nil || s.Origin != "platform" {
		return true
	}
	raw, _ := s.Manifest.Metadata["allowed-tools"].(string)
	if raw == "" {
		return true
	}
	if outfitStudio && raw == reviewSheetTool {
		return name == reviewSheetTool
	}
	switch name {
	case readResultTool, readSkillTool, loadSkillTool, searchSkillsTool, readHistoryTool, updatePlanTool:
		return true
	}
	for _, entry := range strings.Fields(raw) {
		if name == entry {
			return true
		}
	}
	return false
}

type suggestionsTool struct{}
type suggestedReplies struct {
	Items []string `json:"items"`
}

func (*suggestionsTool) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: suggestTool, Desc: "当用户面临创意分歧时，在当前回答下给出 1–3 条可以直接以用户口吻回复的建议气泡，每轮只用一次。使用纯文字，不传命令、链接、编号或隐含授权。没有分歧可以不调用。只供编辑，不执行建议，不代表用户做了选择。调用后用一两句话交还选择。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"items": {Type: schema.Array, Required: true, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "自然、具体、不重复的短回复，每项至多 36 字。可传空数组撤回本轮建议。"},
	})}, nil
}

func (*suggestionsTool) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	var v suggestedReplies
	if err := strictArguments(raw, &v); err != nil {
		return "", err
	}
	if v.Items == nil || len(v.Items) > 3 {
		return "", refuseTool("建议最多三项。")
	}
	seen := map[string]bool{}
	for i, s := range v.Items {
		s = strings.TrimSpace(s)
		if s == "" || seen[s] || utf8.RuneCountInString(s) > 36 || strings.HasPrefix(s, "/") || strings.Contains(s, "@[") || strings.Contains(s, "://") || strings.ContainsAny(s, "<>") || strings.IndexFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) >= 0 {
			return "", refuseTool("只给用户能看到并编辑的简短明文，不能重复、夹带命令或引用。")
		}
		seen[s] = true
		v.Items[i] = s
	}
	return marshalToolResult(v)
}

// The complete batch is journaled before dispatch. A pending proposal
// blocks downstream work in either call order and on checkpoint replay.
func studioAdmission(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, name, args string) error {
	if name == suggestTool || name == "propose_character" || name == updatePlanTool {
		return nil
	}
	if name == editCanvasTool && onlyIdeas(args) {
		return nil
	}
	for _, d := range agentToolDefinitions() {
		if d.entry.Key != name {
			continue
		}
		if d.entry.EffectClass == "read_only" && name != renderViewTool && name != trialTool {
			return nil
		}
		break
	}
	hold, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key='propose_character' AND state IN ('prepared','succeeded')", h.held.RunID)
	if err != nil {
		return err
	}
	if hold {
		return refuseTool("已把造型选择交还创作者。本轮停止制作，不重试、不改用其他工具。可给建议气泡，然后简短收尾。等对方确认画布角色卡再接受下一轮委托。")
	}
	return nil
}
func onlyIdeas(raw string) bool {
	var r struct {
		Actions []struct {
			Kind string `json:"type"`
			Node string `json:"node_type"`
		} `json:"actions"`
	}
	if json.Unmarshal([]byte(raw), &r) != nil || len(r.Actions) == 0 {
		return false
	}
	for _, a := range r.Actions {
		if a.Kind != "add_node" || a.Node != "text" {
			return false
		}
	}
	return true
}
