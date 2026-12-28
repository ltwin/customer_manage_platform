//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var referenceStudio bool

func EnableReferenceStudio(allowFakeIP bool) {
	setupDirections(allowFakeIP)
	enableReferenceTools()
}

func enableReferenceTools() {
	reg := studioRoles()
	addSetReview(&reg)
	registerChildren(reg)
	referenceStudio = true
	extensionDelegate = finishShotProposal
	sheetDir = "var/v26/contact"
	extensionTurnTools = func([]*schema.Message) []string {
		return []string{choicesTool, directionTool, delegateTool, trialTool, searchImagesTool, previewWebTool, selectRefsTool}
	}
	extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: choicesTool, Version: 1, DisplayName: "分行选择", EffectClass: "read_only"}, bind: func(*runtimeHandler) tool.InvokableTool { return &choiceTool{} }})
	beforeExtensionTool = referenceAdmission
}

const choicesTool = "offer_choices"

type choiceRow struct {
	shotSpec
	ID      string `json:"id"`
	Label   string `json:"label"`
	Value   string `json:"value,omitempty"`
	Suggest string `json:"suggest,omitempty"`
}
type choiceSheet struct {
	researchMode  string
	answerOrdinal int64
	Kind          string      `json:"kind"`
	Title         string      `json:"title"`
	Options       []string    `json:"options"`
	Rows          []choiceRow `json:"rows"`
	Examples      []string    `json:"examples,omitempty"`
}
type choiceTool struct{}

func (*choiceTool) Info(context.Context) (*schema.ToolInfo, error) {
	params := map[string]*schema.ParameterInfo{
		"kind":     {Type: schema.String, Required: true, Enum: []string{"choice", "production"}},
		"title":    {Type: schema.String, Required: true, Desc: "短问题，24 字内"},
		"options":  {Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Required: true, Desc: "2–4 项，每项不超过 10 字"},
		"examples": {Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "可选，按选项顺序逐个解释"},
		"rows": {Type: schema.Array, Required: true, Desc: "1–8 行", ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
			"id":      {Type: schema.String, Required: true, Desc: "同一对象沿用上次唯一 ID，例如 s1"},
			"label":   {Type: schema.String, Required: true, Desc: "短标题，制作方式用 01、02 等"},
			"value":   {Type: schema.String, Desc: "明确的原选项文字。未定省略"},
			"suggest": {Type: schema.String, Desc: "建议的原选项文字。永不自动选择"},
		}}},
	}
	addLensFields(params["rows"].ElemInfo.SubParams, false)
	return &schema.ToolInfo{Name: choicesTool, Desc: "给创作者一张多行单选卡，每行选一个共同选项。制作方式 kind=production，options 依次为 实拍、CG 半合成、CG 全合成。只有 production 行可带 focal_mm、aspect、viewpoint、framing、tilt。镜头与构图和 value 仅预填本人明确说过的字段，其余全部省略。推荐制作方式单独放 suggest。发卡即停，不自行确认。", ParamsOneOf: schema.NewParamsOneOfByParams(params)}, nil
}

var productionOptions = []string{"实拍", "CG 半合成", "CG 全合成"}

func (q choiceSheet) valid() bool {
	if (q.Kind != "production" && q.Kind != "choice") || !phrase(q.Title, 24) || len(q.Options) < 2 || len(q.Options) > 4 || len(q.Rows) < 1 || len(q.Rows) > 8 {
		return false
	}
	if q.Kind == "production" && !slices.Equal(q.Options, productionOptions) {
		return false
	}
	if len(q.Examples) > 0 && len(q.Examples) != len(q.Options) {
		return false
	}
	for _, ex := range q.Examples {
		if !phrase(ex, 80) {
			return false
		}
	}
	for i, s := range q.Options {
		if !phrase(s, 10) || slices.Contains(q.Options[:i], s) {
			return false
		}
	}
	seen := map[string]bool{}
	for _, r := range q.Rows {
		if !r.validFor(q.Kind) {
			return false
		}
		if seen[r.ID] || !phrase(r.ID, 32) || !phrase(r.Label, 12) || (r.Value != "" && !slices.Contains(q.Options, r.Value)) || (r.Suggest != "" && !slices.Contains(q.Options, r.Suggest)) {
			return false
		}
		seen[r.ID] = true
	}
	return true
}
func (*choiceTool) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	var q choiceSheet
	if strictArguments(raw, &q) != nil || !q.valid() {
		return "", refuseTool("每行 ID 唯一，value 与 suggest 用选项原文或省略。production 必须依次给实拍、CG 半合成、CG 全合成。仅 production 可填镜头与构图，焦距 8–800 整数，其他字段用选项原文或省略。")
	}
	return marshalToolResult(q)
}

