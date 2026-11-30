package creativegeneration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// 生图总截止包含供应商排队与路由切换。4K/max 曾在10分钟截止后才返回结果，
// owner 2026-11-10 将新任务等待期限延长为15分钟。
const imageDeadline = 15 * time.Minute

// 内置部署在账号控制面里的有效期；剩余不足四分之一时由下一次生成续期。
const imageDeploymentValidity = 30 * 24 * time.Hour

var imageLabels = map[string]string{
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

// ImageRegistrations 为内置GPT Image规则构建产品注册。每次生成前先在当前账号
// 控制面登记部署（独立短事务），准入事务里只读取修订号，避免反转网关锁序。
func ImageRegistrations(svc *Service, policies []gw.ImagePolicy) []Registration {
	groups := map[string][]gw.ImagePolicy{}
	var keys []string
	for _, p := range policies {
		model := p.Target.ModelKey
		if len(groups[model]) == 0 {
			keys = append(keys, model)
		}
		groups[model] = append(groups[model], p)
	}
	out := make([]Registration, 0, len(keys))
	for _, key := range keys {
		candidates := groups[key]
		first := candidates[0]
		out = append(out, Registration{
			Model: Model{ConfigurationRevision: first.Definition.Version, Key: key, Label: imageLabels[key], Description: imageDescription, Kind: "image", Parameters: imagePolicyParameters(candidates)},
			Ensure: func(ctx context.Context, scope store.AccountScope) error {
				for _, p := range candidates {
					if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
						_, err := svc.generation.EnsureDeploymentInTx(ctx, tx, p.Definition, imageDeploymentValidity)
						return err
					}); err != nil {
						return err
					}
				}
				return nil
			},
			PrepareInTx: func(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput) (gw.GenerationAdmission, int64, error) {
				return svc.prepareImageRoute(ctx, tx, in, candidates)
			},
		})
	}
	return out
}

// 参数表单聚合该模型所有候选部署的合法选项（保留首候选默认值与规范顺序），
// 避免 Nano Banana 继承 GPT 专属参数，也避免首候选子集能力遮蔽备用部署。
func imagePolicyParameters(candidates []gw.ImagePolicy) []Parameter {
	if len(candidates) == 0 {
		return nil
	}
	type parsedMode struct {
		mode   gw.GenerationPolicyMode
		fields map[string][]string
	}
	parsed := make([]parsedMode, 0, len(candidates))
	for _, p := range candidates {
		if len(p.Definition.Modes) == 0 {
			continue
		}
		mode := p.Definition.Modes[0]
		var schema struct {
			Properties struct {
				Parameters struct {
					Properties map[string]struct {
						Type string            `json:"type"`
						Enum []json.RawMessage `json:"enum"`
					} `json:"properties"`
				} `json:"parameters"`
			} `json:"properties"`
		}
		// 已编译schema由可信构造器产生；解析失败只跳过该部署投影，准入仍会校验。
		if json.Unmarshal(mode.Definition.InputSchema, &schema) != nil {
			continue
		}
		fields := make(map[string][]string, len(schema.Properties.Parameters.Properties))
		for k, field := range schema.Properties.Parameters.Properties {
			opts := make([]string, 0, len(field.Enum))
			for _, v := range field.Enum {
				var text string
				if json.Unmarshal(v, &text) != nil {
					text = string(v)
				}
				opts = append(opts, text)
			}
			fields[k] = opts
		}
		parsed = append(parsed, parsedMode{mode: mode, fields: fields})
	}
	if len(parsed) == 0 {
		return nil
	}
	var out []Parameter
	for _, base := range ImageParameters() {
		var present bool
		seen := map[string]bool{}
		var rawOrder []string
		for _, pm := range parsed {
			opts, ok := pm.fields[base.Key]
			if !ok {
				continue
			}
			present = true
			for _, opt := range opts {
				if !seen[opt] {
					seen[opt] = true
					rawOrder = append(rawOrder, opt)
				}
			}
		}
		if !present {
			continue
		}
		if len(parsed) == 1 {
			base.Options = rawOrder
		} else {
			ordered := make([]string, 0, len(rawOrder))
			used := map[string]bool{}
			for _, canonical := range base.Options {
				if seen[canonical] && !used[canonical] {
					used[canonical] = true
					ordered = append(ordered, canonical)
				}
			}
			for _, opt := range rawOrder {
				if !used[opt] {
					used[opt] = true
					ordered = append(ordered, opt)
				}
			}
			base.Options = ordered
		}
		base.Default = ""
		for _, pm := range parsed {
			if v, ok := pm.mode.Defaults[base.Key]; ok {
				if json.Unmarshal(v, &base.Default) != nil {
					base.Default = string(v)
				}
				break
			}
		}
		out = append(out, base)
	}
	return out
}

