package creativeimagedoc

import "regexp"

// A page is not trusted to write model instructions. Only pass a fixed
// reason and a bounded structural path. The user sees only the message.
var paintPath = regexp.MustCompile(`^(?:layers\[[0-9]{1,2}\](?:\.mask)?\.)?ops\[[0-9]{1,4}\](?:\.(?:radius|brush|color|opacity|points\[[0-9]{1,5}\]|from|to|colors\[[01]\]))?$|^layers\[[0-9]{1,2}\](?:\.(?:opacity|blend|mask))?$`)

var paintHints = map[string]string{
	"paint_radius":      "radius 为 0.5–2500 像素的半径，请检查所有笔触，不要把直径当半径。",
	"paint_pressure":    "每个点的第三项为 0 到 1 的笔压。",
	"paint_opacity":     "图层和指令必须提供 0 到 1 的 opacity。",
	"paint_coordinates": "pixel 模式横坐标在 0 到 width 内，纵坐标在 0 到 height 内。normalized 模式的点和渐变端点使用参考区域内 0 到 1 的比例，不乘宽高。",
	"paint_color":       "使用 24 位 RGB 整数，蒙版颜色的三个通道必须相等。",
	"paint_gradient":    "渐变的 from 和 to 必须是不同的画幅内坐标，colors 包含两个颜色。",
	"paint_blend":       "使用受支持的像素混合模式，例如 normal、screen 或 soft_light。",
	"paint_brush":       "brush 只能为 soft 或 hard。",
	"paint_syntax":      "使用默认导出的同步函数，不引用外部模块、浏览器接口、时间或其他随机源。",
	"paint_runtime":     "检查同步函数和数值参数。仅使用传入的 random()。",
	"paint_timeout":     "绘画计算超过 5 秒，请减少循环或拆分绘画。",
	"paint_layers":      "第 17 层开始超过单批 16 个新图层上限，请分批创建。",
	"paint_operations":  "所有层和蒙版合计超过 4096 条指令。请从标记处另起一批。",
	"paint_points":      "所有笔迹合计超过 65536 个点，可简化采样或分批。",
	"paint_stamps":      "累计笔印超过 131072 枚，请缩短或拆分轨迹。只删除共线点不能缩短路径。",
	"paint_fills":       "图层与蒙版合计第 9 次填充或渐变超出 8 次上限，请分批。",
	"paint_area":        "预计笔印与填充总面积超过画幅的 16 倍，请减少大笔覆盖或分批。",
	"paint_bytes":       "绘画结果超过 1 MiB，请简化输出或分批。",
	"paint_limit":       "请拆分绘画。总输出最多 1 MiB、16 层、4096 条、65536 点、8 次填充或渐变、131072 枚笔印和 16 倍画幅面积。",
	"paint_invalid":     "核对输出字段、图层键、画笔、坐标和蒙版，删除额外字段。",
	"paint_empty":       "没有改变有效范围内的像素，请检查选区和不透明度。",
	"paint_target":      "指定已有图层只能返回单面指令数组，分层绘画应省略 layer_id。",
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
		out["message"] = "这次绘画未完成，原图未改动。"
		out["code"] = failure.Code
		out["hint"] = hint + "本次没有写入，请修正后再试。"
		if paintPath.MatchString(failure.Field) {
			out["field"] = failure.Field
		}
	}
	return out
}
