//go:build shootdemo

package creativeagent

import (
	"regexp"
	"strings"

	"github.com/cloudwego/eino/schema"
)

func shotPromptFields(fields map[string]*schema.ParameterInfo) {
	fields["projection"] = &schema.ParameterInfo{Type: schema.String, Required: true, Desc: "MJ 首句，英文 220 字符内。站在指定机位写直接可见的朝向、近远遮挡、背景可见面和裁切边界。全身先保头脚留白。避免剧情与相机参数。"}
	fields["prompt"].Desc = "接在 projection 后的英文成图正文，620 字符内。主体、动作线、造型要点、光色。系统已加机位、焦距、倾斜、标准景别。只写裁切内可见内容，不写画幅、搭建、后期或画外支撑。"
	fields["camera"].Desc = "中文写从哪侧拍、相对距离、近远层次和边界，须与 projection 一致，最多120字。"
	fields["inspiration"].Desc = "110字内，写参考的可见动作关系、视角差别及本镜如何改编。无图写依据局限与替代设计。"
}

// Detect explicit camera instructions, not a subject's gaze, light direction
// or the location of a stunt. A jump above a skyline works from either side.
var (
	shotFromAbove   = regexp.MustCompile(`(?i)\b(?:high[- ]angle (?:shot|view|camera|photo|portrait|perspective)|(?:overhead|aerial|top[- ]down|bird['’]?s[- ]eye) (?:shot|view|camera|perspective|photo)|camera (?:looking|pointing|aimed|tilted) (?:straight )?down|(?:shot|viewed|photographed|seen) from (?:directly )?above)\b`)
	shotFromBelow   = regexp.MustCompile(`(?i)\b(?:low[- ]angle (?:shot|view|camera|photo|portrait|perspective)|worm['’]?s[- ]eye (?:shot|view|perspective)|camera (?:looking|pointing|aimed|tilted) (?:straight )?up|(?:shot|viewed|photographed|seen) from (?:directly )?below)\b`)
	shotTilted      = regexp.MustCompile(`(?i)\b(?:dutch (?:angle|tilt)|(?:canted|tilted|slanted) horizon)\b`)
	shotLevel       = regexp.MustCompile(`(?i)\b(?:level|horizontal|straight) horizon\b`)
	shotTight       = regexp.MustCompile(`(?i)\b(?:(?:waist|chest|shoulders?)[- ]up (?:shot|portrait|crop|framing|view)|(?:tight|extreme) close[- ]?up|(?:face|hand) fills (?:the )?frame)\b`)
	shotFullLength  = regexp.MustCompile(`(?i)\b(?:head[- ]to[- ]toe|full[- ](?:body|length) (?:portrait|view|shot|photograph)|both feet (?:fully )?(?:visible|in frame))\b`)
	shotSettings    = regexp.MustCompile(`(?i)https?:|www\.|\b\d{1,2}:\d{1,2}\b|--[a-z]|\b\d{1,3}\s?mm (?:lens|shot)\b`)
	shotEnglishWord = regexp.MustCompile(`[A-Za-z]{2,}`)
)

func checkShotPrompt(i int, s directionShot) error {
	if s.Viewpoint == "" || s.Tilt == "" || s.Focal == nil {
		return refuseTool("第 %d 镜请补全 viewpoint、tilt、focal_mm，未指定的由你设计。", i+1)
	}
	if !phrase(s.Projection, 220) || len(shotEnglishWord.FindAllString(s.Projection, 4)) < 4 {
		return refuseTool("第 %d 镜缺少有效 projection。请用英文短句写这个机位可见的朝向、前后遮挡和画面边界，限 220 字符。", i+1)
	}
	if !phrase(s.Prompt, 620) || len(shotEnglishWord.FindAllString(s.Prompt, 4)) < 4 {
		return refuseTool("第 %d 镜 prompt 只写可见主体、动作、造型与光色，用英文，限 620 字符。", i+1)
	}
	text := s.Projection + ". " + s.Prompt
	switch {
	case shotSettings.MatchString(text):
		return refuseTool("第 %d 镜请去掉链接、画幅、焦距和模型参数，只写可见画面。", i+1)
	case s.Viewpoint != "高机位" && shotFromAbove.MatchString(text), s.Viewpoint != "低机位" && shotFromBelow.MatchString(text):
		return refuseTool("第 %d 镜为%s，成图文字出现另一观察方向。按原机位重写可见面与遮挡，人物视线与相机方向分开。", i+1, s.Viewpoint)
	case s.Tilt == "保持水平" && shotTilted.MatchString(text), s.Tilt == "荷兰角" && shotLevel.MatchString(text):
		return refuseTool("第 %d 镜为%s，请统一地平线方向，不要把人物斜线写成相机旋转。", i+1, s.Tilt)
	case (strings.Contains(s.Framing, "全身") || strings.HasSuffix(s.Framing, "远景")) && shotTight.MatchString(text),
		(strings.HasPrefix(s.Framing, "半身") || strings.HasPrefix(s.Framing, "近景") || strings.Contains(s.Framing, "特写")) && shotFullLength.MatchString(text):
		return refuseTool("第 %d 镜要求%s，成图文字有冲突的裁切。重写画面上下边界，画外支撑只写在 practical。", i+1, s.Framing)
	}
	return nil
}
