package creativeagent

import (
	"strings"

	"github.com/cloudwego/eino/schema"
)

type imageFields map[string]*schema.ParameterInfo

func imageObject(fields imageFields, required ...string) *schema.ParameterInfo {
	for _, key := range required {
		fields[key].Required = true
	}
	return &schema.ParameterInfo{Type: schema.Object, SubParams: fields}
}

func imageList(item *schema.ParameterInfo) *schema.ParameterInfo {
	return &schema.ParameterInfo{Type: schema.Array, ElemInfo: item}
}

func imageChoices(values string) *schema.ParameterInfo {
	return &schema.ParameterInfo{Type: schema.String, Enum: strings.Fields(values)}
}

func imageRectSchema(inspect bool) *schema.ParameterInfo {
	kind := schema.Integer
	if inspect {
		kind = schema.Number
	}
	rect := imageObject(imageFields{
		"x": {Type: kind, Desc: "左边距，非负"}, "y": {Type: kind, Desc: "上边距，非负"},
		"width": {Type: kind, Desc: "宽度，正数"}, "height": {Type: kind, Desc: "高度，正数"},
	}, "x", "y", "width", "height")
	rect.Desc = "左上角为原点，单位为整数像素"
	if inspect {
		rect.Desc = "省略看全图。左上角为原点，按 coordinate_space 计量，右边和下边不能超出画幅"
	}
	return rect
}

// Retain the pre-upgrade descriptions in Info for exact checkpoint matching.
func imageToolSchema(name, desc string, p imageFields) string {
	switch name {
	case inspectImageTool:
		p["view"].Desc = "默认 composite 合成图，layer 看像素层或组，mask 看蒙版"
		p["layer_id"].Desc = "layer 和 mask 必填，来自 detail_ids。composite 必须省略"
		p["coordinate_space"] = imageChoices("pixel normalized")
		p["coordinate_space"].Desc = "pixel 为整数像素，normalized 为画幅比例 0 到 1。省略时整数按像素，有小数按比例"
		p["rect"] = imageRectSchema(true)
		p["zoom"].Desc = "正数，默认 1。输出长边最多 2048 像素，不改变取景范围"
		return "只读回看指定版本。例：右上四分之一用 coordinate_space=normalized，rect={\"x\":0.5,\"y\":0,\"width\":0.5,\"height\":0.5}。返回的 rect 是覆盖该区域的整数像素。"
	case readImageDocTool:
		p["layer_ids"].Desc = "可省略。指定时传非空、无重复的图层 ID 数组，分批读取目标及父组"
		p["cursor"].Desc = "仅与原 changes_run_id 一起传入该清单的 next_cursor，不用于事件翻页"
		p["after_event"].Desc = "仅用已读页的 next_event 十进制字符串，首次省略"
		return desc + " 返回 canvas.width、canvas.height 为像素尺寸。"
	case editImageDocTool:
		p["operations"] = imageList(imageOperation())
		p["operations"].Required = true
		p["operations"].Desc = "按 op 只填对应字段。均用画布像素，左上为原点，向右向下为正。颜色用 #RRGGBB"
		return strings.Replace(desc, "repaint(id,face,params,mode)", "repaint(id,face,parameters,mode)", 1)
	case paintImageTool:
		delete(p, "params")
		delete(p, "params_schema")
		p["parameters"] = imagePaintParameters(true)
		p["parameters"].Required = true
		p["code"].Desc = "JS 模块源码。坐标以画幅左上角为原点，单位为像素，颜色为 24 位 RGB 整数"
		p["seed"].Desc = "固定随机种子，整数 0 到 4294967295"
		p["layer_id"].Desc = "省略则新建。指定已读、未变换、未锁定的像素层时只返回单面 ops"
		return strings.Replace(desc, "params_schema 为数值参数名到 {min,max,step} 的映射，params 同键，seed 为 uint32。", "parameters 按名称映射为模块的 params，例如 params.gain。", 1)
	case transformImageTool:
		p["layer_id"].Desc = "已读、含像素且可移动的像素层。选区限定模式不可用"
		p["dx"].Desc = "水平像素位移，向右为正，默认 0，绝对值最多 200000"
		p["dy"].Desc = "垂直像素位移，向下为正，默认 0，绝对值最多 200000"
		p["rotation_deg"].Desc = "顺时针角度，默认 0，绝对值最多 360000"
		for _, k := range []string{"scale_x", "scale_y"} {
			p[k].Desc = "相对当前尺寸的正倍率，默认 1，累计倍率 0.00005 到 20"
		}
		p["pivot"].Desc = "画布像素 [x,y]，左上为原点，各值绝对值最多 300000，省略使用图层中心"
		return desc + " 至少一项产生实际变化。"
	case exportImageTool:
		p["title"].Desc = "仅 new_node 可选，最多 200 字"
		p["source_node_id"].Desc = "仅 writeback_source 必填，取自 read_image_doc 的 source_node_id"
		p["quality"].Desc = "仅 jpeg、webp 可用，整数 1 到 100，默认 90"
		p["matte_color"].Desc = "仅 jpeg 必填，格式 #RRGGBB"
		return "按原画幅导出。new_node 新建节点，writeback_source 需原来源仍有效且不限选区。JPEG 或写回需等待确认。"
	}
	return desc
}

