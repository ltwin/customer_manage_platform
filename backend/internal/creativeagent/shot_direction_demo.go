//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const directionTool = "propose_shots"

var aspects = []string{"2:3", "3:4", "4:5", "1:1", "3:2", "16:9", "9:16", "21:9"}

type directionShot struct {
	shotLens
	shotResearch
	Plate      string `json:"plate,omitempty"`
	Camera     string `json:"camera,omitempty"`
	Light      string `json:"light,omitempty"`
	Practical  string `json:"practical,omitempty"`
	Post       string `json:"post,omitempty"`
	Prompt     string `json:"prompt,omitempty"`
	Projection string `json:"projection,omitempty"`
	ID         string `json:"id,omitempty"`
	Method     string `json:"method,omitempty"`
	Story      string `json:"story,omitempty"`
	Title      string `json:"title"`
	Mood       string `json:"mood"`
	Beat       string `json:"beat"`
	Framing    string `json:"framing"`
	Aspect     string `json:"aspect"`
}
type directionBrief struct {
	Character string          `json:"character_revision,omitempty"`
	Source    string          `json:"source,omitempty"`
	Subject   string          `json:"subject"`
	Shots     []directionShot `json:"shots"`
	Skip      bool            `json:"skip,omitempty"`
}
type proposeShots struct{ h *runtimeHandler }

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
func (t *proposeShots) Info(context.Context) (*schema.ToolInfo, error) {
	fields := map[string]*schema.ParameterInfo{
		"subject": {Type: schema.String, Required: true, Desc: "角色及已知场地、实物、限制，240 字以内。"},
		"shots": {Type: schema.Array, Required: true, ElemInfo: &schema.ParameterInfo{Type: schema.Object, SubParams: map[string]*schema.ParameterInfo{
			"story":   {Type: schema.String, Desc: "连续镜填同一个短组名，独立作品省略"},
			"title":   {Type: schema.String, Required: true, Desc: "短镜名，不含序号，32 字内"},
			"mood":    {Type: schema.String, Required: true, Desc: "风格与情绪，42 字内"},
			"beat":    {Type: schema.String, Required: true, Desc: "哪个瞬间、做什么，90 字内"},
			"framing": {Type: schema.String, Required: true, Desc: "景别，20 字内"},
			"aspect":  {Type: schema.String, Required: true, Enum: aspects},
		}}},
	}
	if referenceStudio {
		addLensFields(fields["shots"].ElemInfo.SubParams, true)
		addResearchFields(fields["shots"].ElemInfo.SubParams)
		if t.h != nil && t.h.service != nil && t.h.allowed(presentResultsTool) {
			fields["shots"].ElemInfo.SubParams["pick_numbers"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Integer}, Desc: "收到我选择了以下搜索结果及图片引用后，basis=provided，本镜 pick_numbers 填实际借用的图片序号，从 1 起。按来信顺序，不能填搜索页原编号或 selection_ids。若有参考范围，指定图必须且仅用于对应镜，整组通用按需选，无合用图用 no_match 且不填图号。"}
		}
		if t.h != nil && t.h.service != nil && len(t.h.service.social) > 0 {
			fields["shots"].ElemInfo.SubParams["selection_numbers"] = &schema.ParameterInfo{Type: schema.Array, ElemInfo: &schema.ParameterInfo{Type: schema.Integer}, Desc: "与 selection_ids 同序，本镜每组实际采用的原图编号（如 [11,14,3]），整组适用填 0。按镜挑图，不要把别镜依据列到这镜。"}
		}
		for name, hint := range map[string]string{"camera": "光圈、机位方向和退距建议。焦距、机位高度、荷兰角由专用字段提供，不重复", "light": "光调、相对灯位与补光", "practical": "现场要拍什么", "post": "后期分工，实拍写无需合成", "prompt": "独立英文文生图提示，描述造型、动作、景别、环境和光色，系统补焦距、机位高度、倾斜，正文不重复、不含参数，不超过 900 字符"} {
			fields["shots"].ElemInfo.SubParams[name] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: hint}
		}
		if intentStudio {
			shotPromptFields(fields["shots"].ElemInfo.SubParams)
		}
		fields["shots"].ElemInfo.SubParams["plate"] = &schema.ParameterInfo{Type: schema.String, Required: true, Enum: []string{"现场成片", "保留实景", "人物底片"}, Desc: "实拍=现场成片，半合成=现场人物和环境都保留只补局部，填保留实景。全合成=现场拍人并替换环境，填人物底片。三者都必须拍真人。"}
		fields["character_revision"] = &schema.ParameterInfo{Type: schema.String, Desc: "具名角色必填画布角色卡的 content_revision_id，非图片 ID"}
	}
	return &schema.ToolInfo{Name: directionTool, Desc: "逐镜提案。核对画布角色卡，按已确认的制作方式逐镜设计。提交后等人选择，不试摆、不出图。", ParamsOneOf: schema.NewParamsOneOfByParams(fields)}, nil
}
func (t *proposeShots) InvokableRun(ctx context.Context, raw string, _ ...tool.Option) (string, error) {
	var d directionBrief
	if strictArguments(raw, &d) != nil || d.Skip || !d.valid() {
		return "", refuseTool("请给角色现场与 1–8 镜方向。每镜须有短镜名、风格情绪、景别、动作瞬间和画幅。")
	}
	if referenceStudio {
		err := t.h.scope.WithTxScope(ctx, func(tx store.TxAccountScope) error { return t.bindDirections(ctx, tx, &d) })
		if err != nil {
			return "", err
		}
		if err = t.h.resolveResearch(ctx, d.Shots); err != nil {
			return "", err
		}
	}
	return marshalToolResult(d)
}

