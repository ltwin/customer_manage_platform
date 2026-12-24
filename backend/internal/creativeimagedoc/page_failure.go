package creativeimagedoc

import (
	"regexp"
	"strings"
)

// A page is not trusted to write model instructions. Only pass a fixed
// reason, bounded location and numeric diagnostics. A failure is never a partial write.
const dynamicsPath = `dynamics(?:\.(?:min_width_px|start_px|end_px|width|opacity))?`

var paintPath = regexp.MustCompile(`^(?:layers\[[0-9]{1,2}\](?:\.mask)?\.)?ops\[[0-9]{1,4}\](?:\.(?:` +
	`radius|width_px|flow|hardness|blur_px|aspect|angle_deg|follow|brush|color|opacity|points(?:\[[0-9]{1,5}\])?|from|to|colors\[[01]\]|` +
	dynamicsPath + `|dynamics\.(?:interpolation|angle_deg|hardness|aspect|pressure_size|pressure_opacity|colors(?:\[[0-9]{1,5}\])?)))?$|^layers\[[0-9]{1,2}\](?:\.(?:opacity|blend|mask))?$`)

var editStrokePath = regexp.MustCompile(`^operations\[(?:[0-9]|[1-5][0-9]|6[0-3])\](?:\.(?:` +
	`settings(?:\.(?:aspect|angle_deg|follow))?|(?:points|samples)(?:\[[0-9]{1,5}\])?|` + dynamicsPath + `))?$`)

var editStrokeHints = map[string]string{
	"paint_pressure": "samples 中的 pressure 必须在 0 到 1 之间。",
	"paint_opacity":  "settings 中的 opacity 是 0 到 100 的整数百分比。",
	"paint_invalid":  "画擦须提供 points 或 samples 其中一组，请检查路径和笔尖设置。",
	"paint_points":   "每笔 1 至 16384 个点，整批路径与轨迹控制点合计最多 65536 个。",
}

var sourcePosition = regexp.MustCompile("^code:[1-9][0-9]{0,4}:[1-9][0-9]{0,4}$")

