//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const selectRefsTool = "select_references"

var studyPurposes = []string{"character", "pose", "composition", "lighting", "location"}
var studyLabels = map[string]string{"character": "角色设定", "pose": "动作", "composition": "分镜构图", "lighting": "光影", "location": "场地"}

func validPurpose(p string) bool { return slices.Contains(studyPurposes, p) }

func enableSelections() {
	extensionImageImport = func(h *runtimeHandler) tool.InvokableTool {
		return &selectedImport{&importWebImagesToolImpl{handler: h}}
	}
	extensionTools = append(extensionTools, agentToolDefinition{
		entry:    ToolEntry{Key: selectRefsTool, Version: 1, DisplayName: "按用途选图", EffectClass: "read_only"},
		deployed: func(s *Service) bool { return s.fetcher != nil && s.webImporter != nil },
		bind:     func(h *runtimeHandler) tool.InvokableTool { return &selector{h} },
	})
}

type selector struct{ h *runtimeHandler }
type studyPick struct {
	Preview string `json:"preview_id"`
	Number  int    `json:"number"`
	Use     string `json:"use"`
}
type selectionArgs struct {
	OutfitStudy
	Identity string      `json:"identity,omitempty"`
	Purpose  string      `json:"purpose"`
	Items    []studyPick `json:"items"`
}

// These are coordinates in immutable search results, not URLs from the model.
type selectedImage struct {
	Run    string `json:"run"`
	Block  string `json:"block"`
	Number int    `json:"number"`
	Use    string `json:"use"`
}
type recommendation struct {
	OutfitStudy
	Identity string          `json:"identity,omitempty"`
	ID       string          `json:"selection_id"`
	Purpose  string          `json:"purpose"`
	Items    []selectedImage `json:"items"`
}

func (*selector) Info(context.Context) (*schema.ToolInfo, error) {
	info := &schema.ToolInfo{Name: selectRefsTool, Desc: "看过 preview_web_images 后，替创作者选好一组默认图。按用途分别调用。只推荐，不写入。制作三视图请用返回的 selection_id 调 import_web_images，再核对画布原图。"}
	params := map[string]*schema.ParameterInfo{
		"identity": {Type: schema.String, Desc: "角色设定必填。根据独立来源核对主图可见的身份标志和本套服装特征，说明吻合点，最多 120 字。不能只凭标题或武器。"},
		"purpose":  {Type: schema.String, Required: true, Enum: studyPurposes, Desc: "同版造型 character、动作 pose、分镜构图 composition、光影 lighting 或场地 location。"},
		"items": {Type: schema.Array, Required: true, Desc: "跨批次选 1–4 张互补参考，主参考在前。角色主图必须先单张放大查看，传单张的 preview_id。", ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
			"preview_id": {Type: schema.String, Required: true, Desc: "所看临时图返回的 preview_id。"},
			"number":     {Type: schema.Integer, Required: true, Desc: "左上角的原图编号，起始为 1。"},
			"use":        {Type: schema.String, Required: true, Desc: "简述这张图具体用在哪，例如 侧面 · 右肩甲与衣领，60 字内。"},
		}}},
	}
	if outfitStudio {
		outfitFields(params)
	}
	info.ParamsOneOf = schema.NewParamsOneOfByParams(params)
	return info, nil
}

// A retained result must belong to this conversation, and its tool block
// must remain visible. Recheck access on both recommendation and import.
func (h *runtimeHandler) studyRecord(ctx context.Context, step, toolKey string, dst any) error {
	if len(step) > 80 || !strings.HasPrefix(step, "ccst_") {
		return refuseTool("请复制本对话工具返回的原编号。")
	}
	var data []byte
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		ok, err := allowProof(ctx, tx, h)
		if err != nil {
			return err
		}
		if !ok {
			return refuseTool("本轮未开启看图，不能核对调研选择。")
		}
		if err = tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		return tx.QueryRow(ctx, "creative_agent_context_items", "payload",
			`source_step_id_snapshot=$2 AND kind='tool_result' AND retained_until>clock_timestamp()
   AND run_id IN (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=$3)
   AND run_id IN (SELECT run_id FROM creative_agent_steps WHERE account_id=$1 AND id=$2 AND state='succeeded' AND tool_key=$4)
   AND run_id IN (SELECT run_id FROM creative_agent_blocks WHERE account_id=$1 AND source_key=$5 AND type='tool' AND hidden=false)`,
			step, h.held.ConversationID, toolKey, "call:"+step).Scan(&data)
	})
	if err != nil && !errors.Is(err, store.ErrNoRows) {
		return err
	}
	if err != nil || json.Unmarshal(data, dst) != nil {
		return refuseTool("未能核对本对话的调研记录，请检查工具编号和有效期。")
	}
	return nil
}