func (t *proposeShots) bindDirections(ctx context.Context, tx store.TxAccountScope, d *directionBrief) error {
	q, source, err := approvedMethods(ctx, tx, t.h.held.ConversationID)
	if err != nil {
		return err
	}
	if len(q.Rows) != len(d.Shots) {
		return refuseTool("请核对镜数")
	}
	if t.h.requiresCharacter() || d.Character != "" {
		present, e := tx.Exists(ctx, "creative_nodes", "canvas_id=(SELECT canvas_id FROM creative_agent_conversations WHERE account_id=$1 AND id=$2) AND type_key='core.character' AND content_revision_id=$3", t.h.held.ConversationID, d.Character)
		if e != nil {
			return e
		}
		if !present || availableCard(ctx, tx, d.Character) != nil {
			return refuseTool("请用 read_canvas 找到已确认的角色卡修订，填 character_revision。缺卡请先完成造型。")
		}
	}
	if err := bindPickerSources(ctx, tx, t.h.held.ConversationID, q, d.Shots); err != nil {
		return err
	}
	d.Source = source
	for i, row := range q.Rows {
		s := d.Shots[i]
		if err := row.check(i, s); err != nil {
			return err
		}
		if want := plateFor(row.Value); want != s.Plate {
			return refuseTool("第 %d 镜已确认 %s，plate 应为%s。核对真人拍法和后期。", i+1, row.Value, want)
		}
		if !phrase(s.Camera, 120) || !phrase(s.Light, 120) || !phrase(s.Practical, 160) || !phrase(s.Post, 160) || !phrase(s.Prompt, 1024) {
			return refuseTool("每镜需简短机位、灯光、现场、后期和单行英文提示词")
		}
		if intentStudio {
			if err := checkShotPrompt(i, s); err != nil {
				return err
			}
		}
		d.Shots[i].ID = row.ID
		d.Shots[i].Method = row.Value
	}
	return nil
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
		if (len(f) != 7 && len(f) != 8 && (!intentStudio || len(f) != 9)) || f[0] != fmt.Sprintf("%02d", i+1) {
			return directionBrief{}, false
		}
		if f[1] == "独立" {
			f[1] = ""
		}
		var lens shotLens
		if len(f) >= 8 && (len(f) == 8 || f[7] != "") {
			spec, ok := parseShotSpec(strings.Split(f[7], " · "))
			if !ok || spec.Framing != "" || spec.Aspect != "" {
				return directionBrief{}, false
			}
			lens = spec.shotLens
		}
		var refs shotResearch
		var method string
		if len(f) == 9 {
			m, imgs, has := strings.Cut(f[8], " · 图 ")
			if !slices.Contains(productionOptions, m) {
				return directionBrief{}, false
			}
			method = m
			if has {
				for _, v := range strings.Split(imgs, "、") {
					n, err := strconv.Atoi(v)
					if err != nil || n < 1 || n > 8 || slices.Contains(refs.PickNumbers, n) {
						return directionBrief{}, false
					}
					refs.PickNumbers = append(refs.PickNumbers, n)
				}
			}
		}
		d.Shots = append(d.Shots, directionShot{shotLens: lens, shotResearch: refs, Method: method, Story: f[1], Title: f[2], Mood: f[3], Framing: f[4], Aspect: f[5], Beat: f[6]})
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
		Shots []struct {
			Camera struct {
				Aspect   string
				MM, Roll float64
				At, To   []float64
			}
		}
	}
	if json.Unmarshal([]byte(raw), &design) != nil || len(design.Shots) != len(d.Shots) {
		return refuseTool("确认了 %d 镜。请保持正式镜数，把同镜候选放到 alternatives。", len(d.Shots))
	}
	for i, s := range d.Shots {
		cam := design.Shots[i].Camera
		if s.Focal != nil && cam.MM != float64(*s.Focal) {
			return refuseTool("第 %d 镜已确认 %dmm，请对齐 camera.mm。", i+1, *s.Focal)
		}
		if (s.Tilt == "保持水平" && cam.Roll != 0) || (s.Tilt == "荷兰角" && cam.Roll == 0) {
			return refuseTool("第 %d 镜已确认%s，请对齐 camera.roll。", i+1, s.Tilt)
		}
		if len(cam.At) == 3 && len(cam.To) == 3 && ((s.Viewpoint == "高机位" && cam.At[1] <= cam.To[1]) || (s.Viewpoint == "低机位" && cam.At[1] >= cam.To[1])) {
			return refuseTool("第 %d 镜已确认%s，请核对相机高度和目标点。", i+1, s.Viewpoint)
		}
		if cam.Aspect != s.Aspect {
			return refuseTool("第 %d 镜已确认画幅 %s，请对齐。", i+1, s.Aspect)
		}
	}
	return nil
}
