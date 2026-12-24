package creativeagent

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/cloudwego/eino/components/tool"
	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const shareBrushTool = "share_brush"

// A hand-drawing suggestion is a value in a conversation, not a paint job.
// The active image editor is determined by the frozen submission.
type sharedBrush struct {
	Name        string                     `json:"name"`
	Brush       creativeimagedoc.BrushHint `json:"brush"`
	Approximate bool                       `json:"approximate,omitempty"`
}

type brushShareTool struct{}

func (brushShareTool) Info(context.Context) (*schema.ToolInfo, error) {
	settings := imageFields{
		"size":      {Type: schema.Integer, Desc: "全宽 1–5000 px"},
		"preset":    imageObject(imageFields{"id": imageChoices("round-soft round-hard"), "version": {Type: schema.Integer, Desc: "默认用 2，允许沿用 1"}}, "id", "version"),
		"aspect":    {Type: schema.Number, Desc: "短轴/长轴，大于 0，至多 1"},
		"angle_deg": {Type: schema.Number, Desc: "顺时针角度"},
	}
	settings.add(schema.Integer, "hardness flow opacity spacing smoothing")
	settings.add(schema.Boolean, "follow pressureSize pressureOpacity")
	tip := imageObject(settings, "size")
	tip.Desc = "手绘设置。默认硬圆笔 v2。硬度、流量、不透明度均为整数百分比，默认 100，间距默认 25，平滑默认 0，压感默认关"
	dynamics := imageFields{}
	dynamics.add(schema.Number, "start_px end_px min_width_px")
	brushes := imageList(imageObject(imageFields{
		"name":        {Type: schema.String, Desc: "便于识别的短名称，1–48 字"},
		"tool":        imageChoices("brush erase"),
		"settings":    tip,
		"dynamics":    imageObject(dynamics),
		"color":       {Type: schema.String, Desc: "可选固定色 #RRGGBB，橡皮不带色"},
		"approximate": {Type: schema.Boolean, Desc: "根据程序效果或像素近似配笔时设为 true"},
	}, "name", "settings"))
	brushes.Required = true
	brushes.Desc = "供接手的 1–8 支画笔或橡皮，默认 brush。起收长度 0–10000 px，最细不超过全宽"
	return &schema.ToolInfo{Name: shareBrushTool, Desc: "给创作者分享可取用的手绘笔刷。按需提供，不绘图、不切笔、不保存预设。程序轨迹、色带和随机变化无法随笔交接。", ParamsOneOf: schema.NewParamsOneOfByParams(imageFields{"brushes": brushes})}, nil
}

func parseBrushShare(raw string) ([]sharedBrush, error) {
	var args map[string][]map[string]json.RawMessage
	if creativeops.Decode([]byte(raw), &args) != nil || len(args) != 1 || len(args["brushes"]) < 1 || len(args["brushes"]) > 8 {
		return nil, creativeops.Explain(&toolInputError{"brushes"}, "只传 brushes 数组，每次分享 1 到 8 支笔。每支至少提供 name 和 settings.size，字段不能重复")
	}
	brushes := make([]sharedBrush, len(args["brushes"]))
	for i, item := range args["brushes"] {
		b, field := parseBrushSuggestion(item)
		if field != "" {
			err := &toolInputError{fmt.Sprintf("brushes[%d]%s", i, field)}
			if field == ".settings.preset" {
				return nil, creativeops.Explain(err, "%s 请省略预设或用 round-hard、round-soft。收锋与扁笔需要 version 2", err.field)
			}
			return nil, err
		}
		brushes[i] = b
	}
	return brushes, nil
}

func parseBrushSuggestion(fields map[string]json.RawMessage) (sharedBrush, string) {
	var b sharedBrush
	for k, v := range fields {
		switch k {
		case "name", "tool", "settings", "color", "dynamics", "approximate":
			if string(v) == "null" {
				return b, "." + k
			}
		default:
			return b, ".settings"
		}
	}
	if json.Unmarshal(fields["name"], &b.Name) != nil || strings.IndexFunc(b.Name, unicode.IsControl) >= 0 {
		return b, ".name"
	}
	b.Name = strings.TrimSpace(b.Name)
	if b.Name == "" || utf8.RuneCountInString(b.Name) > 48 {
		return b, ".name"
	}
	if v := fields["approximate"]; v != nil && json.Unmarshal(v, &b.Approximate) != nil {
		return b, ".approximate"
	}
	var field string
	b.Brush, field = creativeimagedoc.SuggestBrush(fields)
	return b, field
}

// Like update_plan, validation is side-effect free. Only a successful
// journaled step can publish the typed card in the same transaction.
func (brushShareTool) InvokableRun(_ context.Context, raw string, _ ...tool.Option) (string, error) {
	brushes, err := parseBrushShare(raw)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf(`{"success":true,"shared":%d}`, len(brushes)), nil
}
