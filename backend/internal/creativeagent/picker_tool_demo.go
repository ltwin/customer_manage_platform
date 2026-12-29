//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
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
				note := "已展示选图窗口。只说一句请摄影师调整推荐后点击「加入画布并发送」。等待回执，不调用其他工具。"
				if intentStudio && socialAfterChoice(h) {
					note = "请摄影师在灵感搜索里选参考。可指定分镜，发送后再为他写分镜脚本。只说一句，不调用工具。"
				}
				return []llmgateway.Message{
					{Role: llmgateway.RoleSystem, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: note}}},
					{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "等我选图。"}}}}, nil, nil
			}
		}
		return finishSocialTurn(ctx, h, m, name)
	}
}
func (p *presentResults) Info(context.Context) (*schema.ToolInfo, error) {
	if intentStudio {
		return &schema.ToolInfo{Name: presentResultsTool, Desc: "展示灵感搜索。用 groups、topics 组织已有结果与待搜词，不自动检索。可零推荐。调用一次后等待创作者。", ParamsOneOf: topicParams(p.h.service.SocialPlatforms())}, nil
	}
	if inspirationStudio {
		return &schema.ToolInfo{Name: presentResultsTool, Desc: "展示灵感搜索并交还选择。channels 是供人按需打开的公开短词，不会自动检索。可只开频道，不必推荐。推荐须先看图并 select_references。展示后停下。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{"title": {Type: schema.String, Desc: "可选的选图提示，最多 48 字，单行纯文本"}, "channel_platform": {Type: schema.String, Enum: p.h.service.SocialPlatforms(), Desc: "待搜词所属平台，不改变已搜结果"}, "channels": {Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "可省略。只为缺口补一两个相关短词，点击时再检索"}})}, nil
	}
	return &schema.ToolInfo{Name: presentResultsTool, Desc: "集中展示本轮 search_social 全部搜索页及 select_references 推荐。先看图再推荐。调用一次后停下，等本人选图并发送。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{"title": {Type: schema.String, Desc: "简短选图提示，可省略"}})}, nil
}
func (p *presentResults) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var args struct {
		searchPlan
		Title    string   `json:"title"`
		Channels []string `json:"channels"`
		Platform string   `json:"channel_platform"`
	}
	if err := strictArguments(raw, &args); err != nil {
		return "", err
	}
	// Invitation titles are display text, not the delimited shot records.
	args.Title = strings.NewReplacer("｜", "·", "|", "·").Replace(strings.TrimSpace(args.Title))
	if args.Title != "" && !phrase(args.Title, 48) {
		return "", refuseTool("请用 48 字以内的单行标题，不含尖括号或引用标记，也可省略标题。")
	}
	h := p.h
	exists := func(key string) (bool, error) {
		return h.scope.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key=$3 AND state='succeeded'", h.held.RunID, key)
	}
	required := []string{searchSocialTool, previewWebTool, selectRefsTool}
	if inspirationStudio {
		if args.Platform == "" {
			args.Platform = socialsearch.XHS
			if h.service.social[args.Platform] == nil {
				args.Platform = socialsearch.Pinterest
			}
		}
		if len(args.Channels) > 0 && h.service.social[args.Platform] == nil {
			return "", refuseTool("待搜词须指定已开放的平台。")
		}
		if len(args.Topics) > 0 || len(args.Groups) > 0 {
			if !intentStudio || len(args.Channels) > 0 {
				return "", refuseTool("分组请只用 groups 和 topics。")
			}
			if e := args.bind(ctx, h); e != nil {
				return "", e
			}
		}
		if len(args.Channels) > 6 {
			return "", refuseTool("最多提供 6 个频道。")
		}
		for i, v := range args.Channels {
			q, err := (socialsearch.Request{Query: v}).Normalize()
			if err != nil || !phrase(q.Query, 64) {
				return "", refuseTool("请提供不含链接的公开短词。")
			}
			args.Channels[i] = q.Query
		}
		required = []string{searchSocialTool}
		if len(args.Channels) > 0 || len(args.Topics) > 0 {
			required = nil
		}
	}
	for _, key := range required {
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
	var shots []topicGroup
	if intentStudio && socialAfterChoice(h) {
		err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			q, _, err := approvedMethods(ctx, tx, h.held.ConversationID)
			if err != nil {
				return err
			}
			for _, row := range q.Rows {
				shots = append(shots, topicGroup{ID: row.ID, Label: row.Label})
			}
			return nil
		})
		if err != nil {
			return "", err
		}
	}
	return marshalToolResult(map[string]any{"presented": true, "shots": shots, "title": args.Title, "channels": args.Channels, "channel_platform": args.Platform, "groups": args.Groups, "topics": args.Topics})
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
	case questionTool:
		return questionOffered(last)
	case choicesTool:
		var q choiceSheet
		return json.Unmarshal([]byte(last.Content), &q) == nil && (q.Kind == "production" || intentStudio) && q.valid()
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

func usedRecallWindow(messages []*schema.Message) bool {
	count := 0
	for i := len(messages) - 1; i >= 0; i-- {
		m := messages[i]
		if m.Extra["creative_history_group"] != nil || m.Role == schema.User {
			break
		}
		if m.Role != schema.Assistant {
			continue
		}
		for _, call := range m.ToolCalls {
			switch call.Function.Name {
			case recallViewsTool:
				count++
			case previewWebTool, readAssetTool, readCanvasTool:
				return count >= 2
			}
		}
	}
	return count >= 2
}
