package creativegeneration

import (
	"encoding/base64"
	"fmt"
	"os"
	"slices"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	aicodewithBaseURL = "https://api.aicodewith.ai"
	// 中转结果文件的取件域名（2026-10-09实测，与API域名不同）。
	aicodewithFilesHost = "api.aicodewith.com"
	// 生图提交要上传最多9张参考图，查询很快；单次HTTP给足时间，仍受运行时期限约束。
	aicodewithHTTPTimeout = 2 * time.Minute
	// 视频提交含大体积音视频参考上传，与 llmgateway.videoSubmitCallLifetime（3m）对齐。
	videoHTTPTimeout = 3 * time.Minute
)

// Composed 是组合根需要的生成能力；Service为nil表示生成未启用，Product是空目录。
type Composed struct {
	Service *Service
	Product *Product
	// Disabled 汇总未启用供应商或模型的原因；部分能力启用时也可能非空。
	Disabled string
}

// Compose 按环境装配内置图像与视频生成模型。缺少凭证或保护密钥时只关闭生成，不影响对话与画布。
// API进程与worker进程必须用同一份配置调用，保证两边看到同一套部署与规则。
func Compose(gateway *gw.Service, currency string, media *creativemedia.Service, credential func(string) (string, bool)) (Composed, error) {
	return composeWith(gateway, currency, media, credential, nil)
}

type extraImages func(*Config, string) ([]gw.ImagePolicy, error)

func composeWith(gateway *gw.Service, currency string, media *creativemedia.Service, credential func(string) (string, bool), extra extraImages) (Composed, error) {
	empty, err := NewProduct(nil, nil)
	if err != nil {
		return Composed{}, err
	}
	// 与网关一致：未注入凭证读取函数时从环境变量读。
	if credential == nil {
		credential = os.LookupEnv
	}
	aiKey, _ := credential("AICODEWITH_API_KEY")
	rhKey, _ := credential("RUNNINGHUB_API_KEY")
	krillKey, _ := credential("KRILL_AI_API_KEY")
	if extra == nil && aiKey == "" && rhKey == "" && krillKey == "" {
		return Composed{Product: empty, Disabled: "未配置 AICODEWITH_API_KEY、KRILL_AI_API_KEY 或 RUNNINGHUB_API_KEY"}, nil
	}
	encoded := os.Getenv("CREATIVE_GENERATION_PROTECTION_KEY")
	if encoded == "" {
		return Composed{Product: empty, Disabled: "未配置 CREATIVE_GENERATION_PROTECTION_KEY"}, nil
	}
	protection, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(protection) != 32 {
		return Composed{}, fmt.Errorf("CREATIVE_GENERATION_PROTECTION_KEY must be 32 bytes in base64")
	}
	cfg := Config{Gateway: gateway, Media: media, ProtectionKey: protection, Fetchers: map[string]creativemedia.GenerationFetcher{}, References: func(scope store.AccountScope) gw.GenerationReferenceOpener {
		return media.GenerationReferenceOpenerFor(scope)
	}}
	supportsVideo := media == nil || slices.ContainsFunc(media.Capabilities().Formats, func(f creativemedia.Format) bool {
		return f.Mime == "video/mp4"
	})
	var rhPolicies, krillPolicies, aiPolicies []gw.GenerationPolicy
	var rhVideoPolicies []gw.GenerationPolicy
	if rhKey != "" {
		rhPolicies, rhVideoPolicies, err = attachRunningHub(&cfg, currency, credential, supportsVideo)
		if err != nil {
			return Composed{}, err
		}
	}
	if krillKey != "" {
		krillPolicies, err = attachKrill(&cfg, currency, credential, krillKey)
		if err != nil {
			return Composed{}, err
		}
	}
	if aiKey != "" {
		aiPolicies, err = attachAiCodeWith(&cfg, currency, credential, aiKey)
		if err != nil {
			return Composed{}, err
		}
	}
	// 所有逻辑模型按配置的供应商优先级冻结候选，并保持各自规范目录顺序。
	imagePolicies := mergePoliciesByPriority(canonicalImageModels, rhPolicies, krillPolicies, aiPolicies)
	if extra != nil {
		images, e := extra(&cfg, currency)
		if e != nil {
			return Composed{}, e
		}
		imagePolicies = append(imagePolicies, images...)
	}
	videoPolicies := mergePoliciesByPriority(canonicalVideoModels, rhVideoPolicies)
	svc, err := New(cfg)
	if err != nil {
		return Composed{}, err
	}
	registrations := append(ImageRegistrations(svc, imagePolicies), VideoRegistrations(svc, videoPolicies)...)
	product, err := NewProduct(svc, registrations)
	if err != nil {
		return Composed{}, err
	}
	return Composed{Service: svc, Product: product, Disabled: ""}, nil
}

