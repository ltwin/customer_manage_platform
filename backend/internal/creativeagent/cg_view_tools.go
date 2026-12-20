//go:build cgprototype

package creativeagent

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/cloudwego/eino/schema"
)

var previewSources = []string{"canvas", "selection", "reference", "candidate", "composite", "shadow", "lighting", "indirect", "reflection", "plate", "ownership", "depth", "subject", "alignment", "influence", "shape", "base", "detail", "fused", "proxy", "proxy_features", "proxy_views", "proxy_angles", "proof"}

func previewDescription(view string) string {
	desc := "申请查看实际图片，按创作者选择仅发一次或在本次任务内复用。授权的图片随模型请求直接提供，无须也无法用 read_run_result 读取。"
	if view == "2d" {
		desc += "当前为 2D。canvas 为当前完整画布，selection 仅选区，candidate 为候选，reference 须指定素材编号。"
	} else {
		desc += "当前 3D 机位用 composite、shadow、lighting，plate 为原片，ownership 为主体分区，depth 近亮远暗。reference 是参考素材。指定主体 target 可看 subject、proof 四格、alignment 匹配、shape 模型法线、base 贴图结构、detail 细节、fused 最终法线、influence 手绘区或 proxy、proxy_features 左模型右原片、proxy_views 建模视图、proxy_angles 侧向。"
	}
	return desc
}

func previewFields(sources []string) fields {
	return fields{
		"source": {Required: true, Type: schema.String, Enum: sources, Desc: "当前可共享的范围"},
		"target": {Type: schema.String, Desc: "所选主体、素材或灯的编号。整图和选区无需指定"},
		"reason": {Required: true, Type: schema.String, Desc: "为何需要看这张图"},
	}
}

func hasTextPointer(source []*schema.Message) bool {
	for _, m := range source {
		if m.Role != schema.Tool || !strings.Contains(m.Content, "read_tool") {
			continue
		}
		if _, history := m.Extra["creative_history_group"]; history {
			continue
		}
		var p struct {
			ID   string `json:"item_id"`
			Tool string `json:"read_tool"`
		}
		if json.Unmarshal([]byte(m.Content), &p) == nil && p.Tool == readResultTool && strings.HasPrefix(p.ID, "ccci_") {
			return true
		}
	}
	return false
}

// Rewrite only the provider-facing menu. The execution registry remains
// complete across view switches, with independent checks at execution time.
func editorTools(infos []*schema.ToolInfo, source []*schema.Message, snap editorSnapshot, vision bool, count int) []*schema.ToolInfo {
	var out []*schema.ToolInfo
	for _, info := range infos {
		if info == nil {
			continue
		}
		current := *info
		switch info.Name {
		case "read_workspace":
			current.Desc += fmt.Sprintf(" 当前视图 %s，本次请求附有 %d 张预览。以实际附件为准，早先共享的图片可能已过期或停止共享。", snap.View, count)
			if snap.Expired {
				current.Desc += " 作品已修改，有预览失效。核对 expiredPreviews，不要依据旧图判断新稿。"
			}
		case "view_artwork":
			if !vision {
				continue
			}
			var sources []string
			for _, name := range previewSources {
				if !slices.Contains(snap.Sources, name) {
					continue
				}
				if name != "reference" && (snap.View == "2d") != (name == "canvas" || name == "selection" || name == "candidate") {
					continue
				}
				sources = append(sources, name)
			}
			if len(sources) == 0 {
				continue
			}
			current.Desc = previewDescription(snap.View)
			current.ParamsOneOf = schema.NewParamsOneOfByParams(previewFields(sources))
		case readResultTool:
			if !hasTextPointer(source) {
				continue
			}
			current.Desc = "只用于本次任务长文本结果的 item_id（ccci_ 开头），不能读取图片。offset 和 limit 为 UTF-8 字节位置与长度，单次最多 8192 字节。"
		case loadSkillTool, readSkillTool, searchSkillsTool, readHistoryTool, updatePlanTool, "ask_artist":
		default:
			if snap.Access == "read" {
				continue
			}
			if !toolInView(info.Name, snap.View) {
				continue
			}
		}
		out = append(out, &current)
	}
	return out
}

func toolInView(name, view string) bool {
	switch name {
	case "switch_view", "bind_reference":
		return true
	case "select_region", "place_image", "set_layer_link", "edit_layer", "make_candidate", "review_candidate", "export_artwork":
		return view == "2d"
	default:
		return view == "3d"
	}
}
