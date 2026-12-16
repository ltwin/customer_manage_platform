package creativegeneration

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type policySpec struct {
	kind               gw.GenerationKind
	mode               string
	labels             map[string]string
	description        func(modelKey string) string
	baseParameters     func() []Parameter
	deadline           time.Duration
	deploymentValidity time.Duration
}

// policyRegistrations 是图像与视频共享的策略注册内核：按逻辑模型分组候选部署，
// 跨候选 × 跨模式聚合目录参数，并将多供应商路由准备收敛到单一实现。
func policyRegistrations(svc *Service, spec policySpec, policies []gw.GenerationPolicy) []Registration {
	groups := map[string][]gw.GenerationPolicy{}
	seenByModel := map[string]map[string]bool{}
	var keys []string
	for _, p := range policies {
		model := p.Target.ModelKey
		if len(groups[model]) == 0 {
			keys = append(keys, model)
			seenByModel[model] = map[string]bool{}
		}
		// 注册阶段即按 (ModelKey, DeploymentID) 保留高优先级首次定义，避免低优先级重复定义在 Ensure 覆盖主控制行。
		if seenByModel[model][p.Definition.DeploymentID] {
			continue
		}
		seenByModel[model][p.Definition.DeploymentID] = true
		groups[model] = append(groups[model], p)
	}
	out := make([]Registration, 0, len(keys))
	for _, key := range keys {
		candidates := groups[key]
		first := candidates[0]
		desc := ""
		if spec.description != nil {
			desc = spec.description(key)
		}
		out = append(out, Registration{
			Model: Model{
				ConfigurationRevision: first.Definition.Version,
				Key:                   key,
				Label:                 spec.labels[key],
				Description:           desc,
				Kind:                  string(spec.kind),
				Parameters:            policyParameters(spec.baseParameters(), candidates),
			},
			Ensure: func(ctx context.Context, scope store.AccountScope) error {
				for _, p := range candidates {
					if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
						_, err := svc.generation.EnsureDeploymentInTx(ctx, tx, p.Definition, spec.deploymentValidity)
						return err
					}); err != nil {
						return err
					}
				}
				return nil
			},
			PrepareInTx: func(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput) (gw.GenerationAdmission, int64, error) {
				return svc.prepareGenerationRoute(ctx, tx, in, spec, candidates)
			},
		})
	}
	return out
}

