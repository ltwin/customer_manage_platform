//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"unicode"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const directionTool = "propose_shots"

var aspects = []string{"2:3", "3:4", "4:5", "1:1", "3:2", "16:9", "9:16"}

type directionShot struct {
	Story   string `json:"story,omitempty"`
	Title   string `json:"title"`
	Mood    string `json:"mood"`
	Beat    string `json:"beat"`
	Framing string `json:"framing"`
	Aspect  string `json:"aspect"`
}
type directionBrief struct {
	Subject string          `json:"subject"`
	Shots   []directionShot `json:"shots"`
	Skip    bool            `json:"skip,omitempty"`
}
type proposeShots struct{}

func phrase(note string, n int) bool {
	return shortEvidence(note, n) && !strings.ContainsAny(note, "｜|<>") && !strings.Contains(note, "@[") && strings.IndexFunc(note, unicode.IsControl) < 0
}
func (d directionBrief) valid() bool {
	if !phrase(d.Subject, 240) || len(d.Shots) < 1 || len(d.Shots) > 8 {
		return false
	}
	for _, s := range d.Shots {
		if (s.Story != "" && !phrase(s.Story, 28)) || !phrase(s.Title, 32) || !phrase(s.Beat, 90) || !phrase(s.Mood, 42) || !phrase(s.Framing, 20) || !slices.Contains(aspects, s.Aspect) {
			return false
		}
	}
	return true
}
func (*proposeShots) Info(context.Context) (*schema.ToolInfo, error) {
	return &schema.ToolInfo{Name: directionTool, Desc: "角色造型已确认后，把拍摄方向交给创作者选择和修改。1–8 个正式镜头，非 A/B 候选。成功后停下等确认，本轮不搭景。", ParamsOneOf: schema.NewParamsOneOfByParams(map[string]*schema.ParameterInfo{
		"subject": {Type: schema.String, Required: true, Desc: "角色及已知场地、实物、限制，240 字以内。"},
		"shots": {Type: schema.Array, Required: true, ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
			"story":   {Type: schema.String, Desc: "连续镜填同一个短组名，独立作品省略"},
			"title":   {Type: schema.String, Required: true, Desc: "短镜名，32 字内"},
			"mood":    {Type: schema.String, Required: true, Desc: "风格与情绪，42 字内"},
			"beat":    {Type: schema.String, Required: true, Desc: "哪个瞬间、做什么，90 字内"},
			"framing": {Type: schema.String, Required: true, Desc: "景别，20 字内"},
			"aspect":  {Type: schema.String, Required: true, Enum: aspects},
		}}},
	})}, nil
}
func (*proposeShots) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	var d directionBrief
	if strictArguments(raw, &d) != nil || d.Skip || !d.valid() {
		return "", refuseTool("请给角色现场与 1–8 镜方向。每镜须有短镜名、风格情绪、景别、动作瞬间和画幅。")
	}
	return marshalToolResult(d)
}

// This is the human-visible message, never an assistant output, a stale
// direction cached by a tab, or a direction ID supplied by the model.
func parseDirection(text string) (directionBrief, bool) {
	lines := strings.Split(strings.TrimSpace(text), "\n")
	lines[0] = strings.Replace(lines[0], "确认分镜方向，现在请执行白模试摆并给我看候选图 · ", "确认分镜方向 · ", 1)
	if len(lines) < 3 || len(lines) > 10 || (lines[0] != "确认分镜方向 · 独立审片" && lines[0] != "确认分镜方向 · 跳过审片") {
		return directionBrief{}, false
	}
	d := directionBrief{Subject: lines[1], Skip: strings.HasSuffix(lines[0], "跳过审片")}
	for i, line := range lines[2:] {
		f := strings.Split(line, "｜")
		if len(f) != 7 || f[0] != fmt.Sprintf("%02d", i+1) {
			return directionBrief{}, false
		}
		if f[1] == "独立" {
			f[1] = ""
		}
		d.Shots = append(d.Shots, directionShot{Story: f[1], Title: f[2], Mood: f[3], Framing: f[4], Aspect: f[5], Beat: f[6]})
	}
	return d, d.valid()
}
func confirmedDirection(ctx context.Context, tx store.TxAccountScope, run string) (directionBrief, error) {
	var raw []byte
	err := tx.QueryRow(ctx, "creative_agent_messages", "body", "role='user' AND id IN (SELECT trigger_message_id FROM creative_agent_runs WHERE account_id=$1 AND id=$2)", run).Scan(&raw)
	if err != nil {
		return directionBrief{}, err
	}
	var msg struct{ Blocks []struct{ Type, Text string } }
	if err = json.Unmarshal(raw, &msg); err != nil {
		return directionBrief{}, err
	}
	for _, b := range msg.Blocks {
		if b.Type == "text" {
			if d, ok := parseDirection(b.Text); ok {
				return d, nil
			}
		}
	}
	return directionBrief{}, refuseTool("尚未收到创作者确认的逐镜方向。已有画布卡请用 propose_shots，停下等人确认。若已发卡就提醒点确认，不自行填写确认。")
}
func (d directionBrief) matches(raw string) error {
	var design struct {
		Shots []struct{ Camera struct{ Aspect string } }
	}
	if json.Unmarshal([]byte(raw), &design) != nil || len(design.Shots) != len(d.Shots) {
		return refuseTool("确认了 %d 镜。请保持正式镜数，把同镜候选放到 alternatives。", len(d.Shots))
	}
	for i, s := range d.Shots {
		if design.Shots[i].Camera.Aspect != s.Aspect {
			return refuseTool("第 %d 镜已确认画幅 %s，请对齐。", i+1, s.Aspect)
		}
	}
	return nil
}
