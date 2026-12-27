//go:build shootdemo

package creativeagent

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/cloudwego/eino/schema"
)

var (
	shotHeights = []string{"高机位", "中机位", "低机位"}
	shotTilts   = []string{"保持水平", "荷兰角"}
	shotSizes   = []string{"大远景", "远景", "大景全身", "全身", "中景", "半身", "近景", "特写", "大特写"}
)

type shotLens struct {
	Focal     *int   `json:"focal_mm,omitempty"`
	Viewpoint string `json:"viewpoint,omitempty"`
	Tilt      string `json:"tilt,omitempty"`
}

type shotSpec struct {
	shotLens
	Aspect  string `json:"aspect,omitempty"`
	Framing string `json:"framing,omitempty"`
}

func addLensFields(fields map[string]*schema.ParameterInfo, proposal bool) {
	fields["focal_mm"] = &schema.ParameterInfo{Type: schema.Integer, Required: proposal, Desc: "全画幅等效焦距，8–800 的整数，单位 mm"}
	fields["viewpoint"] = &schema.ParameterInfo{Type: schema.String, Required: proposal, Enum: shotHeights, Desc: "机位高度"}
	fields["tilt"] = &schema.ParameterInfo{Type: schema.String, Required: proposal, Enum: shotTilts, Desc: "水平线是否倾斜，保持水平表示不要荷兰角"}
	if !proposal {
		fields["aspect"] = &schema.ParameterInfo{Type: schema.String, Enum: aspects, Desc: "画面长宽比"}
		fields["framing"] = &schema.ParameterInfo{Type: schema.String, Enum: shotSizes, Desc: "景别"}
	}
}

func (s shotLens) valid() bool {
	return (s.Focal == nil || *s.Focal >= 8 && *s.Focal <= 800) && (s.Viewpoint == "" || slices.Contains(shotHeights, s.Viewpoint)) && (s.Tilt == "" || slices.Contains(shotTilts, s.Tilt))
}

func (s shotSpec) label() string {
	var parts []string
	if s.Focal != nil {
		parts = append(parts, fmt.Sprintf("%dmm", *s.Focal))
	}
	for _, v := range []string{s.Aspect, s.Viewpoint, s.Framing, s.Tilt} {
		if v != "" {
			parts = append(parts, v)
		}
	}
	return strings.Join(parts, " · ")
}

// Only the fields in the submitted receipt are binding. An empty receipt
// clears even the values that were prefilled from the earlier conversation.
func parseShotSpec(tokens []string) (shotSpec, bool) {
	var s shotSpec
	for _, v := range tokens {
		switch {
		case slices.Contains(aspects, v):
			s.Aspect = v
		case slices.Contains(shotHeights, v):
			s.Viewpoint = v
		case slices.Contains(shotSizes, v):
			s.Framing = v
		case slices.Contains(shotTilts, v):
			s.Tilt = v
		case strings.HasSuffix(v, "mm"):
			n, err := strconv.Atoi(strings.TrimSuffix(v, "mm"))
			if err != nil {
				return s, false
			}
			s.Focal = &n
		default:
			return s, false
		}
	}
	return s, s.valid() && s.label() == strings.Join(tokens, " · ")
}

func (s shotSpec) validFor(kind string) bool {
	if kind != "production" {
		return s == (shotSpec{})
	}
	return s.valid() && (s.Aspect == "" || slices.Contains(aspects, s.Aspect)) && (s.Framing == "" || slices.Contains(shotSizes, s.Framing))
}

func (s shotSpec) check(i int, p directionShot) error {
	if !p.valid() {
		return refuseTool("第 %d 镜请检查焦距、机位高度和荷兰角。", i+1)
	}
	if (s.Focal != nil && (p.Focal == nil || *s.Focal != *p.Focal)) ||
		(s.Aspect != "" && s.Aspect != p.Aspect) || (s.Framing != "" && s.Framing != p.Framing) ||
		(s.Viewpoint != "" && s.Viewpoint != p.Viewpoint) || (s.Tilt != "" && s.Tilt != p.Tilt) {
		return refuseTool("第 %d 镜已指定 %s，请逐项沿用原值，调整机位说明和提示词。现场不能满足时先说明冲突，等创作者修改。", i+1, s.label())
	}
	return nil
}