func (t *selector) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var a selectionArgs
	if err := strictArguments(raw, &a); err != nil {
		return "", err
	}
	if !validPurpose(a.Purpose) || len(a.Items) == 0 || len(a.Items) > 4 {
		return "", refuseTool("按一种用途选择 1–4 张可见的图。")
	}
	a.Identity = strings.TrimSpace(a.Identity)
	if (a.Purpose == "character" && a.Identity == "") || utf8.RuneCountInString(a.Identity) > 120 {
		return "", refuseTool("请用 identity 简述主图与独立来源中身份和服装的可见吻合处，最多 120 字。")
	}
	if err := t.h.checkStudy(ctx, a); err != nil {
		return "", err
	}
	out := recommendation{OutfitStudy: a.OutfitStudy, Identity: a.Identity, ID: toolStepFrom(ctx), Purpose: a.Purpose}
	if out.ID == "" {
		return "", ErrRunState
	}
	for _, it := range a.Items {
		var p struct {
			Crop    []int          `json:"crop"`
			Run     string         `json:"search_run"`
			Block   string         `json:"search_block"`
			Purpose string         `json:"purpose"`
			Proof   string         `json:"preview_content_revision_id"`
			Cells   []researchCell `json:"cells"`
		}
		if err := t.h.studyRecord(ctx, it.Preview, previewWebTool, &p); err != nil {
			return "", err
		}
		if a.Purpose == "character" && len(out.Items) == 0 && (len(p.Cells) != 1 || outfitStudio && len(p.Crop) > 0) {
			return "", refuseTool("请先用 preview_web_images 单独放大主图核实身份与服装，传未裁剪的整图。将该单张的 preview_id 作为首项。")
		}
		if (p.Purpose != "" || referenceStudio && a.Purpose != "character") && p.Purpose != a.Purpose {
			return "", refuseTool("该批用途不同，请按原用途选图。需要另作他用时先按新用途复看。")
		}
		if p.Proof == "" || !slices.Contains(p.Cells, researchCell{Number: it.Number, Available: true}) {
			return "", refuseTool("只选这次预览实际可见的原图编号。")
		}
		note := strings.TrimSpace(it.Use)
		if note == "" || utf8.RuneCountInString(note) > 60 || strings.Contains(note, "://") {
			return "", refuseTool("每张图简述可见的具体用途，最多 60 字，不写网址。")
		}
		out.Items = append(out.Items, selectedImage{p.Run, p.Block, it.Number, note})
	}
	if _, err := t.h.chosenOriginals(ctx, out); err != nil {
		return "", err
	}
	return marshalToolResult(out)
}

func (h *runtimeHandler) chosenOriginals(ctx context.Context, sel recommendation) (importWebImagesArgs, error) {
	a := importWebImagesArgs{GroupTitle: studyLabels[sel.Purpose] + "参考"}
	seen := map[string]bool{}
	for _, it := range sel.Items {
		d, err := h.service.ShootResult(ctx, h.scope, it.Run, it.Block)
		var hits struct {
			Items []imageSearchHit `json:"items"`
		}
		if err != nil || d.ToolKey != searchImagesTool || json.Unmarshal([]byte(d.Result), &hits) != nil || it.Number < 1 || it.Number > len(hits.Items) {
			return a, refuseTool("原图检索记录不可用，请核对。")
		}
		hit := hits.Items[it.Number-1]
		if !validWebPageURL(hit.ImageURL) || seen[hit.ImageURL] {
			return a, refuseTool("图片重复或来源无效，请精简后选择。")
		}
		seen[hit.ImageURL] = true
		if !validWebPageURL(hit.PageURL) {
			hit.PageURL = ""
		}
		a.Images = append(a.Images, importWebImageInput{ImageURL: hit.ImageURL, PageURL: hit.PageURL, Title: it.Use})
	}
	return a, nil
}

