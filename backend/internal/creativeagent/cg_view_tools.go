//go:build cgprototype

package creativeagent

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/cloudwego/eino/schema"
)

var previewSources = []string{"canvas", "selection", "reference", "candidate", "update", "composite", "shadow", "lighting", "indirect", "reflection", "plate", "ownership", "depth", "subject", "alignment", "influence", "shape", "base", "detail", "fused", "proxy", "proxy_features", "proxy_views", "proxy_angles", "proof"}

func previewDescription(view string) string {
	desc := "按需回看当前画面。图片仅附在下一次模型请求，直接查看，不用 read_run_result。已知结论无须重复看图。"
	if view == "2d" {
		desc += "当前为 2D。canvas 为当前完整画布，selection 仅选区，candidate 为候选，reference 须指定素材编号。"
	} else {
		desc += "存在默认可更新的关联层时用 update 看完整 2D 成片对照，左原稿右模拟更新可见层，保留隐藏和冻结，不写入。当前 3D 机位用 composite、shadow、lighting，plate 为原片，ownership 为主体分区，depth 近亮远暗。reference 是参考素材。指定主体 target 可看 subject、proof 四格、alignment 匹配、shape 模型法线、base 贴图结构、detail 细节、fused 最终法线、influence 手绘区或 proxy、proxy_features 左模型右原片、proxy_views 建模视图、proxy_angles 侧向。"
	}
	return desc
}

func previewFields(sources []string) fields {
	return fields{
		"source":           {Required: true, Type: schema.String, Enum: sources, Desc: "当前可共享的范围"},
		"target":           {Type: schema.String, Desc: "所选主体、素材或灯的编号。整图和选区无需指定"},
		"reason":           {Required: true, Type: schema.String, Desc: "为何需要看这张图"},
		"compare_previous": {Type: schema.Boolean, Desc: "需要前后对比时设为 true。仅对比本任务同一来源和目标的上次画面，左旧右新。"},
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

// Use the same view check for the tool schema and the pending attachments.
func (snap editorSnapshot) supports(name string) bool {
	if !slices.Contains(snap.Sources, name) {
		return false
	}
	if name == "reference" {
		return true
	}
	planar := name == "canvas" || name == "selection" || name == "candidate"
	return (snap.View == "2d") == planar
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
			current.Desc += fmt.Sprintf(" 当前视图 %s，本次请求附有 %d 张预览。viewed 列出本任务近期画面与观察。current 可沿用结论，changed 须按需回看，unavailable 暂不可读。", snap.View, count)
			if !vision || len(snap.Sources) == 0 {
				current.Desc += " 当前看图不可用，依据文字和参数继续，勿重复索要授权。"
			}
		case "view_artwork":
			if !vision {
				continue
			}
			var sources []string
			for _, name := range previewSources {
				if !snap.supports(name) {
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
	case "select_region", "place_image", "set_layer_link", "prepare_layer", "edit_layer", "make_candidate", "review_candidate", "export_artwork":
		return view == "2d"
	default:
		return view == "3d"
	}
}
