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

type catalogMode struct {
	fields   map[string][]string
	defaults map[string]json.RawMessage
}

func parameterText(v json.RawMessage) string {
	var text string
	if json.Unmarshal(v, &text) != nil {
		return string(v)
	}
	return text
}

func parseCatalogMode(mode gw.GenerationPolicyMode) (catalogMode, bool) {
	var schema struct {
		Properties struct {
			Parameters struct {
				Properties map[string]struct {
					Enum []json.RawMessage `json:"enum"`
				} `json:"properties"`
			} `json:"parameters"`
		} `json:"properties"`
	}
	// 已编译 schema 由可信构造器产生；解析失败只跳过该模式投影，准入仍会校验。
	if json.Unmarshal(mode.Definition.InputSchema, &schema) != nil {
		return catalogMode{}, false
	}
	fields := make(map[string][]string, len(schema.Properties.Parameters.Properties))
	for k, field := range schema.Properties.Parameters.Properties {
		opts := make([]string, 0, len(field.Enum))
		for _, v := range field.Enum {
			opts = append(opts, parameterText(v))
		}
		fields[k] = opts
	}
	return catalogMode{fields: fields, defaults: mode.Defaults}, true
}

// 单模式使用原始顺序；多模式优先规范顺序，追加未列入规范表的合法选项。
func catalogOptions(modes []catalogMode, base Parameter) ([]string, bool) {
	var raw []string
	present := false
	for _, mode := range modes {
		if opts, ok := mode.fields[base.Key]; ok {
			present = true
			raw = append(raw, opts...)
		}
	}
	if !present {
		return nil, false
	}
	var ordered []string
	if len(modes) > 1 {
		for _, v := range base.Options {
			if slices.Contains(raw, v) && !slices.Contains(ordered, v) {
				ordered = append(ordered, v)
			}
		}
	}
	for _, v := range raw {
		if !slices.Contains(ordered, v) {
			ordered = append(ordered, v)
		}
	}
	return ordered, true
}

func applicableModes(modes []catalogMode, all []string, key string) []string {
	if key == "generation_mode" || len(all) < 2 {
		return nil
	}
	var applicable []string
	for _, gm := range all {
		for _, mode := range modes {
			if _, ok := mode.fields[key]; ok && slices.Contains(mode.fields["generation_mode"], gm) {
				applicable = append(applicable, gm)
				break
			}
		}
	}
	if len(applicable) == len(all) {
		return nil
	}
	return applicable
}