func (h *runtimeHandler) selection(ctx context.Context, id string) (recommendation, error) {
	var rec recommendation
	if err := h.studyRecord(ctx, id, selectRefsTool, &rec); err != nil {
		return rec, err
	}
	if rec.ID != id || !validPurpose(rec.Purpose) || len(rec.Items) == 0 || len(rec.Items) > 4 {
		return rec, refuseTool("该选图记录不可用。")
	}
	return rec, nil
}

// Keep the native write tool and receipt path (including leases, quotas,
// image feedback to the model and undo) for both types of import.
type selectedImport struct{ *importWebImagesToolImpl }

func (t *selectedImport) Info(ctx context.Context) (*schema.ToolInfo, error) {
	info, err := t.importWebImagesToolImpl.Info(ctx)
	if err != nil {
		return nil, err
	}
	params := webImportParams()
	params["images"].Required = false
	params["selection_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "按原推荐顺序导入这一组。直接传 select_references 返回的 selection_id，省略其他字段。"}
	info.ParamsOneOf = schema.NewParamsOneOfByParams(params)
	info.Desc = "受托建卡时，先传 select_references 的 selection_id，把已选原图按用途分组放入当前画布，不填 images。核对返回的图片，再用 imported 项的 content_revision_id 做 references。仅用户直接指定网址时可改传 images。不要重复导入已在画布的图片。"
	return info, nil
}
func (t *selectedImport) InvokableRun(ctx context.Context, raw string, opts ...tool.Option) (string, error) {
	obj, err := decodeObjectMap(raw)
	if err != nil || obj["selection_id"] == nil {
		var selected bool
		err := t.handler.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			var e error
			selected, e = tx.Exists(ctx, "creative_agent_steps", "run_id=$2 AND tool_key=$3 AND state='succeeded'", t.handler.held.RunID, selectRefsTool)
			return e
		})
		if err != nil {
			return "", err
		}
		if selected {
			return "", refuseTool("本轮已有选图，直接传该组 selection_id，不复制或改写图片网址。")
		}
		return t.importWebImagesToolImpl.InvokableRun(ctx, raw, opts...)
	}
	var in struct {
		ID    string `json:"selection_id"`
		Title string `json:"group_title,omitempty"`
	}
	if err := strictArguments(raw, &in); err != nil {
		return "", err
	}
	sel, err := t.handler.selection(ctx, in.ID)
	if err != nil {
		return "", err
	}
	if outfitStudio && sel.Purpose == "character" {
		if previous, err := t.handler.existingOutfit(ctx, sel.ID); err != nil || previous != "" {
			return previous, err
		}
	}
	args, err := t.handler.chosenOriginals(ctx, sel)
	if err != nil {
		return "", err
	}
	if title := strings.TrimSpace(in.Title); title != "" {
		if !strings.Contains(title, studyLabels[sel.Purpose]) {
			title = studyLabels[sel.Purpose] + " · " + title
		}
		args.GroupTitle = excerpt(title, 60)
	}
	body, err := json.Marshal(args)
	if err != nil {
		return "", err
	}
	result, err := t.handler.importWebImages(ctx, string(body))
	if err != nil || !outfitStudio || sel.Purpose != "character" {
		return result, err
	}
	var payload map[string]json.RawMessage
	if json.Unmarshal([]byte(result), &payload) != nil || payload == nil {
		return result, nil
	}
	payload["outfit_target"], _ = json.Marshal(sel.Subject)
	return marshalToolResult(payload)
}

// Only the latest recommendation in this run can be inherited implicitly.
// An explicit ID may point to the previous turn in this conversation.
type roleEvidence struct {
	seen     bool
	ordinal  int64
	written  map[string]bool
	selected string
	sources  map[string]string
}

func selectionFromInput(input []byte) string {
	var call struct {
		Arguments struct {
			ID string `json:"selection_id"`
		}
	}
	if json.Unmarshal(input, &call) != nil {
		return ""
	}
	return call.Arguments.ID
}

type evidenceStep struct {
	run, id, key  string
	input, output []byte
	ordinal       int64
}

