//go:build shootdemo

package creativeagent

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"
)

// A proposal is a read-only turn result. Links, import candidates and existing
// cards are supplied by their respective tools, never by generated markup.
type proposalTool struct{ h *runtimeHandler }

type characterProposal struct {
	Inspection    *outfitReport `json:"inspection,omitempty"`
	SourceRun     string        `json:"-"`
	Question      string        `json:"question,omitempty"`
	References    []string      `json:"references,omitempty"`
	Turnaround    string        `json:"turnaround,omitempty"`
	Base          string        `json:"base_revision,omitempty"`
	Asset         string        `json:"asset_id,omitempty"`
	AssetRevision string        `json:"asset_revision,omitempty"`
	AfterConfirm  string        `json:"after_confirm,omitempty"`
	Name          string        `json:"name"`
	IP            string        `json:"ip,omitempty"`
	Variant       string        `json:"variant,omitempty"`
	Facts         string        `json:"facts,omitempty"`
	Appearance    string        `json:"appearance,omitempty"`
	Performance   string        `json:"performance"`
	Missing       string        `json:"missing,omitempty"`
	Style         string        `json:"style,omitempty"`
	Uses          []string      `json:"uses,omitempty"`
	Selection     string        `json:"selection_id,omitempty"`
	NoMatch       string        `json:"no_match,omitempty"`
	Picks         []int         `json:"picks,omitempty"`
}

func (*proposalTool) Info(context.Context) (*schema.ToolInfo, error) {
	const desc = "展示角色研究候选与本次表演方向，仅在对话供选择，不写资产。优先核对同一造型的已有卡。公开角色资料不足时先查网页原文和搜图，有可靠资料再归纳。没有看见图片时不可声称目检。"
	params := map[string]*schema.ParameterInfo{
		"name":        {Type: schema.String, Required: true, Desc: "角色名，1 至 60 字"},
		"ip":          {Type: schema.String, Desc: "作品名"},
		"variant":     {Type: schema.String, Desc: "职业形态或服装版本，不含画风、情绪"},
		"facts":       {Type: schema.String, Desc: "有资料支撑的身份、动机与装备，只有猜测时留空"},
		"appearance":  {Type: schema.String, Desc: "能确定的外貌、服装或道具结构，无法确定留空"},
		"performance": {Type: schema.String, Required: true, Desc: "本次创作的一句话表演提案，把动机转译成视线、重心和握持"},
		"missing":     {Type: schema.String, Desc: "资料缺口、缺视角、现场待确认的实物等"},
		"style":       {Type: schema.String, Desc: "手头证据的画风，可选 cel | cg | realistic | unclassified。没有证据用 unclassified"},
		"picks":       {Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Integer}, Desc: "最近一次 search_images 中建议查看的图号，从 1 开始，最多 3 个。不要猜造型"},
	}
	info := &schema.ToolInfo{Name: "propose_character", Desc: desc, ParamsOneOf: schema.NewParamsOneOfByParams(params)}
	if generationStudio {
		info.Desc = "提供可核对的角色造型资料和待确认的服装差异，不列拍摄方向。说明有依据的发型、服装结构与配色，不混入实物、演员或现场条件。只能在画布卡确认后继续创意。"
		delete(params, "performance")
		if visualStudio {
			params["uses"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "每张已目检参考的角度和可核对的细节，按 references 同序，每条不超过 60 字。只推荐明确造型，有新信息才补图。"}
		}
		params["style"].Desc = "本次目标画风，cel、cg、realistic 或 unclassified。与现有原图画风、服装分开。"
		params["question"] = &schema.ParameterInfo{Type: schema.String, Desc: "只在服装、身份有关键分歧时提一个决定造型的问题。已明确的不要再问。缺背面可标推演，放 missing。"}
		params["references"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "本画布确实核对的参考图 content_revision_id 数组（最多 9 个）。未能亲眼核对的网图、错版、未导入的链接不能传。"}
		params["turnaround"] = &schema.ParameterInfo{Type: schema.String, Desc: "现有、已核对的同一张正侧背全身三视图的画布图片修订。零散图不能传。"}
		params["base_revision"] = &schema.ParameterInfo{Type: schema.String, Desc: "受委托给现有画布角色卡补充另一画风时填该卡 content_revision_id。"}
		params["asset_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "如查到同款角色卡，填准确的库资产 ID，由创作者决定是否使用。"}
		params["variant"].Desc = "只写已知形态和服装名称。待选项写 question，不要在版本中写待定或画风。"
		params["appearance"].Desc = "按体型、发型、五官、服装层次、鞋靴和配色顺序整理，写确实有依据的稳定特征，不混入当天拍摄条件。"
		params["after_confirm"] = &schema.ParameterInfo{Type: schema.String, Desc: "仅承接明确委托。只做资料或建卡留空。建卡后聊创意填 idea，明确接着做分镜填 compose。"}
		if extensionImageImport != nil {
			delete(params, "picks")
			info.Desc += " 查过造型图先 select_references。建卡先 import_web_images，再按导入图传 references 与 uses。"
			params["selection_id"] = &schema.ParameterInfo{Type: schema.String, Desc: "本次选中的 character 组 selection_id。仅调研时也须选出默认组。"}
			params["no_match"] = &schema.ParameterInfo{Type: schema.String, Desc: "没有合格造型图时说明原因，停在此处。不得用文字取代已选参考。"}
		}
		info.ParamsOneOf = schema.NewParamsOneOfByParams(params)
	} else if collaborativeStudio {
		info.Desc += " V15 此工具交还创作者选择，结束制作，不可同轮编排分镜。只有已获确认后接着做分镜的委托才给 after_confirm=compose。"
		params["after_confirm"] = &schema.ParameterInfo{Type: schema.String, Desc: "仅用户明确委托建卡后继续设计分镜时填 compose，其他情况留空"}
		info.ParamsOneOf = schema.NewParamsOneOfByParams(params)
	}
	return info, nil
}

