package creativeagent

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
)

func currentMaterialInstructions(name, desc string) string {
	switch name {
	case getImageSelectionTool:
		return "按需读取发送时的精确选区，保留软边。先 read_image_doc 读取目标层，每轮成功获取一次。要反选，先执行 select(shape=shared,input_id=$shared)，再执行 select(shape=invert)。可用 inspect_image(view=selection) 查看原轮廓。"
	case editImageDocTool:
		return strings.Replace(desc, "place(content_revision_id来自本画布节点,title?)", "place(content_revision_id 来自当前画布图片，或本轮读取的工程素材单项详情，另需读取目标文档图层,title?)", 1)
	}
	return desc
}

func materialSelectionHint(items []creativeimagedoc.MaterialChoice) string {
	var pending []string
	for j, v := range items {
		if v.Kind == "candidate" {
			pending = append(pending, strconv.Itoa(j+1))
		}
	}
	hint := fmt.Sprintf("本条消息按顺序选了 %d 张素材，位置从 1 开始。按需用 materials.selection_index 读取。", len(items))
	switch len(pending) {
	case 0:
		return hint + "都在工程中，无需再次收录。"
	case len(items):
		return hint + "全部为待添加图片。明确留用整批时用 put_image_material 的 use_selected 一次收录。"
	default:
		return hint + "待添加的位置为 " + strings.Join(pending, "、") + "，其余已在工程。只用 entries 指明要加入的位置，保留原序号。"
	}
}

// The immutable run input chooses this schema. A legacy session never gains
// a new tool capability by resuming on a newer server.
func describeImageMaterials(name, desc string, params imageFields) string {
	switch name {
	case readImageDocTool:
		q := imageFields{}
		q.add(schema.String, "query entry_id cursor node_id asset_id")
		q.add(schema.Integer, "selection_index view_index")
		q.add(schema.Boolean, "check_source")
		q["cursor"].Desc = "原检索的 materials.next_cursor，保持 query 不变"
		q["selection_index"].Desc = "本轮勾选的素材位置，从 1 开始。与 entry_id、node_id、asset_id 互斥"
		q["entry_id"].Desc = "项目素材单条详情。check_source 可查来源新版，卡片换版须再按实际 view_index 读取"
		q["view_index"].Desc = "所读卡片中的一个视图，从 1 开始"
		params["materials"] = imageObject(q)
		params["materials"].Desc = "只读工程素材。空对象列目录，query 检索名称与描述。查看具体图用 entry_id、发送位置或获准的画布 node_id、资产 asset_id 之一。按需在外层传 include_preview，不要从同名项中默认选第一张。"
		return desc + " 读素材时省略 layer_ids，不改变画面。候选用本次 read_id 固定，来源更新仅在明确要求时采用。"
	case editImageDocTool:
		params["limit_to_selection"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "仅此操作限定到本轮已获取的精确选区，用于单个顶层调整层。素材管理不传。"}
		op := params["operations"].ElemInfo.SubParams
		op["op"].Enum = append(op["op"].Enum, "put_image_material", "remove_image_material")
		op["use_selected"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "一次收录消息勾选的全部待加入图片，省略 entries"}
		op["entry_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "移除一个已读取的条目"}
		e := imageFields{"intent": imageChoices("add replace")}
		e.add(schema.String, "entry_id name description candidate_read_id")
		e.add(schema.Integer, "selection_index")
		e.add(schema.Boolean, "as_derivative")
		e["candidate_read_id"].Desc = "同一工程本轮读取具体候选的 read_id，不可直接指定图片路径或修订号"
		op["entries"] = imageList(imageObject(e, "intent"))
		return desc + " 工程素材操作单独提交，先读取 materials。put_image_material 用 use_selected 或 entries，多项只允许 add。新增或换图取 selection_index 或 candidate_read_id。replace 用已读 entry_id，省略的字段保留，仅明确手修版传 as_derivative。remove_image_material 只传已读 entry_id。"
	case getImageSelectionTool:
		params["usage"].Desc = "默认 reference。轮廓仅作上下文，观察、取样、反选及只针对一次的限改均取 reference。仅在明确要求整轮持续限制时才选 limited。"
		return desc + " 获取 reference 后不自动改变操作范围。需要用作编辑选区时，请用 select(shape=shared,input_id=$shared) 显式载入。"
	}
	return desc
}