func (e *roleEvidence) read(step evidenceStep, currentRun string) {
	var proj toolProjection
	var data struct {
		Purpose string `json:"purpose"`
		Proof   string `json:"preview_content_revision_id"`
		Items   []struct {
			ID string `json:"content_revision_id"`
		} `json:"items"`
	}
	if json.Unmarshal(step.output, &proj) != nil || json.Unmarshal([]byte(proj.Result), &data) != nil {
		return
	}
	switch step.key {
	case selectRefsTool:
		if data.Purpose == "character" && step.ordinal > e.ordinal {
			e.selected = step.id
			e.ordinal = step.ordinal
		}
	case previewWebTool:
		e.seen = e.seen || data.Proof != "" && (data.Purpose == "character" || data.Purpose == "")
	case importWebImagesTool:
		selection := selectionFromInput(step.input)
		if selection == "" {
			return
		}
		for _, item := range data.Items {
			if item.ID != "" {
				e.sources[item.ID] = selection
			}
		}
		if step.run == currentRun {
			e.written[selection] = true
		}
	}
}
func (h *runtimeHandler) roleEvidence(ctx context.Context) (roleEvidence, error) {
	e := roleEvidence{sources: map[string]string{}, written: map[string]bool{}}
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		rows, err := tx.Query(ctx, "creative_agent_steps", "run_id,id,tool_key,input,output,ordinal",
			`state='succeeded' AND ((run_id=$2 AND tool_key IN ('preview_web_images','select_references')) OR
   (tool_key='import_web_images' AND input->'Arguments'->>'selection_id' IS NOT NULL AND run_id IN
   (SELECT id FROM creative_agent_runs WHERE account_id=$1 AND conversation_id=$3)))`, h.held.RunID, h.held.ConversationID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var step evidenceStep
			if err = rows.Scan(&step.run, &step.id, &step.key, &step.input, &step.output, &step.ordinal); err != nil {
				return err
			}
			e.read(step, h.held.RunID)
		}
		return rows.Err()
	})
	return e, err
}

func (h *runtimeHandler) checkSelection(ctx context.Context, v *characterProposal) error {
	v.NoMatch = strings.TrimSpace(v.NoMatch)
	if utf8.RuneCountInString(v.NoMatch) > 120 || v.NoMatch != "" && (len(v.References) > 0 || v.Selection != "") {
		return refuseTool("无可用图时简述原因，已有参考则省略 no_match。")
	}
	e, err := h.roleEvidence(ctx)
	if err != nil {
		return err
	}
	linked := false
	for _, id := range v.References {
		if source := e.sources[id]; source != "" {
			if v.Selection != "" && v.Selection != source {
				return refuseTool("不要混入其他组的图。请按同一版造型重新核对。")
			}
			v.Selection = source
			linked = true
		}
	}
	if len(v.References) == 0 && v.Selection == "" && v.Asset == "" && v.Turnaround == "" && v.NoMatch == "" {
		v.Selection = e.selected
	}
	if v.Selection != "" {
		if len(v.References) > 0 && !linked {
			return refuseTool("所选组与画布原图不一致。先导入该组，已有手选画布素材时省略 selection_id。")
		}
		sel, err := h.selection(ctx, v.Selection)
		if err != nil {
			return err
		}
		if sel.Purpose != "character" {
			return refuseTool("三视图只用 character 造型组，不混入动作、构图、场地或光影参考。")
		}
	}
	if len(v.References) > 0 {
		if len(v.Uses) != len(v.References) {
			return refuseTool("按 references 原顺序逐张写 uses，说明能确认的造型细节。")
		}
		if outfitStudio {
			return h.applyInspection(ctx, v)
		}
		return nil
	}
	if v.Asset != "" || v.Turnaround != "" || v.Question != "" || v.NoMatch != "" {
		return nil
	}
	if e.written[v.Selection] {
		return refuseTool("已经导入原图，请核对画布并把可用的 content_revision_id 及用途填入 references 和 uses。")
	}
	if e.seen && v.Selection == "" {
		return refuseTool("请用 select_references 挑出默认造型图。制作三视图先导入再核对。确实没有合格图才说明 no_match。")
	}
	return nil
}
