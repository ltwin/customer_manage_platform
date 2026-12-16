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
	readImageDocTool   = "read_image_doc"
	editImageDocTool   = "edit_image_doc"
	paintImageTool     = "paint_image"
	transformImageTool = "transform_image_layer"
	inspectImageTool   = "inspect_image"
	exportImageTool    = "export_image"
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
	case readImageDocTool, editImageDocTool, paintImageTool, transformImageTool, inspectImageTool, exportImageTool:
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
		desc = "读取分层图像。只可编辑返回的 detail_ids 内图层，只有目录时用 layer_ids 分批取详情。预览可能落后，写入后重新读取。"
		p["layer_ids"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}}
		p["include_preview"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "视觉模型可请求预览，默认仅结构"}
	case editImageDocTool:
		desc = "在已读取图像中按顺序原子编辑 1 至 64 项。每项含 op。支持 rename(title)、update_layers(layers，每项含 id 和修改属性)、add_layers(layers，每项含 kind、name，可给 key 并用 $key 引用)、translate(ids,dx,dy)、duplicate_layers(id)、reparent_layers(ids,destination)、group(ids,name)、ungroup(id)、remove_layers(ids)、mask(id,mask)、resize_canvas(canvas,shift_x,shift_y)。opacity 和 fill_opacity 取 0 到 1。调整层示例 add_layers 的 layers 填 [{\"kind\":\"adjustment\",\"name\":\"提亮\",\"adjustment\":{\"type\":\"brightness_contrast\",\"version\":1,\"settings\":{\"brightness\":12,\"contrast\":0}}}]。仅限选区时单独新增一个顶层调整层，系统自动附加选区蒙版。删除操作分开提交，等待创作者确认。冲突后重新读取。"
		desc += " 保持画布页面打开即可在 add_layers 新建的像素层设置 fill_neutral:true 填充混合模式中性色，或在同批操作中对 $key 画画。还可执行 select(shape:rect/ellipse/lasso/all/none/invert/undo/redo/shared,rect/points/mode/feather/input_id), set_context(ids,face,tool,brush,foreground,background,viewport), sample(id?,face?,x,y,size), fill/bucket/gradient/invert/brush/erase/burn/dodge(id,face?,color?,seed?,line?,samples?,settings?), mask(id,from_selection:true,invert?), load_mask/apply_mask/copy_selection(id), merge(ids?省略合并可见), crop(rect,discard_pixels?), place(content_revision_id来自本画布节点,title?), transform(id,dx,dy,rotation_deg,scale_x,scale_y)。"
		desc += " 代码绘画可单独执行 repaint(id,face,params,mode)，mode 取 single 单面、group 完整组或 copy 另建组。先读取全组详情，需无临时选区，不能突破限定。"
		p["operations"] = &schema.ParameterInfo{Type: schema.Array, Required: true, ElemInfo: &schema.ParameterInfo{Type: schema.Object}}
	case paintImageTool:
		desc = "使用最多 64KiB 的 JS 模块，export default ({width,height,params,random})=>ops。params_schema 为数值参数名到 {min,max,step} 的映射，params 同键，seed 为 uint32。ops 可为 [{op:fill,color:16777215,opacity:1}]（op 字符串），或 {layers:[{key,name,blend,opacity,ops,mask?:{default:255,ops}}]} 最多16个新图层。支持 fill、linear/radial(from,to,colors)、stroke(brush 取 hard/soft，radius,color,points 为 [x,y,pressure] 数组)，每项须带 opacity，蒙版只用灰色。禁止访问网络、时间和其他随机源。指定 layer_id 仅接受单面数组。"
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
	if imageBackgroundKey(t.name) {
		desc = t.h.offerBackground(desc, p)
	}
	return &schema.ToolInfo{Name: t.name, Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(p)}, nil
}

func (t *imageDocumentTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	step := toolStepFrom(ctx)
	if step == "" || !t.h.allowed(t.name) {
		return "", ErrRunState
	}
	var fields map[string]json.RawMessage
	if creativeops.Decode([]byte(raw), &fields) != nil {
		return "", errToolArguments
	}
	if _, present := fields["run_in_background"]; present && !imageBackgroundKey(t.name) {
		return "", errToolArguments
	}
	for k, v := range fields {
		if strings.ToLower(k) != k || string(v) == "null" {
			return "", errToolArguments
		}
	}
	s := creativeimagedoc.RunStep{DocumentID: stringArgument(raw, "document_id"), RunID: t.h.held.RunID, StepID: step}
	if s.DocumentID == "" || !exactDocumentID(fields["document_id"], s.DocumentID) {
		return "", errToolArguments
	}
	result, err := t.invoke(ctx, s, raw)
	if err != nil {
		return "", imageRefusal(err)
	}
	return result, nil
}

func exactDocumentID(raw json.RawMessage, want string) bool {
	var id string
	return json.Unmarshal(raw, &id) == nil && id == want
}
func imageRefusal(err error) error {
	var public creativeops.Public
	switch {
	case errors.As(err, &public):
		return err
	case errors.Is(err, creativedocument.ErrNotFound), errors.Is(err, creativedocument.ErrTrashed), errors.Is(err, store.ErrCreativeAccessDenied), errors.Is(err, creativecanvas.ErrTargetChanged):
		return errReadRefused
	case errors.Is(err, creativeimagedoc.ErrResolutionStale), errors.Is(err, creativeops.ErrConflict):
		return refuseTool("读取记录或授权已失效，请重新读取图像文档并核对创作者的改动")
	case errors.Is(err, creativeimagedoc.ErrAgentPageRequired):
		return refuseTool("当前编辑器尚未提供该页面操作，未写入任何改动")
	case errors.Is(err, creativeops.ErrValidation):
		return refuseTool("请核对图层、锁定状态和操作参数，整批均未写入")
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
	var in struct {
		Doc     string   `json:"document_id"`
		Preview bool     `json:"include_preview"`
		IDs     []string `json:"layer_ids"`
	}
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
		preview := in.Preview && h.held.Model.Capability.ImageInput && h.service.images != nil && consentHas(consent, "image_preview")
		out, err = creativeimagedoc.AgentReadInTx(ctx, tx, s, in.IDs, preview, h.service.limits.ToolResultBytes-1024)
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
