package creativegeneration

import (
	"time"

	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// 视频生成总截止包含大参考上传、供应商排队与路由故障切换（实测多模态 768P/5s 约 4 分钟）。
const videoDeadline = 25 * time.Minute

const videoDeploymentValidity = 30 * 24 * time.Hour

var videoLabels = map[string]string{
	"minimax-h3": "MiniMax H3",
}

var videoDescriptions = map[string]string{
	"minimax-h3": "支持全能参考（无媒体参考走文生视频，连入图/视频/音频走多模态参考）与首尾帧图生视频（generation_mode=frames，按参考顺序取 1–2 张图作首帧/尾帧）",
}

// VideoParameters 是视频参数面板的规范表单投影顺序与中文标签；具体可用项与适用模式由各模型策略裁剪推导。
func VideoParameters() []Parameter {
	return []Parameter{
		{Key: "generation_mode", Label: "生成方式", Type: "string", Options: []string{"reference", "frames"}, Default: "reference"},
		{Key: "aspect_ratio", Label: "比例", Type: "string", Options: []string{"adaptive", "16:9", "9:16", "4:3", "3:4", "1:1", "21:9"}, Default: "16:9"},
		{Key: "resolution", Label: "清晰度", Type: "string", Options: []string{"768P", "2K"}, Default: "2K"},
		{Key: "duration", Label: "时长", Type: "string", Options: []string{"5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"}, Default: "5"},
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