// Bind to the latest complete offer on this conversation. Only a later user
// message can answer. Showing a recommendation is never approval.
func methodsFromText(text, source string, q choiceSheet) []choiceRow {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	lines, _ = splitResearchChoice(lines)
	if len(lines) != len(q.Rows)+2 || lines[0] != "开始规划 · 逐镜制作方式" || lines[len(lines)-1] != "选择单 "+source || q.Kind != "production" || !q.valid() {
		return nil
	}
	var methods []choiceRow
	for i, s := range lines[1 : len(lines)-1] {
		v, ok := strings.CutPrefix(s, fmt.Sprintf("%02d · ", i+1))
		parts := strings.Split(v, " · ")
		spec, valid := parseShotSpec(parts[1:])
		if !ok || !valid || !slices.Contains(productionOptions, parts[0]) {
			return nil
		}
		row := q.Rows[i]
		row.Value, row.shotSpec = parts[0], spec
		methods = append(methods, row)
	}
	return methods
}
func approvedMethods(ctx context.Context, tx store.TxAccountScope, conversation string) (choiceSheet, string, error) {
	var q choiceSheet
	var source string
	var args, body []byte
	var ordinal int64
	missing := refuseTool("先确认镜数，用 offer_choices 交还每镜制作方式，等本人点击开始规划。若已发卡则停下，不补答。")
	err := tx.QueryRow(ctx, "creative_agent_steps", "run_id,input", "id=(SELECT id FROM creative_agent_steps WHERE account_id=$1 AND state='succeeded' AND tool_key=$2 AND input->'Arguments'->>'kind'='production' AND run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=$3) ORDER BY created_at DESC,ordinal DESC LIMIT 1)", choicesTool, conversation).Scan(&source, &args)
	var call struct{ Arguments choiceSheet }
	if err != nil || json.Unmarshal(args, &call) != nil {
		return q, "", missing
	}
	q = call.Arguments
	err = tx.QueryRow(ctx, "creative_agent_messages", "body,ordinal", "id=(SELECT id FROM creative_agent_messages WHERE account_id=$1 AND conversation_id=$2 AND role='user' AND status='complete' AND ordinal>(SELECT ordinal FROM creative_agent_messages WHERE account_id=$1 AND id=(SELECT trigger_message_id FROM creative_agent_runs WHERE account_id=$1 AND id=$3)) AND body::text LIKE '%开始规划 · 逐镜制作方式%' ORDER BY ordinal DESC LIMIT 1)", conversation, source).Scan(&body, &ordinal)
	var msg struct{ Blocks []struct{ Type, Text string } }
	if err != nil || json.Unmarshal(body, &msg) != nil {
		return q, "", missing
	}
	for _, b := range msg.Blocks {
		if b.Type != "text" {
			continue
		}
		if methods := methodsFromText(b.Text, source, q); len(methods) > 0 {
			q.Rows = methods
			_, q.researchMode = splitResearchChoice(strings.Split(strings.TrimSpace(b.Text), "\n"))
			q.answerOrdinal = ordinal
			return q, source, nil
		}
	}
	return q, "", missing
}
func referenceAdmission(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, name, args string) error {
	if err := childAdmission(ctx, tx, h, name, args); err != nil {
		return err
	}
	if name == choicesTool {
		prior, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key=$3 AND state='succeeded'", h.held.RunID, choicesTool)
		if err != nil {
			return err
		}
		if prior {
			return refuseTool("选择卡已发送。等待创作者。")
		}
	}
	if name != directionTool && name != trialTool && name != "compose_shots" && (name != editCanvasTool || !addsScene(args)) {
		return nil
	}
	if name != directionTool && !h.allowed(directionTool) && !h.allowed(trialTool) {
		return nil
	}
	q, _, err := approvedMethods(ctx, tx, h.held.ConversationID)
	if err != nil {
		return err
	}
	if name == directionTool {
		var brief directionBrief
		if json.Unmarshal([]byte(args), &brief) != nil || len(brief.Shots) != len(q.Rows) {
			return refuseTool("本次已确认 %d 镜，按序逐镜设计。", len(q.Rows))
		}
	}
	return nil
}

func plateFor(method string) string {
	switch method {
	case "实拍":
		return "现场成片"
	case "CG 半合成":
		return "保留实景"
	case "CG 全合成":
		return "人物底片"
	}
	return ""
}