func imageArgumentHint(name string) string {
	switch name {
	case readImageDocTool:
		return "请核对 document_id 和分页参数。layer_ids 必须非空且不重复，cursor 须配合 changes_run_id。首次读取可仅传 document_id"
	case inspectImageTool:
		return "请核对回看参数。rect 需 x、y、width、height，使用整数像素或 normalized 比例，zoom 必须大于 0"
	case paintImageTool:
		return "请核对 JS 模块、整数 seed 和数值参数。无参数时传 parameters:[]，指定 layer_id 时仅支持已读且可绘制的像素层"
	case transformImageTool:
		return "请核对可移动的已读像素层和变换量。缩放须为正倍率，pivot 为像素 [x,y]，不能提交无变化的变换"
	case exportImageTool:
		return "请核对导出模式和格式。new_node 省略 source_node_id，写回使用原来源并省略 title。PNG 省略 quality，只有 JPEG 需 matte_color"
	default:
		return "请核对 operations 中各项的 op、参数及已读图层，整批均未写入"
	}
}

func imagePaintParameters(ranges bool) *schema.ParameterInfo {
	fields := imageFields{"name": {Type: schema.String, Desc: "唯一参数名，最多 32 位字母数字或下划线，不能以数字开头"}, "value": {Type: schema.Number}}
	required := []string{"name", "value"}
	if ranges {
		for _, key := range []string{"min", "max", "step"} {
			fields[key] = &schema.ParameterInfo{Type: schema.Number}
			required = append(required, key)
		}
	}
	params := imageList(imageObject(fields, required...))
	params.Desc = "最多 32 项，无参数传 []。value 在 min 到 max 内，按正数 step 从 min 递增"
	return params
}

func describeBrushLimits(name, desc string, p imageFields) string {
	switch name {
	case paintImageTool:
		p["code"].Desc += "。同步返回，使用 random()。stroke.radius 为半径 0.5–2500 px。x 在 0..width，y 在 0..height，pressure 和 opacity 在 0..1。蒙版仅等值 RGB 灰度，default 为 0 或 255。渐变用不同的起止点和两个颜色。层 key 为唯一 ASCII 标识符（最多 32 位），blend 如 normal、screen、soft_light。共用上限：4096 条指令、65536 点、8 次填充或渐变、131072 枚笔印、16 倍画幅面积、1 MiB 输出、5 秒。失败时按 field 零基路径修正，不原样重试。"
	case editImageDocTool:
		desc = strings.Replace(desc, "保持画布页面打开", "保持创意空间打开", 1)
		for _, key := range []string{"brush", "settings"} {
			p["operations"].ElemInfo.SubParams[key].SubParams["size"].Desc = "画笔、橡皮擦、加深、减淡的直径（整数 1–5000 像素）"
		}
	}
	return desc
}

// Keep the old guidance byte-for-byte stable for checkpoint recovery.
func describeFineBrush(name, desc string, p imageFields, original bool) string {
	switch name {
	case editImageDocTool:
		describeFineOperation(p["operations"].ElemInfo.SubParams, original)
		return desc + " 相邻的 brush、erase 可在同层同面同范围内连续画擦。若中间取色、切换选区或改结构，再写同一面须拆批并重新读取。"
	case paintImageTool:
		desc = strings.Replace(desc, "radius,color,points 为 [x,y,pressure] 数组", "width_px,color,points 为 [x,y] 或 [x,y,pressure] 数组", 1)
		p["coordinate_space"].Desc += "。全宽、最小宽度和起收长度也始终以文档像素计"
		code := p["code"]
		code.Desc = strings.Replace(code.Desc, "131072 枚笔印", "精细线段与旧笔印合计 131072、精细路径总长 262144 px、按 512 px 工作块累计 16384 块、工作内存 512 MiB", 1)
		code.Desc += " 精细 stroke 必填 brush、width_px（全宽，大于 0 且至多 5000 px）、color、opacity 和非空 points。pressure 省略为 1，显式 0 有效。flow 为 0 到 1，默认 1。可选 dynamics 含 pressure_size 和 pressure_opacity（布尔，默认关）、min_width_px（0 到全宽）、start_px 和 end_px（非负），长度默认 0。width、opacity 轨迹是非空 [行程比例,值] 数组，比例 0 到 1 严格递增，宽度 0 到 5000，不透明度 0 到本笔上限。轨迹优先于对应压力，轨迹点也计入总点数。沿用旧 radius 时不得同时给 width_px、flow 或 dynamics。例 {op:'stroke',brush:'hard',width_px:40,color:0,opacity:1,points:[[10,10],[90,10]],dynamics:{width:[[0,40],[1,0]]}}。"
	}
	return desc
}
