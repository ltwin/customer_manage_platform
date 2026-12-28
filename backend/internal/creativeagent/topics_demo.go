//go:build shootdemo

package creativeagent

import (
	"context"
	"slices"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
)

type topicGroup struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}
type searchTopic struct {
	ID       string   `json:"id"`
	Groups   []string `json:"groups"`
	Query    string   `json:"query"`
	Platform string   `json:"platform"`
	Purpose  string   `json:"purpose"`
	Search   string   `json:"search_id,omitempty"`
}
type searchPlan struct {
	Groups []topicGroup  `json:"groups,omitempty"`
	Topics []searchTopic `json:"topics,omitempty"`
}

func topicParams(platforms []string) *schema.ParamsOneOf {
	strings := func() *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.String}}
	}
	text := func() *schema.ParameterInfo { return &schema.ParameterInfo{Type: schema.String, Required: true} }
	objects := func(desc string, fields map[string]*schema.ParameterInfo) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Array, Desc: desc, ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: fields}}
	}
	return schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"title":  {Type: schema.String, Desc: "48 字内"},
		"groups": objects("分组，沿用稳定 id，label 为简短名称。可有共用组", map[string]*schema.ParameterInfo{"id": text(), "label": text()}),
		"topics": objects("列出已搜和待搜频道。groups 填组 id 列表，purpose 说明观察点。按平台与短词关联已搜页，无需填写 search_id。", map[string]*schema.ParameterInfo{
			"id": text(), "groups": strings(), "query": text(), "purpose": text(), "platform": {Type: schema.String, Enum: platforms, Required: true}, "search_id": {Type: schema.String},
		}),
		"channels": strings(), "channel_platform": {Type: schema.String, Enum: platforms},
	})
}
func (p searchPlan) validate(available []string) error {
	if len(p.Groups) > 16 || len(p.Topics) > 40 || (len(p.Groups) == 0) != (len(p.Topics) == 0) {
		return refuseTool("请同时给出 groups 和 topics，最多 16 组 40 个方向。")
	}
	groups, ids, keys := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, g := range p.Groups {
		if !phrase(g.ID, 32) || !phrase(g.Label, 32) || groups[g.ID] {
			return refuseTool("请给每组唯一短 ID 和名称。")
		}
		groups[g.ID] = true
	}
	for i, t := range p.Topics {
		q, e := (socialsearch.Request{Platform: t.Platform, Query: t.Query}).Normalize()
		if e != nil || !phrase(q.Query, 64) || !phrase(t.Purpose, 80) || !phrase(t.ID, 32) || ids[t.ID] || !slices.Contains(available, t.Platform) || len(t.Groups) == 0 || len(t.Groups) > len(groups) {
			return refuseTool("频道需要唯一 ID、可用平台、公开短词、观察点和所属组。")
		}
		key := t.Platform + "/" + q.Query
		if keys[key] {
			return refuseTool("同词只列一条，用 groups 关联多个用途。")
		}
		keys[key], ids[t.ID] = true, true
		for j, g := range t.Groups {
			if !groups[g] || slices.Contains(t.Groups[:j], g) {
				return refuseTool("请核对频道的组 ID。")
			}
		}
		p.Topics[i].Query = q.Query
	}
	return nil
}
func (p searchPlan) bind(ctx context.Context, h *runtimeHandler) error {
	if err := p.validate(h.service.SocialPlatforms()); err != nil {
		return err
	}
	for _, t := range p.Topics {
		if t.Search == "" {
			continue
		}
		var prev socialAnswer
		if h.studyRecord(ctx, t.Search, searchSocialTool, &prev) != nil || prev.Platform != t.Platform || prev.Query != t.Query {
			return refuseTool("已有结果须与本对话的平台及关键词一致。")
		}
	}
	return nil
}
