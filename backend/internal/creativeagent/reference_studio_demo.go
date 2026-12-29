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
		if artStudio {
			return []string{questionTool, choicesTool, directionTool, delegateTool, trialTool, searchImagesTool, previewWebTool, selectRefsTool}
		}
		return []string{choicesTool, directionTool, delegateTool, trialTool, searchImagesTool, previewWebTool, selectRefsTool}
	}
	extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: choicesTool, Version: 1, DisplayName: "分行选择", EffectClass: "read_only"}, bind: func(*runtimeHandler) tool.InvokableTool { return &choiceTool{} }})
	if artStudio {
		extensionTools = append(extensionTools, agentToolDefinition{entry: ToolEntry{Key: questionTool, Version: 1, DisplayName: "请你选择", EffectClass: "read_only"}, bind: func(*runtimeHandler) tool.InvokableTool { return &askUser{} }})
	}
	beforeExtensionTool = referenceAdmission
}

const choicesTool = "offer_choices"

type choiceRow struct {
	Story    string `json:"story,omitempty"`
	Action   string `json:"action,omitempty"`
	Mood     string `json:"mood,omitempty"`
	SizeHint string `json:"size_hint,omitempty"`
	Link     string `json:"link,omitempty"`
	Tags     string `json:"tags,omitempty"`
	Ideas    string `json:"ideas,omitempty"`
	Intent   string `json:"-"`
	shotSpec
	ID      string `json:"id"`
	Label   string `json:"label"`
	Value   string `json:"value,omitempty"`
	Suggest string `json:"suggest,omitempty"`
}
type choiceSheet struct {
	Mode          string `json:"mode,omitempty"`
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
	if intentStudio {
		params["mode"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"free", "story"}, Desc: "production 行共用，自由分镜 free，剧情脚本 story"}
		for k, v := range map[string]string{"story": "仅连续镜填写共同短组名", "action": "脚本定格动作", "mood": "脚本情绪", "link": "与下一镜的衔接", "size_hint": "建议景别，不替人确定", "ideas": "可选创意短词，用顿号分开", "tags": "用户已指定的意图，顿号分隔"} {
			params["rows"].ElemInfo.SubParams[k] = &schema.ParameterInfo{Type: schema.String, Desc: v}
		}
	}
	return &schema.ToolInfo{Name: choicesTool, Desc: "给创作者一张多行单选卡，每行选一个共同选项。制作方式 kind=production，options 依次为 实拍、CG 半合成、CG 全合成。只有 production 行可带 focal_mm、aspect、viewpoint、framing、tilt。镜头与构图和 value 仅预填本人明确说过的字段，其余全部省略。推荐制作方式单独放 suggest。发卡即停，不自行确认。", ParamsOneOf: schema.NewParamsOneOfByParams(params)}, nil
}

var productionOptions = []string{"实拍", "CG 半合成", "CG 全合成"}

func (q choiceSheet) valid() bool {
	if q.Mode != "" && (!intentStudio || q.Kind != "production" || (q.Mode != "free" && q.Mode != "story")) {
		return false
	}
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
		for _, v := range []string{r.Story, r.Action, r.Mood, r.SizeHint, r.Link, r.Tags, r.Ideas} {
			if v != "" && (!intentStudio || q.Kind != "production" || !phrase(v, 120)) {
				return false
			}
		}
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
	if err := strictArguments(raw, &q); err != nil {
		return "", err
	}
	if intentStudio && q.Mode == "story" {
		for _, row := range q.Rows {
			if !phrase(row.Story, 28) || !phrase(row.Action, 120) {
				return "", refuseTool("剧情组图每行必须有单独的 action 动作，story 只填同一段的短组名，最多 28 字。")
			}
		}
	}
	if !q.valid() {
		return "", refuseTool("每行 ID 唯一，value 与 suggest 用选项原文或省略。production 必须依次给实拍、CG 半合成、CG 全合成。仅 production 可填镜头与构图，焦距 8–800 整数，其他字段用选项原文或省略。")
	}
	return marshalToolResult(q)
}

// Bind to the latest complete offer on this conversation. Only a later user
// message can answer. Showing a recommendation is never approval.
func methodsFromText(text, source string, q choiceSheet) []choiceRow {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	lines, _ = splitResearchChoice(lines)
	editable := intentStudio && len(lines) >= 3 && strings.Contains(lines[1], " 〔")
	if (!editable && len(lines) != len(q.Rows)+2) || len(lines) < 3 || len(lines) > 10 || lines[0] != "开始规划 · 逐镜制作方式" || lines[len(lines)-1] != "选择单 "+source || q.Kind != "production" || !q.valid() {
		return nil
	}
	var methods []choiceRow
	used := map[string]bool{}
	for i, s := range lines[1 : len(lines)-1] {
		v, ok := strings.CutPrefix(s, fmt.Sprintf("%02d · ", i+1))
		var row choiceRow
		if editable {
			var extra string
			v, extra, ok = strings.Cut(v, " 〔")
			if !ok || !strings.HasPrefix(s, fmt.Sprintf("%02d · ", i+1)) {
				return nil
			}
			id, description, found := strings.Cut(extra, "〕")
			if !found || !phrase(id, 32) || used[id] || !phrase(description, 620) {
				return nil
			}
			used[id] = true
			for _, r := range q.Rows {
				if r.ID == id {
					row = r
					break
				}
			}
			if row.ID == "" {
				if !strings.HasPrefix(id, "u-") {
					return nil
				}
				row = choiceRow{ID: id, Label: fmt.Sprintf("%02d", i+1)}
			}
			row.Intent = description
		} else {
			row = q.Rows[i]
		}
		parts := strings.Split(v, " · ")
		spec, valid := parseShotSpec(parts[1:])
		if !ok || !valid || !slices.Contains(productionOptions, parts[0]) {
			return nil
		}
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
	if artStudio {
		if err := questionAdmission(ctx, tx, h, name); err != nil {
			return err
		}
	}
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