func (t *proposalTool) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var v characterProposal
	if err := strictArguments(raw, &v); err != nil {
		return "", err
	}
	if v.Inspection != nil {
		return "", refuseTool("核验记录由画布自动关联。")
	}
	if extensionImageImport == nil && (v.Selection != "" || v.NoMatch != "") {
		return "", refuseTool("请只使用本次工具声明的参数。")
	}
	if len(v.Uses) > 0 {
		if !visualStudio || len(v.Uses) != len(v.References) {
			return "", refuseTool("参考用途需要与已目检的图片一一对应。")
		}
		for i, note := range v.Uses {
			v.Uses[i] = strings.TrimSpace(note)
			if v.Uses[i] == "" || utf8.RuneCountInString(note) > 60 {
				return "", refuseTool("每张图只需简写角度和可辨认的细节，最多 60 字。")
			}
		}
	}
	canContinue := collaborativeStudio && (v.AfterConfirm == "compose" || generationStudio && v.AfterConfirm == "idea")
	if v.AfterConfirm != "" && !canContinue {
		return "", refuseTool("请核对建卡后的委托。")
	}
	if v.AssetRevision != "" {
		return "", refuseTool("请只给资产编号，修订由画布核对。")
	}
	v.Name = strings.TrimSpace(v.Name)
	v.Performance = strings.TrimSpace(v.Performance)
	if v.Name == "" || (!generationStudio && v.Performance == "") || utf8.RuneCountInString(v.Name) > 60 || utf8.RuneCountInString(v.IP) > 60 || utf8.RuneCountInString(v.Variant) > 40 || len(v.Picks) > 3 {
		if generationStudio {
			return "", refuseTool("请核对角色名、所属作品和造型版本，待查看的图号 picks 最多三个。")
		}
		return "", refuseTool("请给出简短角色名和本次表演提案，候选图最多 3 张。")
	}
	for _, v := range []string{v.Facts, v.Performance, v.Missing, v.Appearance} {
		if utf8.RuneCountInString(v) > 500 {
			return "", refuseTool("请将每项说明控制在 500 字内。")
		}
	}
	switch v.Style {
	case "":
		v.Style = "unclassified"
	case "cel", "cg", "realistic", "unclassified":
	default:
		return "", refuseTool("画风请用 cel、cg、realistic 或 unclassified。")
	}
	seen := map[int]bool{}
	for _, i := range v.Picks {
		if i < 1 || i > imageSearchMaxResults || seen[i] {
			return "", refuseTool("请核对图号，从 1 开始且不重复。")
		}
		seen[i] = true
	}
	if generationStudio {
		v.Performance = ""
		if err := t.checkRole(ctx, &v); err != nil {
			return "", err
		}
		if extensionImageImport != nil {
			if err := t.h.checkSelection(ctx, &v); err != nil {
				return "", err
			}
		}
	} else if v.Question != "" || v.Turnaround != "" || v.Asset != "" || v.Base != "" || v.References != nil {
		return "", refuseTool("请只使用本次工具声明的参数。")
	}
	return marshalToolResult(v)
}
