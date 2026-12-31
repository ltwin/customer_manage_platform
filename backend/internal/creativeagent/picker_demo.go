//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/cloudwego/eino/schema"
	"github.com/samson/customer-manage-platform/backend/internal/platform/socialsearch"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	onlineChoice  = "视觉调研 · 允许小红书公开搜图与看图，先交我选图"
	mixedChoice   = "视觉调研 · 允许小红书和 Pinterest 公开搜图与看图，先交我选图"
	pinChoice     = "视觉调研 · 允许 Pinterest 公开搜图与看图，先交我选图"
	manualChoice  = "视觉调研 · 只列待搜词，我自己挑图"
	offlineChoice = "视觉调研 · 本次离线"
	skipResearch  = "本次跳过视觉调研，使用现有资料继续规划"
)

var inspirationStudio, intentStudio, artStudio bool

func EnableInspiration(fakeIP bool, version string) {
	inspirationStudio = true
	tracking := version == "v40" || version == "v41" || version == "v42"
	meter := version == "v37" || version == "v38" || version == "v39" || tracking
	artStudio = version == "v32" || version == "v33" || version == "v34" || version == "v35" || version == "v36" || meter
	intentStudio = version == "v31" || artStudio
	extensionOmitRecall = func(h *runtimeHandler, messages []*schema.Message) bool {
		return socialAfterChoice(h) && usedRecallWindow(messages)
	}
	enableSocialVersion(fakeIP, "var/"+version+"/contact")
	enablePickerTools()
	if version == "v34" || version == "v35" || version == "v36" || meter {
		registerStudioTools(version == "v36" || meter, meter, tracking, version == "v42")
	}
}

func EnablePickerStudio(fakeIP bool) {
	enableSocialVersion(fakeIP, "var/v28/contact")
	enablePickerTools()
}

func splitResearchChoice(lines []string) ([]string, string) {
	if len(lines) < 4 {
		return lines, ""
	}
	mode := lines[len(lines)-2]
	if mode != onlineChoice && mode != offlineChoice && mode != mixedChoice && mode != pinChoice && (!intentStudio || mode != manualChoice) {
		return lines, ""
	}
	out := append([]string(nil), lines[:len(lines)-2]...)
	return append(out, lines[len(lines)-1]), mode
}

func permitsSocial(mode, platform string) bool {
	switch platform {
	case socialsearch.XHS:
		return mode == onlineChoice || mode == mixedChoice
	case socialsearch.Pinterest:
		return mode == pinChoice || mode == mixedChoice
	default:
		return false
	}
}
func pickerAdmission(ctx context.Context, tx store.TxAccountScope, h *runtimeHandler, name, args string) error {
	if err := socialAdmission(ctx, tx, h, name, args); err != nil {
		return err
	}
	if !socialAfterChoice(h) || (name != directionTool && name != searchSocialTool && name != presentResultsTool && name != searchWebTool && name != searchImagesTool && name != readWebpageTool) {
		return nil
	}
	q, _, err := approvedMethods(ctx, tx, h.held.ConversationID)
	// An independent character lookup has no production offer. The photo
	// planning selection grants no additional web-provider permission.
	if name == presentResultsTool && err == nil {
		var invitation struct {
			searchPlan
			Channels []string `json:"channels"`
			Platform string   `json:"channel_platform"`
		}
		if json.Unmarshal([]byte(args), &invitation) == nil {
			for _, t := range invitation.Topics {
				if q.researchMode != manualChoice && !permitsSocial(q.researchMode, t.Platform) {
					return refuseTool("请使用调研卡授权的平台。")
				}
			}
		}
		if len(invitation.Channels) > 0 {
			if invitation.Platform == "" {
				invitation.Platform = socialsearch.XHS
				if h.service.social[invitation.Platform] == nil {
					invitation.Platform = socialsearch.Pinterest
				}
			}
			if q.researchMode != manualChoice && !permitsSocial(q.researchMode, invitation.Platform) {
				return refuseTool("仅为本次获准的平台提供待搜词。")
			}
		}
	}
	if name != directionTool && name != searchSocialTool && name != presentResultsTool && (err != nil || (q.researchMode != offlineChoice && q.researchMode != manualChoice)) {
		return nil
	}
	if err != nil {
		return err
	}
	if q.researchMode == "" {
		return refuseTool("请重新发制作方式选择单，确认本次是否联网。")
	}
	if q.researchMode == manualChoice && name != presentResultsTool && name != directionTool {
		return refuseTool("只给待搜方向，交由创作者自行点搜。")
	}
	if q.researchMode == offlineChoice {
		if name != directionTool {
			return refuseTool("本次已选择离线，不要联网。")
		}
		return nil
	}
	if intentStudio && name == searchSocialTool {
		if stringArgument(args, "cursor") != "" {
			return refuseTool("每词只取一页，创作者可继续浏览。")
		}

	}
	if name == searchSocialTool && !permitsSocial(q.researchMode, stringArgument(args, "platform")) {
		return refuseTool("本次选择单未授权该平台，请使用已选择的平台。")
	}
	// Only a later human turn in this conversation can release this offer.
	// A model claiming offline or inventing a search id cannot approve its own plan.
	body, err := pickerResponse(ctx, tx, h.held.ConversationID, q)
	if err != nil {
		return err
	}
	return guardPickerMessage(body, name)
}