func (s *Service) prepareImageRoute(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput, policies []gw.ImagePolicy) (gw.GenerationAdmission, int64, error) {
	var selected gw.GenerationAdmission
	var revision int64
	var compatible bool
	var characterLimit *creativecanvas.CharacterGenerationError
	var frozenParameters json.RawMessage
	for _, p := range policies {
		admission, rev, err := s.prepareImage(ctx, tx, in, p, frozenParameters)
		var characterIssue *creativecanvas.CharacterGenerationError
		if errors.As(err, &characterIssue) {
			if characterLimit == nil || characterIssue.Limit > characterLimit.Limit {
				characterLimit = characterIssue
			}
			continue
		}
		if errors.Is(err, gw.ErrCapability) || errors.Is(err, creativeops.ErrValidation) {
			continue
		}
		if err != nil {
			return gw.GenerationAdmission{}, 0, err
		}
		compatible = true
		if frozenParameters == nil {
			frozenParameters = admission.Prepared.Generation().Snapshot().Request.Input.Parameters
		}
		if err = s.generation.CheckDeploymentInTx(ctx, tx, p.Definition, rev); err != nil {
			if errors.Is(err, gw.ErrUnavailable) || errors.Is(err, gw.ErrConflict) {
				continue
			}
			return gw.GenerationAdmission{}, 0, err
		}
		if len(selected.Route) == 0 {
			selected = admission
			revision = rev
		}
		selected.Route = append(selected.Route, gw.GenerationRouteCandidate{Prepared: admission.Prepared, ControlRevision: rev})
	}
	if len(selected.Route) == 0 {
		if compatible {
			return gw.GenerationAdmission{}, 0, gw.ErrUnavailable
		}
		if characterLimit != nil {
			return gw.GenerationAdmission{}, 0, characterLimit
		}
		return gw.GenerationAdmission{}, 0, fmt.Errorf("%w: no image deployment supports this input", creativeops.ErrValidation)
	}
	return selected, revision, nil
}

func (s *Service) prepareImage(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput, p gw.ImagePolicy, frozenParameters json.RawMessage) (gw.GenerationAdmission, int64, error) {
	draft, err := creativecanvas.GenerationDraftInTx(ctx, tx, in)
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	if draft.ModelKey != p.Target.ModelKey {
		return gw.GenerationAdmission{}, 0, creativecanvas.ErrVersionConflict
	}
	sources := make([]creativemedia.GenerationSource, 0, len(draft.References))
	for _, ref := range draft.References {
		sources = append(sources, creativemedia.GenerationSource{RevisionID: ref.RevisionID, Role: ref.Role})
	}
	refs, err := s.media.GenerationReferencesInTx(ctx, tx, sources)
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	parameters := draft.Parameters
	if frozenParameters != nil {
		parameters = frozenParameters
	}
	if len(parameters) == 0 || string(parameters) == "null" {
		parameters = json.RawMessage(`{}`)
	}
	request := gw.GenerationRequest{Version: gw.GenerationContractVersion, ModelKey: draft.ModelKey, Kind: gw.GenerationImage, Mode: gw.AICodeWithImageMode,
		Input: gw.GenerationInput{Prompt: draft.Prompt, References: refs, Parameters: parameters}}
	facts, err := gw.ReadGenerationFacts(ctx, request, s.media.GenerationReaderInTx(tx))
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	result, err := p.Policy.Prepare(request, facts)
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	switch result.Verdict {
	case gw.GenerationAllow:
	case gw.GenerationDeny:
		if err := characterPolicyIssue(draft.Characters, refs, result.Issues); err != nil {
			return gw.GenerationAdmission{}, 0, err
		}
		return gw.GenerationAdmission{}, 0, creativeops.ErrValidation
	default:
		return gw.GenerationAdmission{}, 0, gw.ErrUnavailable
	}
	revision, err := s.generation.DeploymentRevisionInTx(ctx, tx, p.Definition.DeploymentID)
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	deadline := now.Add(imageDeadline)
	// 组与账号额度取0即沿用服务端月度上限；预留按规则给出的上界。
	return gw.GenerationAdmission{Prepared: result.Prepared, Deadline: deadline, GroupDeadline: deadline}, revision, nil
}

// The deployed policy reports the selected limit and, for per-image rules, the
// failing attachment index. Character ranges use image numbers, not attachment positions.
func characterPolicyIssue(characters []*creativecanvas.GenerationCharacter, refs []gw.GenerationReference, issues []gw.GenerationRuleIssue) error {
	if len(characters) == 0 {
		return nil
	}
	var imageNumbers = make([]int, len(refs))
	var imageCount int
	for i, ref := range refs {
		if ref.Kind == gw.GenerationImage {
			imageCount++
			imageNumbers[i] = imageCount
		}
	}
	for _, issue := range issues {
		if issue.Code != "constraint_failed" {
			continue
		}
		for _, obs := range issue.Observations {
			if obs.Ref.Source != "references" || obs.Ref.Kind != gw.GenerationImage {
				continue
			}
			if obs.Ref.Aggregate == "count" && len(obs.Expected) == 1 {
				var limit int
				if json.Unmarshal(obs.Expected[0], &limit) == nil && imageCount > limit {
					return &creativecanvas.CharacterGenerationError{Characters: characters, Limit: limit, Total: imageCount}
				}
			}
			if obs.Ref.Aggregate != "each" || !rejectedImageObservation(obs) ||
				obs.Index == nil || *obs.Index < 0 || *obs.Index >= len(refs) {
				continue
			}
			index := *obs.Index
			number := imageNumbers[index]
			for _, card := range characters {
				if number >= card.Images[0] && number <= card.Images[1] {
					return &creativecanvas.CharacterGenerationError{Characters: []*creativecanvas.GenerationCharacter{card}, ImageIndex: number - card.Images[0] + 1, RevisionID: refs[index].RevisionID}
				}
			}
		}
	}
	return nil
}

func rejectedImageObservation(obs gw.GenerationRuleObservation) bool {
	if obs.State != "known" {
		return false
	}
	switch obs.Ref.Field {
	case "mime":
		return !slices.ContainsFunc(obs.Expected, func(v json.RawMessage) bool {
			return bytes.Equal(v, obs.Actual)
		})
	case "bytes":
		var actual, maxBytes int64
		return len(obs.Expected) == 1 && json.Unmarshal(obs.Actual, &actual) == nil &&
			json.Unmarshal(obs.Expected[0], &maxBytes) == nil && actual > maxBytes
	default:
		return false
	}
}