// policyParameters 汇总同一逻辑模型的全部候选与模式，默认值取首个声明该默认值的模式。
func policyParameters(baseParams []Parameter, candidates []gw.GenerationPolicy) []Parameter {
	var modes []catalogMode
	for _, candidate := range candidates {
		for _, mode := range candidate.Definition.Modes {
			if parsed, ok := parseCatalogMode(mode); ok {
				modes = append(modes, parsed)
			}
		}
	}
	var all []string
	for _, base := range baseParams {
		if base.Key == "generation_mode" {
			all, _ = catalogOptions(modes, base)
			break
		}
	}
	var out []Parameter
	for _, base := range baseParams {
		opts, ok := catalogOptions(modes, base)
		if !ok {
			continue
		}
		base.Options = opts
		base.Default = ""
		for _, mode := range modes {
			if v, ok := mode.defaults[base.Key]; ok {
				base.Default = parameterText(v)
				break
			}
		}
		base.Modes = applicableModes(modes, all, base.Key)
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

	route := generationRoute{request: baseReq, facts: facts, characters: draft.Characters, deadline: deadline}
	for _, p := range policies {
		if len(route.selected.Route) >= 8 {
			break
		}
		if err := s.considerDeployment(ctx, tx, &route, p); err != nil {
			return gw.GenerationAdmission{}, 0, err
		}
	}
	if len(route.selected.Route) > 0 {
		return route.selected, route.selected.Route[0].ControlRevision, nil
	}
	if route.compatible {
		return gw.GenerationAdmission{}, 0, gw.ErrUnavailable
	}
	if route.characterLimit != nil {
		return gw.GenerationAdmission{}, 0, route.characterLimit
	}
	return gw.GenerationAdmission{}, 0, fmt.Errorf("%w: no %s deployment supports this input", creativeops.ErrValidation, spec.kind)
}

type generationRoute struct {
	request    gw.GenerationRequest
	facts      gw.GenerationFacts
	characters []*creativecanvas.GenerationCharacter
	deadline   time.Time

	selected       gw.GenerationAdmission
	compatible     bool
	characterLimit *creativecanvas.CharacterGenerationError
	input          []byte
	currency       string
	maxCost        int64
	seen           map[string]bool
}

func (s *Service) considerDeployment(ctx context.Context, tx store.TxAccountScope, r *generationRoute, p gw.GenerationPolicy) error {
	if r.seen[p.Definition.DeploymentID] {
		return nil
	}
	result, err := p.Policy.Prepare(r.request, r.facts)
	if err != nil {
		if errors.Is(err, gw.ErrCapability) || errors.Is(err, creativeops.ErrValidation) {
			return nil
		}
		return err
	}
	switch result.Verdict {
	case gw.GenerationAllow:
	case gw.GenerationDeny:
		issue := characterPolicyIssue(r.characters, r.request.Input.References, result.Issues)
		if issue != nil && (r.characterLimit == nil || issue.Limit > r.characterLimit.Limit) {
			r.characterLimit = issue
		}
		return nil
	default:
		return gw.ErrUnavailable
	}
	upper, ok := candidateReservedUpperBound(result.Prepared)
	if !ok || upper > (math.MaxInt64-r.maxCost)/2 {
		return nil
	}
	rev, err := s.generation.DeploymentRevisionInTx(ctx, tx, p.Definition.DeploymentID)
	if err != nil {
		return err
	}
	r.compatible = true
	if err = s.generation.CheckDeploymentInTx(ctx, tx, p.Definition, rev); err != nil {
		if errors.Is(err, gw.ErrUnavailable) || errors.Is(err, gw.ErrConflict) {
			return nil
		}
		return err
	}
	return r.add(result.Prepared, rev, upper)
}

// 仅在首个可用候选上冻结参数。后续候选须满足 PrepareRouteInTx 的输入和币种约束。
func (r *generationRoute) add(prepared gw.PreparedPolicyGeneration, rev, upper int64) error {
	def := prepared.PolicyDefinition()
	snap := prepared.Generation().Snapshot().Request
	input, err := json.Marshal(snap.Input)
	if err != nil {
		return err
	}
	if len(r.selected.Route) == 0 {
		r.currency = def.Currency
		r.input = input
		r.request.Input.Parameters = snap.Input.Parameters
		r.seen = make(map[string]bool)
		r.selected = gw.GenerationAdmission{Prepared: prepared, Deadline: r.deadline, GroupDeadline: r.deadline}
	} else if rev < 1 || snap.ModelKey != r.request.ModelKey || snap.Kind != r.request.Kind || def.Currency != r.currency || !bytes.Equal(r.input, input) {
		return nil
	}
	r.maxCost += 2 * upper
	r.seen[def.DeploymentID] = true
	r.selected.Route = append(r.selected.Route, gw.GenerationRouteCandidate{Prepared: prepared, ControlRevision: rev})
	return nil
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
func characterPolicyIssue(characters []*creativecanvas.GenerationCharacter, refs []gw.GenerationReference, issues []gw.GenerationRuleIssue) *creativecanvas.CharacterGenerationError {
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
			if issue := characterImageIssue(characters, number, refs[index].RevisionID); issue != nil {
				return issue
			}
		}
	}
	return nil
}

func characterImageIssue(characters []*creativecanvas.GenerationCharacter, number int, revisionID string) *creativecanvas.CharacterGenerationError {
	for _, card := range characters {
		if number >= card.Images[0] && number <= card.Images[1] {
			return &creativecanvas.CharacterGenerationError{Characters: []*creativecanvas.GenerationCharacter{card}, ImageIndex: number - card.Images[0] + 1, RevisionID: revisionID}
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
