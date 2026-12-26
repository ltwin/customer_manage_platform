//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativegeneration"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const generationOfferTool = "propose_generation"

func registerOfferTools() {
	extensionTools = append(extensionTools, agentToolDefinition{
		entry: ToolEntry{Key: reviewSheetTool, Version: 1, DisplayName: "核对生成结果", EffectClass: "read_only"},
		bind:  func(h *runtimeHandler) tool.InvokableTool { return &sheetCheck{h: h} },
	})
	extensionTools = append(extensionTools, agentToolDefinition{
		entry: ToolEntry{Key: generationOfferTool, Version: 1, DisplayName: "准备生成选项", EffectClass: "write", MaxImpact: 1},
		bind:  func(h *runtimeHandler) tool.InvokableTool { return &offerTool{h} },
	})
}

type offerTool struct{ h *runtimeHandler }
type studioOffer struct {
	Purpose    string   `json:"purpose"`
	Title      string   `json:"title"`
	Prompt     string   `json:"prompt"`
	Model      string   `json:"model"`
	Parameters string   `json:"parameters_json"`
	Revisions  []string `json:"references,omitempty"`
	Document   string   `json:"document_id,omitempty"`
	Marker     string   `json:"shot,omitempty"`
	Revision   int64    `json:"scene_revision,omitempty"`
}

func (t *offerTool) Info(context.Context) (*schema.ToolInfo, error) {
	var menu strings.Builder
	for _, m := range t.h.service.generationModels() {
		fmt.Fprintf(&menu, "\n%s %s", m.Key, m.Kind)
		if m.Kind == "image" {
			if creativegeneration.StudioImageReference(m) {
				menu.WriteString(" 可用参考图")
			} else {
				menu.WriteString(" 限纯文字生图")
			}
		}
		for _, p := range m.Parameters {
			fmt.Fprintf(&menu, " %s=%s", p.Key, strings.Join(p.Options, "/"))
			if len(p.Modes) > 0 {
				fmt.Fprintf(&menu, "(%s)", strings.Join(p.Modes, "/"))
			}
		}
	}
	if menu.Len() == 0 {
		menu.WriteString(" 暂无可用模型，请告知创作者，可使用已有图片。")
	}
	wording := "完整的生成提示词，只描述画面，不写命令、内部编号、链接。"
	if outfitStudio {
		wording += " 三视图只写不含画风的造型、版式和限制正文。严禁写画风、上色方式，工具会按角色提案自动装配。"
	}
	return &schema.ToolInfo{Name: generationOfferTool, Desc: "在画布创建可编辑的图片或视频生成草稿并推送模型选项。不会执行或扣费。每次只提一个方案，等人确认。用于建卡时须先完成本轮 propose_character，不要并发。无需另建图片节点。可用模型和参数" + menu.String(),
		ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
			"purpose":         {Type: schema.String, Required: true, Enum: []string{"media", "character_sheet", "storyboard"}, Desc: "单独出图或视频 media，三视图用于建卡 character_sheet，已有分镜渲染 storyboard。"},
			"title":           {Type: schema.String, Required: true, Desc: "成品短名"},
			"prompt":          {Type: schema.String, Required: true, Desc: wording},
			"model":           {Type: schema.String, Required: true, Desc: "从可用目录选择模型标识。"},
			"parameters_json": {Type: schema.String, Required: true, Desc: "仅填所选模型支持的参数 JSON 对象字符串，图像请明确画幅、分辨率和画质。"},
			"references":      {Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "按输入顺序选定本画布可用素材修订。建卡沿用造型提案已核对参考，分镜渲染由画布固定取景图，两种情形均省略。"},
			"document_id":     {Type: schema.String, Desc: "仅分镜，明确场景文档"},
			"shot":            {Type: schema.String, Desc: "仅分镜，标记 ID"},
			"scene_revision":  {Type: schema.Integer, Desc: "仅分镜，已读取的场景修订"},
		})}, nil
}

// A proposal from a different conversation, or an earlier outfit that has
// since been superseded, is not evidence of the current character choice.
func latestProposal(ctx context.Context, tx store.TxAccountScope, conversation, run string) (characterProposal, error) {
	var v characterProposal
	condition := "run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=$2)"
	key := conversation
	if run != "" {
		condition = "run_id=$2"
		key = run
	}
	rows, err := tx.QueryPage(ctx, "creative_agent_context_items", "payload, run_id",
		"kind='tool_result' AND retained_until>clock_timestamp() AND source_step_id_snapshot IN (SELECT id FROM creative_agent_steps WHERE account_id=$1 AND "+condition+" AND tool_key='propose_character' AND state='succeeded')",
		[]store.OrderBy{{Column: "created_at", Desc: true}, {Column: "id", Desc: true}}, 1, 0, key)
	if err != nil {
		return v, err
	}
	defer rows.Close()
	if !rows.Next() {
		return v, rows.Err()
	}
	var raw []byte
	if err = rows.Scan(&raw, &v.SourceRun); err != nil {
		return v, err
	}
	err = json.Unmarshal(raw, &v)
	return v, err
}