var paintHints = map[string]string{
	"paint_parse":           "绘画程序语法有误。请从指定行列检查括号、引号和分隔符。若位置在 **，负号须明确分组，例如负平方写成 -(x**2)，负数的平方写成 (-x)**2。",
	"paint_restricted":      "绘画程序使用了不支持的外部接口或语法。改用同步函数和传入的参数。",
	"paint_reference":       "绘画程序引用了未定义或尚未初始化的变量。检查变量名和解构参数。",
	"paint_type":            "绘画程序的值类型不匹配。检查调用的函数、数组和属性是否存在。",
	"paint_range":           "绘画程序的数值、数组长度或递归深度超出范围。请检查循环和数组长度。",
	"paint_output":          "绘画返回结构不完整。请返回非空指令数组或含 layers 的对象。每层填写 key、name 和 ops，可明确给 blend 为 normal、opacity 为 1。",
	"paint_layer_key":       "图层标识无效或重复。key 使用最多 32 位的 ASCII 字母、数字和下划线，不能以数字开头。",
	"paint_layer_name":      "图层名为空或过长。name 必须包含 1 到 200 个字符。",
	"paint_operation":       "绘画指令格式有误。按工具支持的指令检查字段。erase 和 soften 仅适用于支持局部修整的像素面，省略 color 和色标。",
	"paint_document_layers": "本次新增图层会超过文档的 512 层上限。可改画到已有可编辑层，勿自行合并原稿。",
	"paint_work":            "旧版页面对整批笔迹的估算超限。可在支持自动分批的新版页面重新提交完整笔路，保留顺序与细节。",
	"paint_module":          "code 必须默认导出一个同步绘画函数。若只有箭头函数，请在它前面补 export default，保留已定笔路和图层。",
	"paint_shape":           "aspect 为大于 0 且不超过 1 的短长轴比，angle_deg 为顺时针角度，follow 为布尔值。",
	"paint_path_points":     "path.cubic 需要四个有限二元点，path.chain 从起点开始每段增加三个点。path.at 与 path.section 需要非空二元点列，不含笔压。",
	"paint_path_segments":   "path.cubic 和 path.section 显式段数须为 1 到 65535 的整数。",
	"paint_path_range":      "取样比例与取段起止须在 0 至 1 之间。起点不得晚于终点，偏移用有限的文档像素数。",
	"paint_width_px":        "width_px 是大于 0 且不超过 5000 的像素直径，不能与 radius 同时提供。",
	"paint_flow":            "flow 必须在 0 到 1 之间。",
	"paint_dynamics":        "检查收锋长度、最小笔径和插值 linear 或 smooth。硬度 0–1，轴比大于 0 且不超过 1，角度轨迹 -360 至 360。轨迹位置须在 0 到 1 之间且严格递增，宽度为 0 到 5000 像素，浓淡不得超过本笔不透明度。",
	"paint_segments":        "精细线段和旧半径笔印合计超过 131072，请从标记处拆分路径或减小轨迹规模。",
	"paint_length":          "精细路径总长超过 262144 像素，请从标记处缩短或拆分路径。",
	"paint_tiles":           "累计绘制块数超过 16384，请缩小范围或从标记处拆分。",
	"paint_memory":          "暂存和绘制工作内存超过 512 MiB，请缩小范围或从标记处分批。",
	"paint_radius":          "radius 为 0.5–2500 像素的半径，请检查所有笔触，不要把直径当半径。",
	"paint_pressure":        "每个点的第三项为 0 到 1 的笔压。",
	"paint_opacity":         "图层和指令必须提供 0 到 1 的 opacity。",
	"paint_nonfinite":       "绘画坐标出现 NaN 或无穷大。检查除零、重合点及端点切线，端点可改用单侧差分或 path.at 取向。保留完整笔路。",
	"paint_coordinates":     "pixel 模式横坐标在 0 到 width 内，纵坐标在 0 到 height 内。normalized 模式的点和渐变端点使用参考区域内 0 到 1 的比例，不乘宽高。",
	"paint_color":           "使用 24 位 RGB 整数，蒙版颜色的三个通道必须相等。",
	"paint_gradient":        "渐变的 from 和 to 必须是不同的画幅内坐标，colors 包含两个颜色。",
	"paint_blend":           "使用受支持的像素混合模式，例如 normal、screen 或 soft_light。",
	"paint_erase_locked":    "图层已锁定透明像素，无法擦除。请改用可编辑图层或蒙版。",
	"paint_soften":          "柔化需要 1 至 16 的整数 blur_px。柔化与擦除只支持像素面。",
	"paint_brush":           "brush 只能为 soft 或 hard。",
	"paint_syntax":          "绘画程序语法或外部引用不受支持。使用默认导出的同步函数，避免外部模块和浏览器接口。",
	"paint_runtime":         "绘画程序执行出错。请检查同步返回值和数值参数，随机数仅使用传入的 random()。",
	"paint_timeout":         "绘画计算超过 5 秒，请减少循环或拆分绘画。",
	"paint_layers":          "第 17 层开始超过单批 16 个新图层上限，请分批创建。",
	"paint_operations":      "所有层和蒙版合计超过 4096 条指令。请从标记处另起一批。",
	"paint_points":          "路径与轨迹控制点合计超过 65536 个点，可简化采样或分批。",
	"paint_stamps":          "累计笔印超过 131072 枚，请缩短或拆分轨迹。只删除共线点不能缩短路径。",
	"paint_fills":           "图层与蒙版合计第 9 次填充或渐变超出 8 次上限，请分批。",
	"paint_area":            "预计笔印与填充总面积超过画幅的 16 倍，请减少大笔覆盖或分批。",
	"paint_bytes":           "绘画结果超过 1 MiB，请简化输出或分批。",
	"paint_limit":           "绘画规模超出当前页面限制，未返回具体项目。按工具说明检查画幅、层数与输出规模，保留笔路分批提交。",
	"paint_invalid":         "绘画参数不符合要求。核对输出字段、图层键、画笔、坐标和蒙版，删除额外字段。",
	"paint_empty":           "没有改变有效范围内的像素，请检查选区和不透明度。",
	"paint_target":          "指定已有图层只能返回单面指令数组，分层绘画应省略 layer_id。",
}

