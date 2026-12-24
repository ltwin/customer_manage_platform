package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	readImageDocTool      = "read_image_doc"
	editImageDocTool      = "edit_image_doc"
	paintImageTool        = "paint_image"
	transformImageTool    = "transform_image_layer"
	getImageSelectionTool = "get_image_selection"
	inspectImageTool      = "inspect_image"
	exportImageTool       = "export_image"
)

type imageDocumentTool struct {
	h    *runtimeHandler
	name string
}

func imageDefinitions() []agentToolDefinition {
	entries := []ToolEntry{
		{Key: readImageDocTool, Version: 1, DisplayName: "读取图像文档", EffectClass: "read_only"},
		{Key: editImageDocTool, Version: 1, DisplayName: "编辑图像文档", EffectClass: "write", MaxImpact: 64},
		{Key: paintImageTool, Version: 1, DisplayName: "分层绘画", EffectClass: "write", MaxImpact: 1},
		{Key: transformImageTool, Version: 1, DisplayName: "自由变换", EffectClass: "write", MaxImpact: 1},
		{Key: getImageSelectionTool, Version: 1, DisplayName: "获取精确选区", EffectClass: "read_only"},
		{Key: inspectImageTool, Version: 1, DisplayName: "回看图像", EffectClass: "read_only"},
		{Key: exportImageTool, Version: 1, DisplayName: "导出图像", EffectClass: "write", MaxImpact: 1},
	}
	var defs []agentToolDefinition
	for _, entry := range entries {
		defs = append(defs, agentToolDefinition{entry: entry, bind: func(h *runtimeHandler) tool.InvokableTool {
			return &imageDocumentTool{h, entry.Key}
		}, deployed: func(s *Service) bool { return s.imageToolEnabled(entry.Key) },
			allowed: func(h *runtimeHandler) bool {
				return entry.Key != inspectImageTool || h.held.Model.Capability.ImageInput && h.service.images != nil
			},
			resources: func(args string, _ map[string][]string, _ bool) []resource {
				doc := stringArgument(args, "document_id")
				if doc == "" {
					return wholeRun()
				}
				// Reads also advance the document's cursor and freeze layer grants.
				return []resource{{"image:" + doc, true}, {keyCanvas, entry.Key == exportImageTool}}
			}})
	}
	return defs
}

func imageBackgroundKey(k string) bool {
	return k == paintImageTool || k == transformImageTool || k == exportImageTool
}

func imageDocumentKey(k string) bool {
	switch k {
	case readImageDocTool, getImageSelectionTool, editImageDocTool, paintImageTool, transformImageTool, inspectImageTool, exportImageTool:
		return true
	}
	return false
}