func (h *runtimeHandler) roleForOffer(ctx context.Context) (characterProposal, error) {
	var v characterProposal
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var e error
		v, e = latestProposal(ctx, tx, "", h.held.RunID)
		return e
	})
	if err != nil {
		return v, err
	}
	if v.Name == "" {
		return v, refuseTool("先完成本轮 propose_character，写清外貌和服装，再单独调用本工具。")
	}
	if v.Appearance == "" || v.Question != "" || v.Turnaround != "" || v.Asset != "" {
		return v, refuseTool("造型有待选项或已有设定图，先让创作者确认，勿重复生图。")
	}
	return v, nil
}

// Keep the selected style in the draft itself, including when the model
// only mentioned it in the title. Canvas and chat can both edit this line.
func styledSheetPrompt(text, style string) string {
	label := map[string]string{"cel": "2D 赛璐璐", "cg": "半写实 CG", "realistic": "写实摄影"}[style]
	if label == "" {
		label = "半写实 CG"
	}
	first, body, found := strings.Cut(text, "\n")
	if found && (strings.HasPrefix(first, "设定图画风：") || strings.HasPrefix(first, "设定图画风:")) {
		text = body
	}
	return "设定图画风：" + label + "\n" + text
}

func (t *offerTool) inputs(ctx context.Context, a *studioOffer, c creativecanvas.Canvas, kind string) ([]string, error) {
	refs := a.Revisions
	allowed := []string{"image"}
	if kind == "video" {
		allowed = append(allowed, "video", "audio")
	}
	switch a.Purpose {
	case "character_sheet":
		if kind != "image" {
			return nil, refuseTool("建卡请选择图片模型。")
		}
		role, err := t.h.roleForOffer(ctx)
		if err != nil {
			return nil, err
		}
		if extensionImageImport != nil && len(role.References) == 0 {
			return nil, refuseTool("三视图缺少画布参考。先导入已选的角色原图，核对后重新 propose_character 填 references 和 uses。没有可用图就停下说明，不得改用 media。")
		}
		if len(refs) > 0 && !slices.Equal(refs, role.References) {
			return nil, refuseTool("请沿用角色资料中核对过的参考，省略 references。")
		}
		refs = role.References
		if outfitStudio {
			a.Prompt, err = outfitDirection(a.Prompt, role.Style)
			if err != nil {
				return nil, err
			}
			a.Title = excerpt(role.Name+" · 三视图", 90)
		} else {
			a.Prompt = styledSheetPrompt(a.Prompt, role.Style)
		}
	case "media":
		if extensionImageImport != nil {
			var proposal characterProposal
			err := t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
				var err error
				proposal, err = latestProposal(ctx, tx, "", t.h.held.RunID)
				return err
			})
			if err != nil {
				return nil, err
			}
			if proposal.Name != "" {
				return nil, refuseTool("本轮正在建卡，只能用 character_sheet 和已核对的画布参考。")
			}
		}
	case "storyboard":
		if kind != "image" || a.Document == "" || a.Marker == "" || a.Revision < 1 || len(refs) > 0 {
			return nil, refuseTool("分镜按指定场景、标记、修订固定白模和灯光，省略 references 并选图片模型。")
		}
		return nil, nil
	default:
		return nil, refuseTool("请检查生成用途。")
	}
	if a.Document != "" || a.Marker != "" || a.Revision != 0 {
		return nil, refuseTool("当前生成方案不接受分镜来源。")
	}
	ids := []string{}
	for _, input := range refs {
		id, err := visibleRevision(c, input, allowed...)
		if err != nil {
			return nil, err
		}
		if slices.Contains(ids, id) {
			return nil, refuseTool("同一参考只使用一次。")
		}
		ids = append(ids, id)
	}
	if kind == "image" && len(ids) > 9 || len(ids) > 50 {
		return nil, refuseTool("参考数过多，请精简。")
	}
	return ids, nil
}

