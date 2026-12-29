//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// The planner describes a visual relationship. The server supplies the
// provenance, never a model-written URL, title or host.
type shotResearch struct {
	PickNumbers   []int        `json:"pick_numbers,omitempty"`
	PickRevisions []string     `json:"pick_revisions,omitempty"`
	Basis         string       `json:"basis,omitempty"`
	Inspiration   string       `json:"inspiration,omitempty"`
	Numbers       []int        `json:"selection_numbers,omitempty"`
	Selections    []string     `json:"selection_ids,omitempty"`
	Sources       []shotSource `json:"sources,omitempty"`
}

type shotSource struct {
	Run     string `json:"run"`
	Block   string `json:"block"`
	Purpose string `json:"purpose"`
	Host    string `json:"host"`
	Number  int    `json:"number"`
	Use     string `json:"use"`
}

var shotBases = []string{"selected", "provided", "offline", "no_match", "skip"}

func addResearchFields(fields map[string]*schema.ParameterInfo) {
	fields["basis"] = &schema.ParameterInfo{Type: schema.String, Required: true, Enum: shotBases, Desc: "有选图用 selected。已有本地参考 provided，无联网或看图授权 offline，检索后无合用图 no_match，明确跳过 skip。角色卡不能充当动作参考。"}
	fields["inspiration"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: "110 字内。由参考图反推支撑、肩髋、道具与构图，说明本镜如何重新设计，落实到动作、光线与英文提示词。不写编号或网址。没有可见图时注明局限和替代拍法。"}
	fields["selection_ids"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}, Desc: "selected 必填本对话 select_references 返回的 1–4 个 selection_id，可跨镜复用，禁止角色设定组。其余省略。"}
}

func (r shotResearch) validate(i int) error {
	if !slices.Contains(shotBases, r.Basis) || !phrase(r.Inspiration, 110) || strings.Contains(r.Inspiration, "://") || len(r.Sources) > 0 {
		return refuseTool("第 %d 镜请填写 basis 和 inspiration。缺动作或构图图且获准时，先搜图、看图并按用途选图。已有资料或未联网如实说明，不填 sources。", i+1)
	}
	if (r.Basis == "selected") != (len(r.Selections) > 0) || len(r.Selections) > 4 {
		return refuseTool("第 %d 镜引用站外视觉依据时填 selected 和 1–4 个 selection_ids，其余情况省略编号。", i+1)
	}
	if len(r.Numbers) > 0 && len(r.Numbers) != len(r.Selections) {
		return refuseTool("第 %d 镜的 selection_numbers 请按每个选图组各填一个原图号。", i+1)
	}
	for j, id := range r.Selections {
		if id == "" || slices.Contains(r.Selections[:j], id) {
			return refuseTool("第 %d 镜的选图编号为空或重复。", i+1)
		}
	}
	return nil
}

// selection rechecks account, conversation, visibility, retention and media
// access. The selector already checked pixels and purpose before issuing it.
// Only read stored search results here. No new search, download or import.
func (h *runtimeHandler) shotSources(ctx context.Context, id string) ([]shotSource, error) {
	rec, err := h.selection(ctx, id)
	if err != nil {
		return nil, err
	}
	if rec.Purpose == "character" {
		return nil, refuseTool("角色设定只核对造型。动作、构图、光影或场地需按对应用途看图并选图。")
	}
	originals, err := h.chosenOriginals(ctx, rec)
	if err != nil {
		return nil, err
	}
	sources := make([]shotSource, 0, len(rec.Items))
	for i, img := range originals.Images {
		raw := img.PageURL
		if raw == "" {
			raw = img.ImageURL
		}
		link, err := url.Parse(raw)
		if err != nil || link.Hostname() == "" {
			return nil, refuseTool("未能核对图片来源。")
		}
		sources = append(sources, shotSource{
			Run: rec.Items[i].Run, Block: rec.Items[i].Block,
			Purpose: rec.Purpose, Host: strings.TrimPrefix(strings.ToLower(link.Hostname()), "www."),
			Number: rec.Items[i].Number, Use: rec.Items[i].Use,
		})
	}
	return sources, nil
}

func oneSource(refs []shotSource, n int) (shotSource, bool) {
	var found shotSource
	for _, r := range refs {
		if r.Number != n {
			continue
		}
		if found.Number != 0 {
			return shotSource{}, false
		}
		found = r
	}
	return found, found.Number != 0
}

func (h *runtimeHandler) resolveResearch(ctx context.Context, shots []directionShot) error {
	groups := make(map[string][]shotSource)
	for i := range shots {
		s := &shots[i]
		if err := s.validate(i); err != nil {
			return err
		}
		for j, id := range s.Selections {
			if _, ok := groups[id]; !ok {
				refs, err := h.shotSources(ctx, id)
				if err != nil {
					return err
				}
				groups[id] = refs
			}
			refs := groups[id]
			if len(s.Numbers) > 0 && s.Numbers[j] != 0 {
				ref, ok := oneSource(refs, s.Numbers[j])
				if !ok {
					return refuseTool("第 %d 镜的图号缺失或跨批重号，请核对该组原编号；整组采用填 0。", i+1)
				}
				refs = []shotSource{ref}
			}
			s.Sources = append(s.Sources, refs...)
		}
	}
	return nil
}

// A completed direction card is the handoff. During its one-line acknowledgement
// do not resend contact sheets, search payloads or all of the long prompts.
// A refusal or a new user message must keep the normal working context.
func finishShotProposal(ctx context.Context, h *runtimeHandler, m *schema.Message, name string) ([]llmgateway.Message, []string, error) {
	if name != directionTool || m.Role != schema.Tool || m.Extra["creative_history_group"] != nil {
		return nil, nil, nil
	}
	var brief directionBrief
	err := h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		data, err := reviewPayload(ctx, tx, h.held.RunID, name, m.Content)
		if err != nil {
			return err
		}
		return json.Unmarshal(data, &brief)
	})
	if err != nil || brief.Source == "" || !brief.valid() {
		return nil, nil, nil
	}
	guide, note := proposalAcknowledgement(brief)
	return []llmgateway.Message{
		{Role: llmgateway.RoleSystem, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: guide}}},
		{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: note}}},
	}, nil, nil
}

// A reference imported by the photographer has a canvas revision, not
// a selection_id. Never count it as missing external research.
func proposalAcknowledgement(brief directionBrief) (string, string) {
	used := 0
	for _, s := range brief.Shots {
		if len(s.PickRevisions) > 0 || len(s.Sources) > 0 {
			used++
		}
	}
	if artStudio {
		return "只提醒摄影师在分镜脚本中看图或修改。已有图可直接使用，生成和试摆按需选择。不重复脚本。", fmt.Sprintf("已提交 %d 镜脚本。", len(brief.Shots))
	}
	if intentStudio {
		return "只说一句，请摄影师展开单镜修改脚本或点「确认脚本，准备 MJ 初稿」。不要另列分镜，不要让人再选图。", fmt.Sprintf("已给出 %d 镜脚本，其中 %d 镜关联参考。", len(brief.Shots), used)
	}
	const guide = "摄影师的分镜方向卡已展示，当前委托已完成。仅用一句中文提示可以在卡片上调整，不要要求补图、核查授权或继续操作。"
	note := fmt.Sprintf("已提交 %d 镜。请提示我在卡片上调整方向。", len(brief.Shots))
	if used > 0 {
		note = fmt.Sprintf("已提交 %d 镜，其中 %d 镜已关联参考。请提示我可以展开查看或调整。", len(brief.Shots), used)
	}
	return guide, note
}
