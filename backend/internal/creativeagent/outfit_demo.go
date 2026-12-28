//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"strings"
	"unicode/utf8"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
)

var outfitStudio, photographer bool

func EnablePhotographer(allowFakeIP bool) {
	EnableOutfitStudio(allowFakeIP)
	photographer = true
	sheetDir = "var/v23/contact"
}

func EnableOutfitStudio(allowFakeIP bool) {
	outfitStudio = true
	sheetDir = "var/v22/contact"
	EnableResearchStudio(allowFakeIP)
	enableOutfitInspection()
	extensionCurrentInputsOnly = func(s *creativeskill.Snapshot) bool {
		return s.Origin == "platform" && s.Manifest.Metadata["allowed-tools"] == reviewSheetTool
	}
}

type OutfitStudy struct {
	Subject    string `json:"subject,omitempty"`
	Supplement string `json:"supplement,omitempty"`
	Entire     bool   `json:"turnaround,omitempty"`
}

func outfitFields(params map[string]*schema.ParameterInfo) {
	params["subject"] = &schema.ParameterInfo{Type: schema.String, Desc: "character 必填。仅作品、角色名与目标服装版本。"}
	params["supplement"] = &schema.ParameterInfo{Type: schema.String, Desc: "character 写补查侧后或遮挡的结果，缺少视角要说明。"}
	params["turnaround"] = &schema.ParameterInfo{Type: schema.Boolean, Desc: "仅当单张完整同图正侧背都清楚才为 true。"}
	params["items"].Desc = "同版互补 1–4 张。角色主图须用单图全幅预览编号。补搜缺口后再推荐，转载和裁剪不算新视角。"
}
func shortEvidence(s string, n int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= n
}
func (h *runtimeHandler) checkStudy(ctx context.Context, a selectionArgs) error {
	if !outfitStudio || a.Purpose != "character" {
		if a.OutfitStudy != (OutfitStudy{}) {
			return refuseTool("只给造型组填写角色资料。")
		}
		return nil
	}
	if !shortEvidence(a.Subject, 90) || utf8.RuneCountInString(a.Supplement) > 150 {
		return refuseTool("subject 必须写作品、角色和版本（90 字内），补查说明最多 150 字。")
	}
	if a.Entire {
		return nil
	}
	if !shortEvidence(a.Supplement, 150) {
		return refuseTool("请先补搜侧后或被遮挡区域，supplement 说明补搜结果和仍需推演的细节。")
	}
	// Require a second distinct search, even if its hits do not help. An
	// unavailable provider must not turn a single view into a complete sheet.
	terms := map[string]bool{}
	for _, toolName := range []string{searchImagesTool, searchSocialTool} {
		_, _, err := h.priorCalls(ctx, toolStepFrom(ctx), toolName, func(raw json.RawMessage) bool {
			var q struct {
				Query string `json:"query"`
			}
			if json.Unmarshal(raw, &q) == nil && strings.TrimSpace(q.Query) != "" {
				terms[searchKey(q.Query)] = true
			}
			return false
		})
		if err != nil {
			return err
		}
	}
	if len(terms) == 1 {
		return refuseTool("只有一轮图片检索。请换词或来源定向补搜其他角度，实际预览后再选择。补搜无新信息时保留已有依据。")
	}
	return nil
}
