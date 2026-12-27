package creativegeneration

import (
	"time"

	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// 生图总截止包含供应商排队与路由切换。4K/max 曾在10分钟截止后才返回结果，
// owner 2026-11-10 将新任务等待期限延长为15分钟。
const imageDeadline = 15 * time.Minute

// 内置部署在账号控制面里的有效期；剩余不足四分之一时由下一次生成续期。
const imageDeploymentValidity = 30 * 24 * time.Hour

var imageLabels = map[string]string{
	"mj-v9":                  "Midjourney V9 · BeatAPI",
	"gpt-image-2":            "GPT Image 2",
	"gpt-image-2.5-sunburst": "GPT Image 2.5 Sunburst",
	"gpt-image-2.5-flare":    "GPT Image 2.5 Flare",
	"gpt-image-2.6-sunburst": "GPT Image 2.6 Sunburst",
	"gpt-image-2.6-flare":    "GPT Image 2.6 Flare",
	"nano-banana-pro":        "Nano Banana Pro",
	"nano-banana-2":          "Nano Banana 2",
	"nano-banana-2.1":        "Nano Banana 2.1",
}

// 共同描述只表达生成用途；各模型的参数与能力由各自策略投影。
const imageDescription = "文生图；连上参考图即按参考生成"

// ImageParameters 是GPT Image面板的表单投影，取值与规则schema一致。
func ImageParameters() []Parameter {
	return []Parameter{
		{Key: "aspect_ratio", Label: "比例", Type: "string", Options: gw.AICodeWithImageRatios, Default: "1:1"},
		{Key: "quality", Label: "画质", Type: "string", Options: []string{"low", "medium", "high"}, Default: "medium"},
		{Key: "resolution", Label: "清晰度", Type: "string", Options: []string{"1K", "2K", "4K"}, Default: "2K"},
		{Key: "background", Label: "背景", Type: "string", Options: []string{"auto", "opaque", "transparent"}, Default: "auto"},
		{Key: "count", Label: "生成数量", Type: "integer", Options: []string{"1", "2", "4"}, Default: "1"},
	}
}

// ImageRegistrations 为内置生图规则构建产品注册，复用共享策略路由内核。
func ImageRegistrations(svc *Service, policies []gw.ImagePolicy) []Registration {
	return policyRegistrations(svc, policySpec{
		kind:   gw.GenerationImage,
		mode:   gw.AICodeWithImageMode,
		labels: imageLabels,
		description: func(key string) string {
			if key == "mj-v9" {
				return "纯文字构图参考，每次返回四张。"
			}
			return imageDescription
		},
		baseParameters:     ImageParameters,
		deadline:           imageDeadline,
		deploymentValidity: imageDeploymentValidity,
	}, policies)
}
