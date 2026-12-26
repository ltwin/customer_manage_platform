package creativeagent

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func positionLabel(raw string, h *llmgateway.ImageInput) string {
	type rect struct{ X, Y, Width, Height int }
	var v struct {
		Preview  string `json:"preview_revision"`
		Behind   bool   `json:"preview_behind"`
		Revision string `json:"rendered_revision"`
		Canvas   rect
		Rect     rect
	}
	if json.Unmarshal([]byte(raw), &v) != nil {
		return ""
	}
	if v.Behind {
		return fmt.Sprintf("旧预览（第%s版）不可用于定位，先回看当前修订。", v.Preview)
	}
	r, rev := v.Rect, v.Revision
	if rev == "" {
		r, rev = v.Canvas, v.Preview
	}
	if r.Width <= 0 || r.Height <= 0 {
		return ""
	}
	label := fmt.Sprintf("第%s版。画幅像素范围 x=%d y=%d width=%d height=%d。", rev, r.X, r.Y, r.Width, r.Height)
	if h.PixelWidth > 0 && h.PixelHeight > 0 {
		label += fmt.Sprintf("实发图片 %d×%d。", h.PixelWidth, h.PixelHeight)
	}
	return label + "以图内比例 u,v 定位，画幅坐标为 (x+u×width,y+v×height)。勿直接套用缩略图像素。"
}

func describePosition(name, desc string, p imageFields) string {
	point := func() *schema.ParameterInfo {
		return imageObject(imageFields{"x": {Type: schema.Number}, "y": {Type: schema.Number}}, "x", "y")
	}
	switch name {
	case readImageDocTool:
		return desc + " canvas_bounds 是存储范围，精确定位先看最新图片，再用 inspect_image 测量。可复用 clean 图层的 image_repaint.layout。"
	case editImageDocTool:
		p["operations"].ElemInfo.SubParams["input_id"].Desc = "若创作者已分享选区，用 select、shape=shared、input_id=$shared 单独读取选区边界与加权质心"
	case inspectImageTool:
		p["grid"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "在回看副本显示区域百分比刻度，不写入图层"}
		p["measure"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "按区域原始像素测非零范围与加权质心，layer 看渲染透明度，mask 看灰度"}
		p["align_to"] = point()
		p["align_to"].Desc = "目标画幅像素点，自动启用测量。返回到目标的建议平移量，绝不自动写入"
		return desc + " 精细对齐先重读再按 layer 回看，裁切范围会影响质心。核对后可用 edit_image_doc 的 translate 微调，再回看确认。"
	case paintImageTool:
		paintPositionFields(p)
		return desc + " 对齐主体时先回看测量。跨层共用命名锚点，跨轮重读后用 reuse_layout_from。normalized 下 width,height 仍是画幅像素尺寸，返回点请勿再乘宽高。绘后重读并局部核对。"
	}
	return desc
}

func (h *runtimeHandler) viewLabel(message *schema.Message, toolName string, img *llmgateway.ImageInput) string {
	label := "（read_asset 读取结果）"
	if title := extensionProofTools[toolName]; title != "" {
		label = "（" + title + "）"
	}
	if message.Role != schema.Tool {
		label = "（本次对照参考图）"
	}
	switch toolName {
	case renderViewTool:
		label = "（render_view 截图）"
	case readImageDocTool:
		if strings.Contains(message.Content, `"materials":`) {
			label = "（工程素材预览，仅供本次对照，画面本身未修改。）"
		} else {
			label = "（文档概览可能经过压缩，请按 preview_revision 判断版本。需要核对局部细节时使用可用的 inspect_image。）"
		}
	case inspectImageTool:
		label = "（inspect_image 指定范围回看）"
		var trial struct {
			ID       string `json:"trial_id"`
			Backdrop string `json:"backdrop"`
		}
		if json.Unmarshal([]byte(message.Content), &trial) == nil && trial.ID != "" {
			label = fmt.Sprintf("（未采用试画 %s · %s，以下版本为试画底稿）", trial.ID, trial.Backdrop)
		}
	}
	if imageReadResult(toolName) {
		if !h.prePositionSchemas && !strings.Contains(message.Content, `"materials":`) {
			label += positionLabel(message.Content, img)
		}
	}
	return label
}

func paintPositionFields(p imageFields) {
	p["coordinate_space"] = imageChoices("pixel normalized")
	p["coordinate_space"].Desc = "默认 pixel 画幅像素。normalized 将点和渐变端点的 x,y 作为参考区域内 0..1 比例。半径仍为像素"
	p["reference_rect"] = imageRectSchema(false)
	p["reference_rect"].Desc = "仅 normalized，画幅内整数像素矩形，默认全幅，可直接使用回看返回的 rect。只映射坐标，不裁切"
	a := imageObject(imageFields{"x": {Type: schema.Number}, "y": {Type: schema.Number}}, "x", "y")
	a.SubParams["name"] = &schema.ParameterInfo{Type: schema.String, Required: true}
	p["anchors"] = imageList(a)
	p["anchors"].Desc = "最多32个唯一英文标识符命名的点，单位同 coordinate_space。代码形参 anchors.leftEye.x 和 .y 可用，所有层及蒙版共用"
	p["reuse_layout_from"] = &schema.ParameterInfo{Type: schema.String, Desc: "沿用已读干净绘画层 ID 的坐标模式、区域与全部锚点，与上述三项互斥"}
}
