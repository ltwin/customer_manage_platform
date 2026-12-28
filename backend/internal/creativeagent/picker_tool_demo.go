//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

const presentResultsTool = "present_search_results"

type presentResults struct{ h *runtimeHandler }

func enablePickerTools() {
	beforeExtensionTool = pickerAdmission
	extensionTextOnly = pickerAcknowledgement
	previous := extensionTurnTools
	extensionTurnTools = func(msg []*schema.Message) []string { return append(previous(msg), presentResultsTool) }
	extensionTools = append(extensionTools, agentToolDefinition{
		entry:    ToolEntry{Key: presentResultsTool, Version: 1, DisplayName: "请选参考", EffectClass: "read_only"},
		deployed: func(s *Service) bool { return len(s.social.Platforms()) > 0 && s.webImporter != nil },
		bind:     func(h *runtimeHandler) tool.InvokableTool { return &presentResults{h} },
	})
	extensionDelegate = func(ctx context.Context, h *runtimeHandler, m *schema.Message, name string) ([]llmgateway.Message, []string, error) {
		if name == presentResultsTool && m.Role == schema.Tool && m.Extra["creative_history_group"] == nil {
			var out struct {
				Presented bool `json:"presented"`
			}
			if json.Unmarshal([]byte(m.Content), &out) == nil && out.Presented {
				return []llmgateway.Message{
					{Role: llmgateway.RoleSystem, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "已展示选图窗口。只说一句请摄影师调整推荐后点击「加入画布并发送」。等待回执，不调用其他工具。"}}},
					{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "等我选图。"}}}}, nil, nil
			}
		}
		return finishSocialTurn(ctx, h, m, name)
	}
}
func (*presentResults) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: presentResultsTool, Desc: "集中展示本轮 search_social 全部搜索页及 select_references 推荐。先看图再推荐。调用一次后停下，等本人选图并发送。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{"title": {Type: schema.String, Desc: "简短选图提示，可省略"}})}, nil
}
func (p *presentResults) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var args struct {
		Title string `json:"title"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return "", err
	}
	if args.Title != "" && !phrase(args.Title, 48) {
		return "", refuseTool("标题限48字。")
	}
	h := p.h
	exists := func(key string) (bool, error) {
		return h.scope.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key=$3 AND state='succeeded'", h.held.RunID, key)
	}
	for _, key := range []string{searchSocialTool, previewWebTool, selectRefsTool} {
		ok, err := exists(key)
		if err != nil {
			return "", err
		}
		if !ok {
			return "", refuseTool("先用 search_social 调研、preview_web_images 看图、select_references 推荐。没有合用结果时说明原因，停下让创作者手动选图。")
		}
	}
	if ok, err := exists(presentResultsTool); err != nil {
		return "", err
	} else if ok {
		return "", refuseTool("已展示，等待创作者选择。")
	}
	return marshalToolResult(map[string]any{"presented": true, "title": args.Title})
}

func pickerAcknowledgement(messages []*schema.Message) bool {
	if len(messages) == 0 {
		return false
	}
	last := delegateSource(messages)
	if last.Role != schema.Tool || last.Extra["creative_history_group"] != nil {
		return false
	}
	switch messageToolName(last, toolNameMap(messages)) {
	case choicesTool:
		var q choiceSheet
		return json.Unmarshal([]byte(last.Content), &q) == nil && q.Kind == "production" && q.valid()
	case presentResultsTool:
		var data struct{ Presented bool }
		return json.Unmarshal([]byte(last.Content), &data) == nil && data.Presented
	case directionTool:
		var d directionBrief
		if json.Unmarshal([]byte(last.Content), &d) == nil && d.Source != "" && d.valid() {
			return true
		}
		var ref struct {
			ID     string `json:"item_id"`
			Reader string `json:"read_tool"`
		}
		return json.Unmarshal([]byte(last.Content), &ref) == nil && ref.ID != "" && ref.Reader == readResultTool
	}
	return false
}