func (t *imageDocumentTool) Info(context.Context) (*schema.ToolInfo, error) {
	p := map[string]*schema.ParameterInfo{
		"document_id": {Type: schema.String, Required: true, Desc: "当前画布中分层图像的文档 ID"},
	}
	if t.name != readImageDocTool {
		p["based_on_revision"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: "最近一次 read_image_doc 返回的 revision，不能猜测或使用写入回执"}
	}
	desc := ""
	switch t.name {
	case readImageDocTool:
		desc = "读取分层图像。只可编辑返回的 detail_ids 内图层，只有目录时用 layer_ids 分批取详情。写入后重新读取结构。preview_behind 为真时不要反复轮询旧图，需要核实实际画面时可用 inspect_image（若提供），否则说明预览版本。"
		desc += " 先核对 events、recent_decisions 的作者和目标。has_more 时继续读取，history_gap 时停止写入。不要自动重做创作者已撤回或拒绝的处理，不从一次决定推断长期偏好。"
		p["after_event"] = &schema.ParameterInfo{Type: schema.String, Desc: "接续 next_event，默认从确认已读处开始，不能跳页"}
		p["changes_run_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "读取同一对话的运行产物与决定"}
		p["cursor"] = &schema.ParameterInfo{Type: schema.String, Desc: "同一产物清单的 next_cursor"}
		p["resolution_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "仅解释创作者指定的冲突、目标、版本和可用策略"}
		p["layer_ids"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}}
		p["include_preview"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "视觉模型可请求预览，默认仅结构"}
	case editImageDocTool:
		desc = "在已读取图像中按顺序原子编辑 1 至 64 项。每项含 op。支持 rename(title)、update_layers(layers，每项含 id 和修改属性)、add_layers(layers，每项含 kind、name，可给 key 并用 $key 引用)、translate(ids,dx,dy)、duplicate_layers(id)、reparent_layers(ids,destination)、group(ids,name)、ungroup(id)、remove_layers(ids)、mask(id,mask)、resize_canvas(canvas,shift_x,shift_y)。opacity 和 fill_opacity 取 0 到 1。调整层示例 add_layers 的 layers 填 [{\"kind\":\"adjustment\",\"name\":\"提亮\",\"adjustment\":{\"type\":\"brightness_contrast\",\"version\":1,\"settings\":{\"brightness\":12,\"contrast\":0}}}]。仅限选区时单独新增一个顶层调整层，系统自动附加选区蒙版。删除操作分开提交，等待创作者确认。冲突后重新读取。"
		desc += " 保持画布页面打开即可在 add_layers 新建的像素层设置 fill_neutral:true 填充混合模式中性色，或在同批操作中对 $key 画画。还可执行 select(shape:rect/ellipse/lasso/all/none/invert/undo/redo/shared,rect/points/mode/feather/input_id), set_context(ids,face,tool,brush,foreground,background,viewport), sample(id?,face?,x,y,size), fill/bucket/gradient/invert/brush/erase/burn/dodge(id,face?,color?,seed?,line?,samples?,settings?), mask(id,from_selection:true,invert?), load_mask/apply_mask/copy_selection(id), merge(ids?省略合并可见), crop(rect,discard_pixels?), place(content_revision_id来自本画布节点,title?), transform(id,dx,dy,rotation_deg,scale_x,scale_y)。"
		desc += " 代码绘画可单独执行 repaint(id,face,params,mode)，mode 取 single 单面、group 完整组或 copy 另建组。先读取全组详情，需无临时选区，不能突破限定。"
		desc += " 仅在创作者明确要求时，可单独执行 revert_run 或 reapply_run，需 run_id、plan_id、read_token、scope（entries 或 run）、keys，整轮先读完清单，使用末页凭据并等待确认。代办只允许单独 resolve_conflict(resolution_id,strategy:apply_proposal)，先读取并解释冲突，提示在红膜中排除保护区，等待创作者核对并授权。口头描述不授予像素权限。代办会暂停等待，成功回执 authorization 表示创作者已确认且服务端已校验指定范围。不得据此推测保护区的具体内容。"
		p["operations"] = &schema.ParameterInfo{Type: schema.Array, Required: true, ElemInfo: &schema.ParameterInfo{Type: schema.Object}}
	case paintImageTool:
		if t.h == nil || (t.h.brush == creativeimagedoc.ContourBrush && t.h.contourSchema == contourCurrent) {
			return t.programInfo(p), nil
		}
		// Kept byte-for-byte for existing checkpoints only.
		desc = "使用最多 64KiB 的 JS 模块，export default ({width,height,params,random})=>ops。params_schema 为数值参数名到 {min,max,step} 的映射，params 同键，seed 为 uint32。ops 可为 [{op:fill,color:16777215,opacity:1}]（op 字符串），或 {layers:[{key,name,blend,opacity,ops,mask?:{default:255,ops}}]} 最多16个新图层。支持 fill、linear/radial(from,to,colors)、stroke(brush 取 hard/soft，radius,color,points 为 [x,y,pressure] 数组)，每项须带 opacity，蒙版只用灰色。禁止访问网络、时间和其他随机源。指定 layer_id 仅接受单面数组。"
		desc += " 图层 key 用唯一英文标识，blend 例如 screen。渐变只含 op、from、to、colors、opacity，起终点为画幅内不同的 [x,y]，colors 恰好两个 24 位 RGB 整数，蒙版用 0x000000 至 0xffffff 的等通道灰色，default 仅 0 或 255。所有层与蒙版的填充和渐变合计最多 8 个。透明度取 0 到 1。"
		p["code"] = &schema.ParameterInfo{Type: schema.String, Required: true}
		p["params"] = &schema.ParameterInfo{Type: schema.Object, Required: true}
		p["params_schema"] = &schema.ParameterInfo{Type: schema.Object, Required: true}
		p["seed"] = &schema.ParameterInfo{Type: schema.Integer, Required: true}
		p["layer_id"] = &schema.ParameterInfo{Type: schema.String}
	case transformImageTool:
		desc = "变换已读取图层，默认以图层中心旋转，角度顺时针为正。"
		p["layer_id"] = &schema.ParameterInfo{Type: schema.String, Required: true}
		for _, key := range []string{"dx", "dy", "rotation_deg", "scale_x", "scale_y"} {
			p[key] = &schema.ParameterInfo{Type: schema.Number}
		}
		p["pivot"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Number}}
	case getImageSelectionTool:
		desc = "按需获取创作者发送消息时的精确选区，保留软边，不改原图。先 read_image_doc 读取目标层，每轮成功获取一次。编辑器会载入原始覆盖度，可用 edit_image_doc 单独 select(shape=shared,input_id=$shared) 重置并测量。需要查看轮廓时再用可用的 inspect_image(view=selection)。"
		p["layer_id"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: "来自 detail_ids 的目标图层"}
		p["face"] = imageChoices("image mask")
		p["face"].Desc = "默认 image，操作已有图层蒙版时用 mask"
		p["usage"] = imageChoices("reference limited")
		p["usage"].Desc = "默认 reference，可用于观察、反选或取样。只改选区、局部调色时用 limited，本轮不可扩大范围，单独新增顶层调整层可自动附加选区蒙版"
	case inspectImageTool:
		desc = "按画幅内的矩形回看合成、图层或蒙版。"
		p["view"] = &schema.ParameterInfo{Type: schema.String, Enum: []string{"composite", "layer", "mask"}}
		p["layer_id"] = &schema.ParameterInfo{Type: schema.String}
		p["rect"] = &schema.ParameterInfo{Type: schema.Object}
		p["zoom"] = &schema.ParameterInfo{Type: schema.Number}
	case exportImageTool:
		desc = "导出为新节点或经授权写回来源。"
		p["mode"] = &schema.ParameterInfo{Type: schema.String, Required: true, Enum: []string{"new_node", "writeback_source"}}
		p["format"] = &schema.ParameterInfo{Type: schema.String, Required: true, Enum: []string{"png", "jpeg", "webp"}, Desc: "JPEG 需同时指定 matte_color 六位十六进制铺底色并由创作者确认"}
		p["source_node_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "写回时指定已读取的原始节点，需创作者确认"}
		p["quality"] = &schema.ParameterInfo{Type: schema.Integer, Desc: "JPEG/WebP 质量，1 至 100"}
		p["title"] = &schema.ParameterInfo{Type: schema.String}
		p["matte_color"] = &schema.ParameterInfo{Type: schema.String}
	}
	desc = t.schemaForCheckpoint(desc, p)
	return &schema.ToolInfo{Name: t.name, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(p)}, nil
}

func (t *imageDocumentTool) describeEditParameters(fields imageFields) {
	adjustment := fields["layers"].ElemInfo.SubParams["adjustment"]
	describeAdjustmentPatch(adjustment)
	if t.h == nil || (!t.h.preResetSchemas && !t.h.prePositionSchemas && !t.h.priorBrushSchemas) {
		adjustment.SubParams["settings_json"].Desc += "。update_layers 可在 JSON 对象中将 hue_saturation 的 colorize 或 channel_mixer 的 gray 显式设为 null 来清除，省略则保留"
		fields["size"].Desc += "。sample 省略 id 或指定组、调整层时取可见合成色，指定像素层取该层原色，face=mask 只取指定蒙版。"
	}
}

// Use the exact tool shape the checkpoint was created with.
func (t *imageDocumentTool) schemaForCheckpoint(desc string, p imageFields) string {
	if t.h == nil || !t.h.legacyImageSchemas {
		desc = imageToolSchema(t.name, desc, p)
		if t.h == nil || (!t.h.priorBrushSchemas && !t.h.fullAdjustmentSchemas) {
			desc = describeBrushLimits(t.name, desc, p)
			if t.h == nil || !t.h.prePositionSchemas {
				desc = describePosition(t.name, desc, p)
			}
		}
		if t.name == editImageDocTool && (t.h == nil || !t.h.fullAdjustmentSchemas) {
			t.describeEditParameters(p["operations"].ElemInfo.SubParams)
		}
		if t.name == editImageDocTool && t.h != nil && t.h.service != nil && t.h.service.imagePages == nil {
			desc = structureOnlySchema(p)
		}
	}
	if t.name == inspectImageTool && (t.h == nil || t.h.selectionTools()) {
		p["view"].Enum = append(p["view"].Enum, "selection")
		p["view"].Desc += "，selection 在合成图上用红色覆盖已获取选区之外的区域，省略 layer_id、measure 和 align_to"
	}
	if t.h != nil && t.h.materialTools && t.h.selectionTools() {
		if !t.h.previousMaterialSchema {
			desc = currentMaterialInstructions(t.name, desc)
		}
		desc = describeImageMaterials(t.name, desc, p)
	}
	desc = t.strokeGuidance(desc)
	if h := t.h; h != nil && h.brush != creativeimagedoc.LegacyBrush {
		desc = describeFineBrush(t.name, desc, p, h.originalFineHints)
	}
	if h := t.h; h != nil && h.brush >= creativeimagedoc.StudioBrush {
		describeStudioBrush(t.name, p, h.priorStudioHints)
		if t.name == paintImageTool && !h.priorStudioHints && !h.priorPaintLimits {
			describePaintCapacity(p["code"], h.brush == creativeimagedoc.ContourBrush && h.contourSchema == contourScheduled)
		}
	}
	if t.name == editImageDocTool && t.h != nil && t.h.brush == creativeimagedoc.ContourBrush && t.h.contourSchema == contourCurrent {
		p["operations"].Desc += " 批量 sample 按取色顺序返回 sample_colors，sample 为最后一个色值。"
	}
	if t.name == paintImageTool && t.h != nil && t.h.brush == creativeimagedoc.ContourBrush {
		describeContourBrush(p["code"])
	}
	if imageBackgroundKey(t.name) {
		desc = t.h.offerBackground(desc, p)
	}
	return desc
}

func (t *imageDocumentTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	step := toolStepFrom(ctx)
	if step == "" || !t.h.allowed(t.name) {
		return "", ErrRunState
	}
	var fields map[string]json.RawMessage
	if creativeops.Decode([]byte(raw), &fields) != nil {
		return "", refuseTool("请使用 JSON 对象传参，省略不用的字段")
	}
	if _, present := fields["run_in_background"]; present && !imageBackgroundKey(t.name) {
		return "", creativeops.Explain(errToolArguments, "此工具仅支持前台执行，请省略 run_in_background")
	}
	for k, v := range fields {
		if strings.ToLower(k) != k || string(v) == "null" {
			return "", refuseTool("请使用小写参数名，省略不用的字段，不要传 null")
		}
	}
	s := creativeimagedoc.RunStep{DocumentID: stringArgument(raw, "document_id"), RunID: t.h.held.RunID, StepID: step}
	if s.DocumentID == "" || !exactDocumentID(fields["document_id"], s.DocumentID) {
		return "", refuseTool("请填写当前画布上图像文档的 document_id 字符串")
	}
	if t.name != readImageDocTool {
		var rev creativeops.Revision
		if json.Unmarshal(fields["based_on_revision"], &rev) != nil || rev < 1 {
			if t.name == editImageDocTool {
				return "", creativeops.Explain(&toolInputError{"based_on_revision"}, "请将本轮 read_image_doc 返回的 revision 按原样作为字符串传入，不能传数字。仅在尚未读到该文档时先读取。整批未写入。")
			}
			return "", refuseTool("请先调用 read_image_doc，再将返回的 revision 字符串原样传入 based_on_revision")
		}
	}
	if t.name == paintImageTool && t.h.brush != creativeimagedoc.LegacyBrush && fields["parameters"] == nil {
		return "", creativeops.Explain(&toolInputError{"parameters"}, "请提供 parameters 数组，无参数时传 []。")
	}
	if v, ok := fields["trial"]; ok {
		if t.h.brush < creativeimagedoc.StudioBrush || (t.name != editImageDocTool && t.name != paintImageTool) || (string(v) != "true" && string(v) != "false") {
			return "", refuseTool("试画只接受已支持的绘画工具和布尔值 trial")
		}
	}
	result, err := t.invoke(ctx, s, raw)
	if err != nil {
		return "", imageRefusal(t.name, err)
	}
	return result, nil
}

func exactDocumentID(raw json.RawMessage, want string) bool {
	var id string
	return json.Unmarshal(raw, &id) == nil && id == want
}
func imageRefusalPayload(payload any) error {
	result, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return &structuredRefusal{result: string(result)}
}

func imageRefusal(name string, err error) error {
	var conflict *creativeimagedoc.ImageConflict
	var rect *creativeimagedoc.InspectRectError
	var field *creativeops.FieldError
	var public creativeops.Public
	var item *creativeimagedoc.MaterialError
	switch {
	case errors.As(err, &item):
		return imageRefusalPayload(map[string]any{"success": false, "code": "image_material_invalid", "details": map[string]int{"entry_index": item.Index}, "message": item.Error() + "，本次没有写入任何素材。保留选择，核对该项后再提交。"})
	case errors.As(err, &field) && field.Reason == "invalid_layer_input":
		return creativeops.Explain(&toolInputError{field.Field()}, "%s 无效。%s。整批未写入。", field.Field(), field.Message)
	case errors.As(err, &field) && (field.Reason == "invalid_adjustment" || field.Reason == "invalid_brush_size"):
		return imageRefusalPayload(map[string]any{"success": false, "code": field.Reason, "field": field.Field(), "message": field.Message + "。整批未写入"})
	case errors.As(err, &conflict):
		return imageRefusalPayload(conflict.AgentEditResult)
	case errors.As(err, &rect):
		return imageRefusalPayload(map[string]any{
			"success": false, "code": "invalid_rect", "message": rect.Reason,
			"canvas":                      map[string]int{"width": rect.Width, "height": rect.Height},
			"supported_coordinate_spaces": []string{"pixel", "normalized"},
		})
	case errors.As(err, &public):
		return err
	case errors.Is(err, creativedocument.ErrNotFound), errors.Is(err, creativedocument.ErrTrashed), errors.Is(err, store.ErrCreativeAccessDenied), errors.Is(err, creativecanvas.ErrTargetChanged):
		return errReadRefused
	case errors.Is(err, creativeimagedoc.ErrResolutionStale), errors.Is(err, creativeops.ErrConflict):
		return refuseTool("读取记录或授权已失效，请重新读取图像文档并核对创作者的改动")
	case errors.Is(err, creativeimagedoc.ErrAgentPageRequired):
		return refuseTool("当前编辑器尚未提供该页面操作，未写入任何改动")
	case errors.Is(err, creativeops.ErrValidation):
		return refuseTool("%s", imageArgumentHint(name))
	}
	return err
}

func (t *imageDocumentTool) invoke(ctx context.Context, s creativeimagedoc.RunStep, raw string) (string, error) {
	if t.name == readImageDocTool {
		return t.h.readImageDocument(ctx, s, raw)
	}
	if t.name == editImageDocTool {
		result, err := t.h.editImageDocument(ctx, s, raw)
		if errors.Is(err, creativeimagedoc.ErrAgentPageRequired) && t.h.service.imagePages != nil {
			return t.h.service.imagePages(ctx, t.h, t.name, s, raw)
		}
		return result, err
	}
	return t.h.service.imagePages(ctx, t.h, t.name, s, raw)
}

func (h *runtimeHandler) readImageDocument(ctx context.Context, s creativeimagedoc.RunStep, raw string) (string, error) {
	var in creativeimagedoc.AgentReadRequest
	if err := creativeops.Decode([]byte(raw), &in); err != nil {
		return "", err
	}
	var out creativeimagedoc.AgentRead
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		consent, err := h.service.admitRunConsentInTx(ctx, tx, h.held)
		if err != nil {
			return err
		}
		if !consentHas(consent, "canvas_metadata") {
			return ErrEgressRequired
		}
		if err := tx.RequireCreativeMediaRead(ctx); err != nil {
			return err
		}
		in.Library = libraryOpen(consent, h.isLibraryEnabled())
		if in.Materials != nil && !h.materialTools {
			return errReadRefused
		}
		preview := in.Preview && h.held.Model.Capability.ImageInput && h.service.images != nil && consentHas(consent, "image_preview")
		out, err = creativeimagedoc.ReadForAgentInTx(ctx, tx, s, in, preview, h.service.limits.ToolResultBytes-1024)
		return err
	})
	if err != nil {
		return "", err
	}
	data, err := json.Marshal(out)
	return string(data), err
}

