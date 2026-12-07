package creativegeneration

import (
	"time"

	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// 视频生成总截止包含大参考上传、供应商排队与路由故障切换（实测多模态 768P/5s 约 4 分钟）。
const videoDeadline = 25 * time.Minute

const videoDeploymentValidity = 30 * 24 * time.Hour

var videoLabels = map[string]string{
	"minimax-h3":        "MiniMax H3",
	"minimax-h3-frames": "MiniMax H3 · 首尾帧",
}

var videoDescriptions = map[string]string{
	"minimax-h3":        "文生视频；连上图片、视频或音频参考即按多模态参考生成",
	"minimax-h3-frames": "首尾帧图生视频；按参考顺序取第 1 张作首帧，第 2 张作尾帧",
}

// VideoParameters 是视频参数面板的规范表单投影顺序与中文标签；具体可用项由各模型策略裁剪。
func VideoParameters() []Parameter {
	return []Parameter{
		{Key: "resolution", Label: "清晰度", Type: "string", Options: []string{"768P", "2K"}, Default: "2K"},
		{Key: "duration", Label: "时长", Type: "string", Options: []string{"5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"}, Default: "5"},
		{Key: "aspect_ratio", Label: "比例", Type: "string", Options: []string{"adaptive", "16:9", "9:16", "4:3", "3:4", "1:1", "21:9"}, Default: "16:9"},
	}
}

// VideoRegistrations 为内置视频生成规则构建产品注册，复用共享策略路由内核。
func VideoRegistrations(svc *Service, policies []gw.GenerationPolicy) []Registration {
	return policyRegistrations(svc, policySpec{
		kind:               gw.GenerationVideo,
		mode:               "",
		labels:             videoLabels,
		description:        func(modelKey string) string { return videoDescriptions[modelKey] },
		baseParameters:     VideoParameters,
		deadline:           videoDeadline,
		deploymentValidity: videoDeploymentValidity,
	}, policies)
}
