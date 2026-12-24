package creativeimagedoc

import (
	"regexp"
	"strings"
)

// A page is not trusted to write model instructions. Only pass a fixed
// reason and a bounded structural path. The user sees only the message.
const dynamicsPath = `dynamics(?:\.(?:min_width_px|start_px|end_px|width|opacity))?`

var paintPath = regexp.MustCompile(`^(?:layers\[[0-9]{1,2}\](?:\.mask)?\.)?ops\[[0-9]{1,4}\](?:\.(?:` +
	`radius|width_px|flow|aspect|angle_deg|follow|brush|color|opacity|points(?:\[[0-9]{1,5}\])?|from|to|colors\[[01]\]|` +
	dynamicsPath + `|dynamics\.(?:pressure_size|pressure_opacity|colors(?:\[[0-9]{1,5}\])?)))?$|^layers\[[0-9]{1,2}\](?:\.(?:opacity|blend|mask))?$`)

var editStrokePath = regexp.MustCompile(`^operations\[(?:[0-9]|[1-5][0-9]|6[0-3])\](?:\.(?:` +
	`settings(?:\.(?:aspect|angle_deg|follow))?|(?:points|samples)(?:\[[0-9]{1,5}\])?|` + dynamicsPath + `))?$`)

var editStrokeHints = map[string]string{
	"paint_pressure": "samples 中的 pressure 必须在 0 到 1 之间。",
	"paint_opacity":  "settings 中的 opacity 是 0 到 100 的整数百分比。",
	"paint_invalid":  "画擦须提供 points 或 samples 其中一组，请检查路径和笔尖设置。",
	"paint_points":   "每笔 1 至 16384 个点，整批路径与轨迹控制点合计最多 65536 个。",
}

var paintHints = map[string]string{
	"paint_module":        "code 必须默认导出一个同步绘画函数。若只有箭头函数，请在它前面补 export default，保留已定笔路和图层。",
	"paint_shape":         "aspect 为大于 0 且不超过 1 的短长轴比，angle_deg 为顺时针角度，follow 为布尔值。",
	"paint_path_points":   "path.cubic 需要四个有限二元点。path.at 与 path.section 需要非空二元点列，不含笔压。",
	"paint_path_segments": "path.cubic 和 path.section 的段数须为 1 到 65535 的整数。",
	"paint_path_range":    "取样比例与取段起止须在 0 至 1 之间。起点不得晚于终点，偏移用有限的文档像素数。",
	"paint_width_px":      "width_px 是大于 0 且不超过 5000 的像素直径，不能与 radius 同时提供。",
	"paint_flow":          "flow 必须在 0 到 1 之间。",
	"paint_dynamics":      "检查收锋长度和最小笔径。轨迹位置须在 0 到 1 之间且严格递增，宽度为 0 到 5000 像素，浓淡不得超过本笔不透明度。",
	"paint_segments":      "精细线段和旧半径笔印合计超过 131072，请从标记处拆分路径或减小轨迹规模。",
	"paint_length":        "精细路径总长超过 262144 像素，请从标记处缩短或拆分路径。",
	"paint_tiles":         "累计绘制块数超过 16384，请缩小范围或从标记处拆分。",
	"paint_memory":        "暂存和绘制工作内存超过 512 MiB，请缩小范围或从标记处分批。",
	"paint_radius":        "radius 为 0.5–2500 像素的半径，请检查所有笔触，不要把直径当半径。",
	"paint_pressure":      "每个点的第三项为 0 到 1 的笔压。",
	"paint_opacity":       "图层和指令必须提供 0 到 1 的 opacity。",
	"paint_coordinates":   "pixel 模式横坐标在 0 到 width 内，纵坐标在 0 到 height 内。normalized 模式的点和渐变端点使用参考区域内 0 到 1 的比例，不乘宽高。",
	"paint_color":         "使用 24 位 RGB 整数，蒙版颜色的三个通道必须相等。",
	"paint_gradient":      "渐变的 from 和 to 必须是不同的画幅内坐标，colors 包含两个颜色。",
	"paint_blend":         "使用受支持的像素混合模式，例如 normal、screen 或 soft_light。",
	"paint_brush":         "brush 只能为 soft 或 hard。",
	"paint_syntax":        "使用默认导出的同步函数，不引用外部模块、浏览器接口、时间或其他随机源。",
	"paint_runtime":       "检查同步函数和数值参数。仅使用传入的 random()。",
	"paint_timeout":       "绘画计算超过 5 秒，请减少循环或拆分绘画。",
	"paint_layers":        "第 17 层开始超过单批 16 个新图层上限，请分批创建。",
	"paint_operations":    "所有层和蒙版合计超过 4096 条指令。请从标记处另起一批。",
	"paint_points":        "路径与轨迹控制点合计超过 65536 个点，可简化采样或分批。",
	"paint_stamps":        "累计笔印超过 131072 枚，请缩短或拆分轨迹。只删除共线点不能缩短路径。",
	"paint_fills":         "图层与蒙版合计第 9 次填充或渐变超出 8 次上限，请分批。",
	"paint_area":          "预计笔印与填充总面积超过画幅的 16 倍，请减少大笔覆盖或分批。",
	"paint_bytes":         "绘画结果超过 1 MiB，请简化输出或分批。",
	"paint_limit":         "请拆分绘画。总输出最多 1 MiB、16 层、4096 条、65536 点、8 次填充或渐变、131072 枚笔印和 16 倍画幅面积。",
	"paint_invalid":       "核对输出字段、图层键、画笔、坐标和蒙版，删除额外字段。",
	"paint_empty":         "没有改变有效范围内的像素，请检查选区和不透明度。",
	"paint_target":        "指定已有图层只能返回单面指令数组，分层绘画应省略 layer_id。",
}

func renderFailure(kind string, failure *PageFailure) map[string]any {
	out := map[string]any{"message": "图像处理未完成，请稍后重试"}
	if kind == selectionTool {
		return map[string]any{"message": "发送时的选区已不可用。请让创作者保持原页面打开并重新发送，不要用外接矩形代替选区。"}
	}
	if kind != "paint_image" && kind != "edit_image_doc" {
		return out
	}
	if hint, ok := paintHints[failure.Code]; ok {
		// Repainting within edit_image_doc still uses the program's ops path.
		direct := kind == "edit_image_doc" && editStrokePath.MatchString(failure.Field)
		if specific := editStrokeHints[failure.Code]; direct && specific != "" {
			hint = specific
		}
		out["message"] = "这次绘画未完成，原图未改动。"
		out["code"] = failure.Code
		out["hint"] = hint + "本次没有写入，请修正后再试。"
		// Path helpers run before a program returns its operations.
		if failure.Code == "paint_module" {
			out["field"] = "code"
			out["message"] = "绘画代码缺少默认导出的函数，原图未改动。"
		} else if !strings.HasPrefix(failure.Code, "paint_path_") && (direct || paintPath.MatchString(failure.Field)) {
			out["field"] = failure.Field
		}
	}
	return out
}
