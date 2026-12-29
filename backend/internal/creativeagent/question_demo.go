//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"strings"
	"unicode"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const questionTool = "ask_user"

type askUser struct{}
type questionCard struct {
	Questions []struct {
		Question string `json:"question"`
		Options  []struct {
			Label       string `json:"label"`
			Description string `json:"description,omitempty"`
			Recommended bool   `json:"recommended,omitempty"`
		} `json:"options,omitempty"`
	} `json:"questions"`
}

func (*askUser) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: questionTool, Desc: "用一张通用问答卡询问仍需本人决定的 1–3 个简单问题。每题独立单选，也可直接输入。只传纯文字，无操作与授权。逐镜预填、选图、付费确认等已有专用交互不能代替。单独调用，发卡后等待回答。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"questions": {Type: schema.Array, Required: true, ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
			"question": {Type: schema.String, Required: true, Desc: "独立问题，60 字内"},
			"options": {Type: schema.Array, Desc: "2–4 项，纯输入题省略", ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
				"label":       {Type: schema.String, Required: true, Desc: "选项，24 字内"},
				"description": {Type: schema.String, Desc: "一句差异或理由，60 字内"},
				"recommended": {Type: schema.Boolean, Desc: "最多推荐一项，给出理由，不自动选择"},
			}}},
		}}},
	})}, nil
}

func questionText(s string, limit int) bool {
	return phrase(s, limit) && strings.TrimSpace(s) == s && !strings.HasPrefix(s, "/") && !strings.Contains(s, "://") && strings.IndexFunc(s, func(r rune) bool { return unicode.Is(unicode.Cf, r) }) < 0
}
func (card questionCard) valid() bool {
	if len(card.Questions) < 1 || len(card.Questions) > 3 {
		return false
	}
	seen := map[string]bool{}
	for _, q := range card.Questions {
		if seen[q.Question] || !questionText(q.Question, 60) || len(q.Options) == 1 || len(q.Options) > 4 {
			return false
		}
		seen[q.Question] = true
		labels := map[string]bool{}
		hasPick := false
		for _, o := range q.Options {
			if labels[o.Label] || !questionText(o.Label, 24) || (o.Description != "" && !questionText(o.Description, 60)) || (o.Recommended && (hasPick || o.Description == "")) {
				return false
			}
			labels[o.Label] = true
			hasPick = hasPick || o.Recommended
		}
	}
	return true
}
func (*askUser) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	var card questionCard
	if err := strictArguments(raw, &card); err != nil {
		return "", err
	}
	if !card.valid() {
		return "", refuseTool("请给 1–3 个不同的简短问题。每题省略选项或提供 2–4 个不同的纯文字选项，最多推荐一项并写明理由。")
	}
	return marshalToolResult(card)
}
func questionOffered(m *schema.Message) bool {
	var card questionCard
	return artStudio && m.Role == schema.Tool && m.Extra["creative_history_group"] == nil && json.Unmarshal([]byte(m.Content), &card) == nil && card.valid()
}

// Steps for siblings exist before dispatch. Do not let the model answer
// its own question, or follow it with a write in the same turn.
func questionAdmission(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, name string) error {
	if name == questionTool {
		duplicate, err := tx.Count(ctx, "creative_agent_steps", "run_id=$2 AND tool_key IN ($3,$4,$5,$6,$7) AND state IN ('prepared','succeeded')", h.held.RunID, questionTool, choicesTool, directionTool, presentResultsTool, generationOfferTool)
		if err != nil {
			return err
		}
		if duplicate > 1 {
			return refuseTool("本轮只发一张卡，停止操作，等待回答。")
		}
		return nil
	}
	asked, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key=$3 AND state IN ('prepared','succeeded')", h.held.RunID, questionTool)
	if err != nil {
		return err
	}
	if asked {
		return refuseTool("已交还选择，等本人回答后再继续。")
	}
	return nil
}