// policyParameters 跨该逻辑模型所有候选部署与全部模式聚合合法选项，保留规范顺序与
// 首模式默认值，避免单模式或首候选能力子集遮蔽多模态与备用部署能力。
func policyParameters(baseParams []Parameter, candidates []gw.GenerationPolicy) []Parameter {
	if len(candidates) == 0 {
		return nil
	}
	type parsedMode struct {
		mode   gw.GenerationPolicyMode
		fields map[string][]string
	}
	var parsed []parsedMode
	for _, p := range candidates {
		for _, mode := range p.Definition.Modes {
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
			// 已编译 schema 由可信构造器产生；解析失败只跳过该模式投影，准入仍会校验。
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
	}
	if len(parsed) == 0 {
		return nil
	}
	// 汇总该逻辑模型全部 generation_mode（保留规范顺序），用于自动推导各参数适用的模式子集。
	var canonicalModes []string
	for _, base := range baseParams {
		if base.Key == "generation_mode" {
			canonicalModes = base.Options
			break
		}
	}
	allGenModeSet := map[string]bool{}
	var rawGenModes []string
	for _, pm := range parsed {
		for _, gm := range pm.fields["generation_mode"] {
			if !allGenModeSet[gm] {
				allGenModeSet[gm] = true
				rawGenModes = append(rawGenModes, gm)
			}
		}
	}
	allGenModes := make([]string, 0, len(rawGenModes))
	usedGenMode := map[string]bool{}
	for _, gm := range canonicalModes {
		if allGenModeSet[gm] && !usedGenMode[gm] {
			usedGenMode[gm] = true
			allGenModes = append(allGenModes, gm)
		}
	}
	for _, gm := range rawGenModes {
		if !usedGenMode[gm] {
			usedGenMode[gm] = true
			allGenModes = append(allGenModes, gm)
		}
	}

	var out []Parameter
	for _, base := range baseParams {
		var present bool
		seen := map[string]bool{}
		seenGenModes := map[string]bool{}
		var rawOrder []string
		for _, pm := range parsed {
			opts, ok := pm.fields[base.Key]
			if !ok {
				continue
			}
			present = true
			for _, gm := range pm.fields["generation_mode"] {
				seenGenModes[gm] = true
			}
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
		base.Modes = nil
		if base.Key != "generation_mode" && len(allGenModes) > 1 {
			applicable := make([]string, 0, len(allGenModes))
			for _, gm := range allGenModes {
				if seenGenModes[gm] {
					applicable = append(applicable, gm)
				}
			}
			if len(applicable) > 0 && len(applicable) < len(allGenModes) {
				base.Modes = applicable
			}
		}
		out = append(out, base)
	}
	return out
}

func (s *Service) prepareGenerationRoute(ctx context.Context, tx store.TxAccountScope, in creativecanvas.RequestExecutionInput, spec policySpec, policies []gw.GenerationPolicy) (gw.GenerationAdmission, int64, error) {
	if len(policies) == 0 {
		return gw.GenerationAdmission{}, 0, fmt.Errorf("%w: no %s deployment supports this input", creativeops.ErrValidation, spec.kind)
	}
	// 草稿、媒体参考与事实在候选循环外只读取一次，避免 N 个候选重复查库。
	draft, err := creativecanvas.GenerationDraftInTx(ctx, tx, in)
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	if draft.ModelKey != policies[0].Target.ModelKey {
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
	baseParams := draft.Parameters
	if len(baseParams) == 0 || string(baseParams) == "null" {
		baseParams = json.RawMessage(`{}`)
	}
	baseReq := gw.GenerationRequest{
		Version:  gw.GenerationContractVersion,
		ModelKey: draft.ModelKey,
		Kind:     spec.kind,
		Mode:     spec.mode,
		Input:    gw.GenerationInput{Prompt: draft.Prompt, References: refs, Parameters: baseParams},
	}
	facts, err := gw.ReadGenerationFacts(ctx, baseReq, s.media.GenerationReaderInTx(tx))
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	now, err := tx.CreativeNow(ctx)
	if err != nil {
		return gw.GenerationAdmission{}, 0, err
	}
	deadline := now.Add(spec.deadline)

	var selected gw.GenerationAdmission
	var revision int64
	var compatible bool
	var characterLimit *creativecanvas.CharacterGenerationError
	var frozenParameters json.RawMessage
	var baseDef gw.GenerationPolicyDefinition
	var baseInput []byte
	var routeMaxCost int64
	seenDeployments := map[string]bool{}

	for _, p := range policies {
		req := baseReq
		if frozenParameters != nil {
			req.Input.Parameters = frozenParameters
		}
		result, err := p.Policy.Prepare(req, facts)
		if err != nil {
			if errors.Is(err, gw.ErrCapability) || errors.Is(err, creativeops.ErrValidation) {
				continue
			}
			return gw.GenerationAdmission{}, 0, err
		}
		switch result.Verdict {
		case gw.GenerationAllow:
		case gw.GenerationDeny:
			var characterIssue *creativecanvas.CharacterGenerationError
			if cerr := characterPolicyIssue(draft.Characters, refs, result.Issues); errors.As(cerr, &characterIssue) {
				if characterLimit == nil || characterIssue.Limit > characterLimit.Limit {
					characterLimit = characterIssue
				}
			}
			continue
		default:
			return gw.GenerationAdmission{}, 0, gw.ErrUnavailable
		}
		upper, validUpper := candidateReservedUpperBound(result.Prepared)
		if !validUpper || upper > (math.MaxInt64-routeMaxCost)/2 {
			continue
		}
		rev, err := s.generation.DeploymentRevisionInTx(ctx, tx, p.Definition.DeploymentID)
		if err != nil {
			return gw.GenerationAdmission{}, 0, err
		}
		compatible = true
		// 仅在首个真正可用的候选上冻结参数；若首候选停用或冲突，绝不拿它的默认值去约束备选。
		if err = s.generation.CheckDeploymentInTx(ctx, tx, p.Definition, rev); err != nil {
			if errors.Is(err, gw.ErrUnavailable) || errors.Is(err, gw.ErrConflict) {
				continue
			}
			return gw.GenerationAdmission{}, 0, err
		}
		snapReq := result.Prepared.Generation().Snapshot().Request
		candInput, err := json.Marshal(snapReq.Input)
		if err != nil {
			return gw.GenerationAdmission{}, 0, err
		}
		if len(selected.Route) == 0 {
			baseDef = p.Definition
			baseInput = candInput
			frozenParameters = snapReq.Input.Parameters
			routeMaxCost = 2 * upper
			seenDeployments[p.Definition.DeploymentID] = true
			// 组与账号额度取 0 即沿用服务端月度上限；预留按规则给出的上界。
			selected = gw.GenerationAdmission{Prepared: result.Prepared, Deadline: deadline, GroupDeadline: deadline}
			revision = rev
			selected.Route = append(selected.Route, gw.GenerationRouteCandidate{Prepared: result.Prepared, ControlRevision: rev})
			continue
		}
		// 加入备选前核对 PrepareRouteInTx 的一致性不变量，跳过不兼容备选而不是毒化主候选。
		if len(selected.Route) >= 8 ||
			rev < 1 ||
			seenDeployments[p.Definition.DeploymentID] ||
			snapReq.ModelKey != baseReq.ModelKey ||
			snapReq.Kind != baseReq.Kind ||
			p.Definition.Currency != baseDef.Currency ||
			!bytes.Equal(baseInput, candInput) {
			continue
		}
		routeMaxCost += 2 * upper
		seenDeployments[p.Definition.DeploymentID] = true
		selected.Route = append(selected.Route, gw.GenerationRouteCandidate{Prepared: result.Prepared, ControlRevision: rev})
	}
	if len(selected.Route) == 0 {
		if compatible {
			return gw.GenerationAdmission{}, 0, gw.ErrUnavailable
		}
		if characterLimit != nil {
			return gw.GenerationAdmission{}, 0, characterLimit
		}
		return gw.GenerationAdmission{}, 0, fmt.Errorf("%w: no %s deployment supports this input", creativeops.ErrValidation, spec.kind)
	}
	return selected, revision, nil
}

// candidateReservedUpperBound 与网关 PrepareRouteInTx 保持一致：未计费部署预留为 0，
// 启用计费的部署必须具备非负 UpperBoundMicros 才能进入多候选路由。
func candidateReservedUpperBound(p gw.PreparedPolicyGeneration) (int64, bool) {
	if p.PolicyDefinition().Billing == gw.GenerationBillingDisabled {
		return 0, true
	}
	q := p.Quote()
	if q.UpperBoundMicros == nil || *q.UpperBoundMicros < 0 {
		return 0, false
	}
	return *q.UpperBoundMicros, true
}

// The deployed policy reports the selected limit and, for per-image rules, the
// failing attachment index. Character ranges use image numbers, not attachment positions.
func characterPolicyIssue(characters []*creativecanvas.GenerationCharacter, refs []gw.GenerationReference, issues []gw.GenerationRuleIssue) error {
	if len(characters) == 0 {
		return nil
	}
	imageNumbers := make([]int, len(refs))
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