// Never treat page counts as an admission decision. Report only the units
// and ceilings defined for these renderers, including earlier pages.
var paintLimits = map[string]struct {
	label, unit    string
	base, extended int64
}{
	"paint_length":          {"笔迹总长度超限", "像素", 262144, 1048576},
	"paint_stamps":          {"笔印数量超限", "枚", 131072, 524288},
	"paint_segments":        {"线段与笔印总数超限", "个", 131072, 524288},
	"paint_work":            {"旧版页面对整批笔迹的估算超限", "估算次数", 2147483648, 0},
	"paint_area":            {"累计覆盖面积超限", "平方像素", 0, 0},
	"paint_bytes":           {"绘画输出过大", "字节", 1048576, 4194304},
	"paint_points":          {"路径和控制点总数超限", "个", 65536, 0},
	"paint_fills":           {"填充与渐变总数超限", "次", 8, 0},
	"paint_layers":          {"一次新增的图层过多", "层", 16, 0},
	"paint_document_layers": {"文档图层总数超限", "层", 512, 0},
	"paint_operations":      {"绘画指令总数超限", "条", 4096, 0},
	"paint_memory":          {"绘画暂存内存超限", "字节", 512 << 20, 0},
	"paint_tiles":           {"绘制块访问次数超限", "次", 16384, 0},
}

func describePaintFailure(out map[string]any, f *PageFailure, hint string) {
	reason, _, _ := strings.Cut(hint, "。")
	if rule, ok := paintLimits[f.Code]; ok {
		reason = rule.label
		if u := f.Usage; u != nil && u.Used > u.Limit && u.Used <= 1<<53-1 && u.Limit > 0 &&
			(u.Limit == rule.base || u.Limit == rule.extended ||
				f.Code == "paint_area" && u.Limit%16 == 0 && u.Limit <= 32*10240*10240) {
			out["usage"] = map[string]any{"used": u.Used, "limit": u.Limit, "over": u.Used - u.Limit, "unit": rule.unit}
			switch f.Code {
			case "paint_length", "paint_segments", "paint_stamps", "paint_bytes", "paint_area":
				hint = "按完整图层或独立笔组分次绘制，保留原有细节和笔路。同一调用内分层仍累计，勿仅从报错项续画。"
			}
		}
	}
	out["message"] = reason + "，本次未改动原图。"
	out["hint"] = hint + "本次没有写入，请修正后再试。"
}

func renderFailure(kind string, failure *PageFailure) map[string]any {
	out := map[string]any{"message": "图像处理未完成，请稍后重试"}
	if kind == selectionTool {
		return map[string]any{"message": "发送时的选区已不可用。请让创作者保持原页面打开并重新发送，不要用外接矩形代替选区。"}
	}
	if kind != "paint_image" && kind != "edit_image_doc" {
		return out
	}
	if failure.Code == "paint_sample_empty" && kind == "edit_image_doc" && editStrokePath.MatchString(failure.Field) && !strings.Contains(failure.Field, ".") {
		return map[string]any{"success": false, "code": failure.Code, "field": failure.Field,
			"message": "取样范围内没有可见像素，整批操作未写入。", "hint": "移动取色点，或先单独取色，确认颜色后再编辑。"}
	}
	if hint, ok := paintHints[failure.Code]; ok {
		// Repainting within edit_image_doc still uses the program's ops path.
		direct := kind == "edit_image_doc" && editStrokePath.MatchString(failure.Field)
		if specific := editStrokeHints[failure.Code]; direct && specific != "" {
			hint = specific
		}
		out["code"] = failure.Code
		out["success"] = false
		describePaintFailure(out, failure, hint)
		// Path helpers run before a program returns its operations.
		switch failure.Code {
		case "paint_module":
			out["field"] = "code"
			out["message"] = "绘画代码缺少默认导出的函数，原图未改动。"
		case "paint_parse", "paint_restricted":
			if sourcePosition.MatchString(failure.Field) {
				out["field"] = failure.Field
			}
		default:
			if !strings.HasPrefix(failure.Code, "paint_path_") && (direct || paintPath.MatchString(failure.Field)) {
				out["field"] = failure.Field
			}
		}
	}
	return out
}