func attachRunningHub(cfg *Config, currency string, credential func(string) (string, bool), supportsVideo bool) ([]gw.ImagePolicy, []gw.GenerationPolicy, error) {
	list, err := gw.RunningHubImagePolicies(currency)
	if err != nil {
		return nil, nil, err
	}
	adapter, err := gw.NewRunningHubImages(gw.NewHTTPClient(aicodewithHTTPTimeout), "https://www.runninghub.ai", func() (string, bool) { return credential("RUNNINGHUB_API_KEY") })
	if err != nil {
		return nil, nil, err
	}
	fetcher, err := creativemedia.NewGenerationHTTPFetcher(gw.RunningHubResultHosts())
	if err != nil {
		return nil, nil, err
	}
	rhAvailable := func() bool {
		k, ok := credential("RUNNINGHUB_API_KEY")
		return ok && k != ""
	}
	for _, p := range list {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: adapter, Available: rhAvailable})
		cfg.Fetchers[p.Definition.DeploymentID] = fetcher
	}

	// 只要配置了 RunningHub 凭证就始终装配视频恢复适配器与取件器，避免缺少 ffprobe
	// 重启 Worker 时将已在途 taskId 误标为 needs_reconciliation；仅对目录暴露与新准入施加 video/mp4 门禁。
	vlist, err := gw.RunningHubVideoPolicies(currency)
	if err != nil {
		return nil, nil, err
	}
	vadapter, err := gw.NewRunningHubVideos(gw.NewHTTPClient(videoHTTPTimeout), "https://www.runninghub.ai", func() (string, bool) { return credential("RUNNINGHUB_API_KEY") })
	if err != nil {
		return nil, nil, err
	}
	for _, p := range vlist {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: vadapter, Available: rhAvailable})
		cfg.Fetchers[p.Definition.DeploymentID] = fetcher
	}
	if !supportsVideo {
		vlist = nil
	}
	return list, vlist, nil
}

func attachKrill(cfg *Config, currency string, credential func(string) (string, bool), krillKey string) ([]gw.ImagePolicy, error) {
	list, err := gw.KrillImagePolicies(currency)
	if err != nil {
		return nil, err
	}
	adapter, err := gw.NewKrillImages(gw.NewHTTPClient(aicodewithHTTPTimeout), "https://api.kbsfdxc.net", krillKey)
	if err != nil {
		return nil, err
	}
	for _, p := range list {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: adapter, Available: func() bool { k, ok := credential("KRILL_AI_API_KEY"); return ok && k != "" }})
		cfg.Fetchers[p.Definition.DeploymentID] = adapter
	}
	return list, nil
}

func attachAiCodeWith(cfg *Config, currency string, credential func(string) (string, bool), aiKey string) ([]gw.ImagePolicy, error) {
	list, err := gw.AICodeWithImagePolicies(currency)
	if err != nil {
		return nil, err
	}
	adapter, err := gw.NewAICodeWithImages(gw.NewHTTPClient(aicodewithHTTPTimeout), aicodewithBaseURL, aiKey)
	if err != nil {
		return nil, err
	}
	fetcher, err := creativemedia.NewGenerationHTTPFetcher([]string{aicodewithFilesHost})
	if err != nil {
		return nil, err
	}
	for _, p := range list {
		cfg.Adapters = append(cfg.Adapters, gw.GenerationAdapterRegistration{DeploymentID: p.Definition.DeploymentID, Version: p.Definition.AdapterVersion, Adapter: adapter, Available: func() bool { k, ok := credential("AICODEWITH_API_KEY"); return ok && k != "" }})
		cfg.Fetchers[p.Definition.DeploymentID] = fetcher
	}
	return list, nil
}

var canonicalImageModels = []string{
	"gpt-image-2",
	"gpt-image-2.5-sunburst",
	"gpt-image-2.5-flare",
	"gpt-image-2.6-sunburst",
	"gpt-image-2.6-flare",
	"nano-banana-pro",
	"nano-banana-2",
	"nano-banana-2.1",
}

var canonicalVideoModels = []string{
	"minimax-h3",
}

func mergePoliciesByPriority(canonical []string, suppliers ...[]gw.GenerationPolicy) []gw.GenerationPolicy {
	var out []gw.GenerationPolicy
	covered := map[string]bool{}
	for _, model := range canonical {
		for _, list := range suppliers {
			for _, p := range list {
				if p.Target.ModelKey == model {
					out = append(out, p)
					covered[model] = true
				}
			}
		}
	}
	for _, list := range suppliers {
		for _, p := range list {
			if !covered[p.Target.ModelKey] {
				out = append(out, p)
			}
		}
	}
	return out
}