func (h *runtimeHandler) editImageDocument(ctx context.Context, s creativeimagedoc.RunStep, raw string) (string, error) {
	var in creativeimagedoc.AgentEdit
	if err := creativeops.Decode([]byte(raw), &in); err != nil {
		return "", err
	}
	if in.Trial {
		return "", creativeimagedoc.ErrAgentPageRequired
	}
	in.TrialDecisions = h.brush >= creativeimagedoc.StudioBrush
	var created time.Time
	if err := h.scope.QueryRow(ctx, "creative_agent_steps", "created_at", "run_id=$2 AND id=$3 AND tool_key='edit_image_doc'", s.RunID, s.StepID).Scan(&created); err != nil {
		return "", err
	}
	// Use the persisted call timestamp and a canonical payload. A delivery retry
	// must match both the step and its arguments, even after losing the reply.
	op := creativeops.Operation{Key: "agent.edit_image_doc", Capability: "agent_start", Validate: func(json.RawMessage) error { return nil },
		Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
			consent, err := h.service.admitRunConsentInTx(ctx, tx, h.held)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if !consentHas(consent, "canvas_metadata") {
				return creativeops.Outcome{}, ErrEgressRequired
			}
			if err := h.service.admitImageDispatchInTx(ctx, tx, h.held, consent); err != nil {
				return creativeops.Outcome{}, err
			}
			in.Library = libraryOpen(consent, h.isLibraryEnabled())
			out, err := creativeimagedoc.AgentEditInTx(ctx, tx, s, in)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			data, err := json.Marshal(out)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if len(data) > h.service.limits.ToolResultBytes {
				return creativeops.Outcome{}, creativeops.Explain(creativeops.ErrValidation, "本次影响图层太多，请拆分后重试")
			}
			if out.Plan != nil {
				if err = h.service.parkImagePlan(ctx, tx, s, out.Plan); err != nil {
					return creativeops.Outcome{}, err
				}
			}
			return creativeops.Outcome{HTTPStatus: 200, Response: data, ResultKind: "image_tool"}, nil
		}}
	receipt, err := (creativeops.Executor{}).Run(ctx, h.scope, op, creativeops.Command{OperationID: toolOperation(s.RunID + "/" + s.StepID), CreatedAt: created, Payload: json.RawMessage(raw)})
	if err != nil {
		return "", err
	}
	var reply creativeimagedoc.AgentEditResult
	if err = json.Unmarshal(receipt.Outcome.Response, &reply); err != nil {
		return "", err
	}
	if reply.Plan != nil {
		return "", errParked{jobID: reply.Plan.ID}
	}
	if reply.Status == "conflict" {
		return "", &structuredRefusal{result: string(receipt.Outcome.Response)}
	}
	return string(receipt.Outcome.Response), nil
}

func (t *imageDocumentTool) strokeGuidance(desc string) string {
	if t.h == nil || (t.h.selectionTools() && !t.h.previousMaterialSchema && !t.h.preDiscovery && !t.h.preViews && !t.h.preContinuity) {
		switch t.name {
		case editImageDocTool:
			desc = strings.Replace(desc, "fill/bucket/gradient/invert/brush/erase/burn/dodge(id,face?,color?,seed?,line?,samples?,settings?)", "fill/bucket/gradient/invert(id,face?,color?,seed?,line?,settings?), brush(id,face?,color?,points 或 samples 必选一个,settings?), erase/burn/dodge(id,face?,points 或 samples 必选一个,settings?)", 1)
			if t.h == nil || t.h.service == nil || t.h.service.imagePages != nil {
				desc += " 橡皮要给笔迹，选区只限制范围。例 erase 用 points:[{x:12,y:8},{x:18,y:9}],settings:{size:8,opacity:50}。笔尖放 settings，笔画不透明度为整数百分比，1 表示 1%。隐藏选区可用蒙版，先核对已有蒙版。"
			}
		case getImageSelectionTool:
			desc += " 只取创作者随消息附带的快照。自己用 select 创建的套索已可直接使用。"
		}
	}
	return desc
}