func pickerResponse(ctx context.Context, tx store.TxAccountScope, conversation string, q choiceSheet) ([]byte, error) {
	var body []byte
	err := tx.QueryRow(ctx, "creative_agent_messages", "body", "id=(SELECT id FROM creative_agent_messages WHERE account_id=$1 AND conversation_id=$2 AND role='user' AND status='complete' AND ordinal>$3 AND (body::text LIKE '%我选择了以下搜索结果%' OR body::text LIKE '%本次跳过视觉调研，使用现有资料继续规划%') ORDER BY ordinal DESC LIMIT 1)", conversation, q.answerOrdinal).Scan(&body)
	if errors.Is(err, store.ErrNoRows) {
		body = []byte("{}")
	} else if err != nil {
		return nil, err
	}
	return body, nil
}

func guardPickerMessage(body []byte, name string) error {
	var m struct {
		Blocks []struct {
			Type, Text string
			Ref        string `json:"ref_id"`
		}
	}
	if err := json.Unmarshal(body, &m); err != nil {
		return err
	}
	var skip, receipt, ref bool
	for _, b := range m.Blocks {
		if b.Type == "text" {
			line, _, _ := strings.Cut(strings.TrimSpace(b.Text), "\n")
			skip = skip || line == skipResearch
			receipt = receipt || line == "我选择了以下搜索结果"
		}
		if b.Type == "content_ref" && b.Ref != "" {
			ref = true
		}
	}
	if skip || receipt && ref {
		if name == searchSocialTool || name == presentResultsTool {
			return refuseTool("已收到选图或跳过指示，按此继续，无需再次检索。")
		}
		return nil
	}
	if name == directionTool {
		return refuseTool("已确认先调研。用 search_social 搜图、preview_web_images 看图、select_references 推荐，调用 present_search_results 后等待本人选择，禁止直接提案。")
	}
	return nil
}

func bindPickerSources(ctx context.Context, tx store.TxAccountScope, conversation string, q choiceSheet, shots []directionShot) error {
	var refs []string
	var receipt string
	var scopes pickerScopes
	if q.researchMode == onlineChoice || q.researchMode == mixedChoice || q.researchMode == pinChoice || q.researchMode == manualChoice {
		body, err := pickerResponse(ctx, tx, conversation, q)
		if err != nil {
			return err
		}
		if err = guardPickerMessage(body, directionTool); err != nil {
			return err
		}
		var m struct{ Blocks []Block }
		if err = json.Unmarshal(body, &m); err != nil {
			return err
		}
		for _, b := range m.Blocks {
			if b.Type == "text" && strings.HasPrefix(strings.TrimSpace(b.Text), "我选择了以下搜索结果") {
				receipt = strings.TrimSpace(b.Text)
			}
			if b.Type == "content_ref" {
				ok, e := tx.Exists(ctx, "creative_nodes", "content_revision_id=$2 AND type_key='core.image' AND canvas_id=(SELECT canvas_id FROM creative_agent_conversations WHERE account_id=$1 AND id=$3)", b.RefID, conversation)
				if e != nil {
					return e
				}
				if !ok {
					return refuseTool("所选图片已从画布删除或替换，请创作者重新选择。")
				}
				refs = append(refs, b.RefID)
			}
		}
		if intentStudio {
			scopes, err = readPickerScopes(receipt, len(refs), len(shots))
			if err != nil {
				return err
			}
		}
	}
	for i := range shots {
		s := &shots[i]
		if len(s.PickRevisions) > 0 {
			return refuseTool("勿填 pick_revisions，系统核对画布引用。")
		}
		if scopes != nil {
			if err := scopes.check(i+1, *s); err != nil {
				return err
			}
		} else if len(refs) > 0 && (len(s.PickNumbers) == 0 || s.Basis != "provided") {
			return refuseTool("已选画布参考，每镜用 basis=provided、pick_numbers 填来信的图片序号，省略 selection_ids。")
		}
		seen := map[int]bool{}
		for _, n := range s.PickNumbers {
			if n < 1 || n > len(refs) || seen[n] {
				return refuseTool("请核对选图来信的图片序号，不要用检索批次编号。")
			}
			seen[n] = true
			s.PickRevisions = append(s.PickRevisions, refs[n-1])
		}
	}
	return nil
}
