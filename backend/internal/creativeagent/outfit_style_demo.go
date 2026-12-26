//go:build shootdemo

package creativeagent

import (
	"regexp"
	"strings"
)

// Offer receipts also carry these blocks so switching the local draft and
// creating it use exactly the same palette, including after a page reload.
var outfitArt = map[string]string{
	"cel":       "设定图画风：2D 赛璐璐\n保留原作的头身节奏与五官图形，干净描线，发束分块和片状高光。皮肤与衣料以清晰硬边分层平涂，金属用简洁亮面，明暗块面统一。",
	"cg":        "设定图画风：半写实 CG\n保留角色辨识度，以自然的人体结构、立体五官、细腻皮肤透光和层次发束塑造体积。表现织物厚度、细密纹理、重力褶皱和金属粗糙度，柔和环境反射与连续明暗渐变，轮廓由材质和光线形成。",
	"realistic": "设定图画风：写实摄影\n真人模特自然比例，真实五官骨点、皮肤纹理、分缕发丝与妆面。按实际剪裁表现布料缝线、自然垂坠与道具金属反光，棚拍柔光，高景深，保留镜头中的自然边缘。",
}

var styleTerms = map[string]*regexp.Regexp{
	"cel":       regexp.MustCompile(`(?i)赛璐璐|赛露露|cel[ -]?shad|二次元比例|卡通描边|硬边平涂|动漫平涂`),
	"cg":        regexp.MustCompile(`(?i)半写实|半寫實|semi[ -]?real|3d\s*渲染|cg\s*渲染`),
	"realistic": regexp.MustCompile(`(?i)真人摄影|写实摄影|照片级|真人实拍|photo[ -]?real`),
}

func outfitDirection(body, style string) (string, error) {
	if outfitArt[style] == "" {
		style = "cg"
	}
	for _, term := range styleTerms {
		if term.MatchString(body) || strings.Contains(body, "设定图画风") {
			return "", refuseTool("请保留造型事实与三视图要求，删除正文中画风、上色和渲染方式，工具统一按目标画风处理。")
		}
	}
	return outfitArt[style] + "\n只继承参考图中可辨认的身份、衣装结构与固有色。按以上画风重建材质和光照。\n" + body, nil
}

func ValidOutfitPrompt(text string) bool {
	line, body, ok := strings.Cut(text, "\n")
	if !ok || strings.TrimSpace(body) == "" || strings.Contains(body, "设定图画风") {
		return false
	}
	for key, art := range outfitArt {
		if !strings.HasPrefix(art, line+"\n") {
			continue
		}
		for k, pattern := range styleTerms {
			if k != key && pattern.MatchString(body) {
				return false
			}
		}
		return true
	}
	return false
}