func (t *offerTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a studioOffer
	if err := strictArguments(raw, &a); err != nil {
		return "", err
	}
	h := t.h
	step := toolStepFrom(ctx)
	if step == "" {
		return "", ErrRunState
	}
	a.Title = strings.TrimSpace(a.Title)
	a.Prompt = strings.TrimSpace(a.Prompt)
	if a.Title == "" || utf8.RuneCountInString(a.Title) > 100 || a.Prompt == "" || utf8.RuneCountInString(a.Prompt) > 16000 || strings.Contains(a.Prompt, "@[") {
		return "", refuseTool("请使用短标题和完整的纯文本生成提示词。")
	}
	models := h.service.generationModels()
	pos := slices.IndexFunc(models, func(m creativegeneration.Model) bool { return m.Key == a.Model })
	if pos < 0 {
		return "", refuseTool("该生成模型尚未接入，请选当前目录的模型或复用已有图。")
	}
	model := models[pos]
	var params map[string]any
	if len(a.Parameters) > 8192 || json.Unmarshal([]byte(a.Parameters), &params) != nil || params == nil {
		return "", refuseTool("请只提交当前模型支持的参数对象。")
	}
	norm, err := h.service.generator.DraftParameters(model.Key, "core."+model.Kind, params)
	if err != nil {
		return "", asRefusal(err)
	}
	c, err := h.studioCanvas(ctx)
	if err != nil {
		return "", err
	}
	refs, err := t.inputs(ctx, &a, c, model.Kind)
	if err != nil {
		return "", err
	}
	if (len(refs) > 0 || a.Purpose == "storyboard") && model.Kind == "image" && !creativegeneration.StudioImageReference(model) {
		return "", refuseTool("本机图生图请选择目录中标明可用参考图的模型，保留原有素材。")
	}
	draft := creativecanvas.GenerationOfferInput{Sheet: outfitStudio && a.Purpose == "character_sheet", Canvas: c.ID, Kind: model.Kind, Title: a.Title, Model: model.Key, Prompt: a.Prompt, Parameters: norm, Sources: refs}
	if a.Purpose == "storyboard" {
		draft.Shot = &creativecanvas.ShotTarget{Document: a.Document, Marker: a.Marker, Revision: fmt.Sprint(a.Revision)}
	}
	data, err := json.Marshal(draft)
	if err != nil {
		return "", err
	}
	cmd := creativeops.Command{OperationID: toolOperation(h.held.RunID + "/" + step), Payload: data, CreatedAt: time.Now().UTC()}
	cmd.Guard = func(ctx context.Context, tx store.TxAccountScope, _ string, _ creativeops.Command) error {
		if err := h.service.admitRunInTx(ctx, tx, h.held); err != nil {
			return err
		}
		if a.Purpose == "storyboard" {
			if err := h.validateShotOffer(ctx, tx, a); err != nil {
				return err
			}
		}
		prior, err := tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key='propose_generation' AND state='succeeded' AND id<>$3", h.held.RunID, step)
		if err != nil {
			return err
		}
		if prior {
			return refuseTool("生成方案已交给创作者，等待确认。")
		}
		return nil
	}
	receipt, err := creativecanvas.PlaceGenerationDraft(ctx, h.scope, cmd)
	if err != nil {
		return "", asRefusal(err)
	}
	var out map[string]string
	if err = json.Unmarshal(receipt.Outcome.Response, &out); err != nil {
		return "", err
	}
	out["purpose"] = a.Purpose
	if draft.Sheet {
		for k, text := range outfitArt {
			out["art_"+k] = text
		}
	}
	if a.Purpose == "storyboard" {
		out["document_id"] = a.Document
		out["shot"] = a.Marker
		out["scene_revision"] = fmt.Sprint(a.Revision)
	}
	out["status"] = "awaiting_confirmation"
	out["kind"] = model.Kind
	return marshalToolResult(out)
}

func (h *runtimeHandler) validateShotOffer(ctx context.Context, tx store.TxAccountScope, a studioOffer) error {
	if err := sceneConsentInTx(ctx, tx, h.held.ConsentID); err != nil {
		return err
	}
	if _, err := h.setCanvas(ctx, tx, a.Document); err != nil {
		return err
	}
	doc, err := creativedocument.ReadCurrentInTx(ctx, tx, a.Document, "scene")
	if err != nil || doc.Revision != a.Revision || doc.Document.TrashedAt != nil {
		return refuseTool("来源场景已变化，请核对原委托，不要自动换版。")
	}
	var body struct {
		Timeline struct {
			Markers []struct {
				ID     string `json:"id"`
				Camera string `json:"camera_object_id"`
			} `json:"markers"`
		} `json:"timeline"`
	}
	if json.Unmarshal(doc.Content.Payload.Scene, &body) != nil {
		return refuseTool("请核对场景。")
	}
	for _, marker := range body.Timeline.Markers {
		if marker.ID == a.Marker && marker.Camera != "" {
			return nil
		}
	}
	return refuseTool("没有找到本镜和相机。请按标记读取原版本。")
}
