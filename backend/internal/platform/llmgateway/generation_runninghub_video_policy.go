package llmgateway

import (
	"encoding/json"
	"fmt"
)

const (
	RunningHubVideoAdapterVersion    = "runninghub-videos-1"
	RunningHubMiniMaxH3PolicyVersion = "runninghub-videos-2026-12-04"

	runningHubVideoImageMaxBytes  = int64(30_000_000)
	runningHubVideoMaxBytes       = int64(50_000_000)
	runningHubAudioMaxBytes       = int64(15_000_000)
	runningHubVideoOutputMaxBytes = int64(250 << 20)
)

func RunningHubVideoModels() []string {
	return []string{
		"minimax-h3",
	}
}

func runningHubVideoFixedRatios() []string {
	return []string{"16:9", "9:16", "4:3", "3:4", "1:1", "21:9"}
}

func runningHubVideoMultimodalRatios() []string {
	return append([]string{"adaptive"}, runningHubVideoFixedRatios()...)
}

func runningHubVideoResolutions() []string {
	return []string{"768P", "2K"}
}

func runningHubVideoDurations() []string {
	return []string{"5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15"}
}

// RunningHubVideoPolicies 只描述能力；供应商计费暂不启用，不声明零价或实际用量。
func RunningHubVideoPolicies(currency string) ([]GenerationPolicy, error) {
	h3, err := runningHubMiniMaxH3Policy(currency)
	if err != nil {
		return nil, err
	}
	return []GenerationPolicy{h3}, nil
}

func runningHubVideoOutputPolicy() GenerationOutputPolicy {
	return GenerationOutputPolicy{
		Kind:       GenerationVideo,
		MinOutputs: 1,
		MaxOutputs: 1,
		MIMEs:      []string{"video/mp4"},
		MaxBytes:   runningHubVideoOutputMaxBytes,
	}
}

func runningHubMiniMaxH3Policy(currency string) (GenerationPolicy, error) {
	textMode, err := miniMaxVideoMode("text_to_video", []string{"text"}, runningHubVideoFixedRatios())
	if err != nil {
		return GenerationPolicy{}, err
	}
	multiMode, err := miniMaxVideoMode("multimodal_to_video", []string{"image", "video", "audio", "text"}, runningHubVideoMultimodalRatios())
	if err != nil {
		return GenerationPolicy{}, err
	}
	multiMode.Rules = miniMaxMultimodalRules()
	framesMode, err := miniMaxVideoMode("image_to_video", []string{"image", "text"}, nil)
	if err != nil {
		return GenerationPolicy{}, err
	}
	framesMode.Rules = miniMaxFrameRules()
	def := GenerationPolicyDefinition{
		EngineVersion:  GenerationPolicyEngineVersion,
		Version:        RunningHubMiniMaxH3PolicyVersion,
		Profile:        GenerationProfileDefinition{ModelKey: "minimax-h3", ModelRevision: "2026-12-04", Version: "1"},
		DeploymentID:   "runninghub-videos-minimax-h3",
		AdapterVersion: RunningHubVideoAdapterVersion,
		Currency:       currency,
		Billing:        GenerationBillingDisabled,
		Modes:          []GenerationPolicyMode{textMode, multiMode, framesMode},
	}
	target := GenerationPolicyTarget{
		ModelKey:       def.Profile.ModelKey,
		ModelRevision:  def.Profile.ModelRevision,
		DeploymentID:   def.DeploymentID,
		AdapterVersion: def.AdapterVersion,
		Modes:          []string{"text_to_video", "multimodal_to_video", "image_to_video"},
		Billing:        GenerationBillingDisabled,
	}
	return compileRunningHubVideoPolicy(def, target)
}

func compileRunningHubVideoPolicy(def GenerationPolicyDefinition, target GenerationPolicyTarget) (GenerationPolicy, error) {
	raw, err := json.Marshal(def)
	if err != nil {
		return GenerationPolicy{}, err
	}
	compiled, err := CompileGenerationPolicy(raw, target)
	if err != nil {
		return GenerationPolicy{}, err
	}
	return GenerationPolicy{Definition: compiled.Definition(), Target: target, Policy: compiled}, nil
}

// 全能参考的两条路径共享默认参数。首尾帧必须显式指定模式，且不接受画幅参数。
func miniMaxVideoMode(key string, kinds, ratios []string) (GenerationPolicyMode, error) {
	fields := map[string]any{
		"resolution": map[string]any{"type": "string", "enum": runningHubVideoResolutions()},
		"duration":   map[string]any{"type": "string", "enum": runningHubVideoDurations()},
	}
	params := map[string]any{"type": "object", "additionalProperties": false, "properties": fields}
	defaults := map[string]json.RawMessage{"resolution": json.RawMessage(`"2K"`), "duration": json.RawMessage(`"5"`)}
	if key == "image_to_video" {
		params["required"] = []string{"generation_mode"}
		fields["generation_mode"] = map[string]any{"type": "string", "enum": []string{"frames"}}
	} else {
		fields["generation_mode"] = map[string]any{"type": "string", "enum": []string{"reference"}}
		fields["aspect_ratio"] = map[string]any{"type": "string", "enum": ratios}
		defaults["generation_mode"] = json.RawMessage(`"reference"`)
		defaults["aspect_ratio"] = json.RawMessage(`"16:9"`)
	}
	schema, err := generationInputSchema(kinds, params)
	if err != nil {
		return GenerationPolicyMode{}, err
	}
	types := make(map[string]GenerationFactType, len(fields))
	for name := range fields {
		types[name] = GenerationFactType{Type: "string"}
	}
	return GenerationPolicyMode{
		Definition: GenerationModeDefinition{Key: key, Version: "1", Kind: GenerationVideo, InputSchema: schema},
		Parameters: types, Defaults: defaults, Pricing: []GenerationPriceComponent{}, Output: runningHubVideoOutputPolicy(),
	}, nil
}

func miniMaxImageMIMEs() []json.RawMessage {
	return []json.RawMessage{json.RawMessage(`"image/jpeg"`), json.RawMessage(`"image/png"`), json.RawMessage(`"image/webp"`)}
}

func miniMaxMultimodalRules() []GenerationConstraint {
	videoMIMEs := []json.RawMessage{json.RawMessage(`"video/mp4"`)}
	audioMIMEs := []json.RawMessage{json.RawMessage(`"audio/mpeg"`), json.RawMessage(`"audio/wav"`)}
	return []GenerationConstraint{
		{
			ID: "has_media_reference",
			Assert: GenerationCondition{
				Op: "any",
				Children: []GenerationCondition{
					{Op: "gte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationImage, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`1`)}},
					{Op: "gte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationVideo, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`1`)}},
					{Op: "gte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationAudio, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`1`)}},
				},
			},
		},
		{
			ID:     "reference_count",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationImage, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`9`)}},
		},
		{
			ID:     "reference_format",
			Assert: GenerationCondition{Op: "in", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "mime", Kind: GenerationImage, Role: "reference"}, Values: miniMaxImageMIMEs()},
		},
		{
			ID:     "reference_bytes",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "bytes", Kind: GenerationImage, Role: "reference", Unit: "byte"}, Values: []json.RawMessage{json.RawMessage(fmt.Sprint(runningHubVideoImageMaxBytes))}},
		},
		{
			ID:     "video_reference_count",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationVideo, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`3`)}},
		},
		{
			ID:     "video_reference_format",
			Assert: GenerationCondition{Op: "in", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "mime", Kind: GenerationVideo, Role: "reference"}, Values: videoMIMEs},
		},
		{
			ID:     "video_reference_bytes",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "bytes", Kind: GenerationVideo, Role: "reference", Unit: "byte"}, Values: []json.RawMessage{json.RawMessage(fmt.Sprint(runningHubVideoMaxBytes))}},
		},
		{
			ID:     "audio_reference_count",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationAudio, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`3`)}},
		},
		{
			ID:     "audio_reference_format",
			Assert: GenerationCondition{Op: "in", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "mime", Kind: GenerationAudio, Role: "reference"}, Values: audioMIMEs},
		},
		{
			ID:     "audio_reference_bytes",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "bytes", Kind: GenerationAudio, Role: "reference", Unit: "byte"}, Values: []json.RawMessage{json.RawMessage(fmt.Sprint(runningHubAudioMaxBytes))}},
		},
	}
}

func miniMaxFrameRules() []GenerationConstraint {
	return []GenerationConstraint{
		{
			ID:     "reference_image_min",
			Assert: GenerationCondition{Op: "gte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationImage, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`1`)}},
		},
		{
			ID:     "reference_count",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "count", Kind: GenerationImage, Role: "reference", Unit: "count"}, Values: []json.RawMessage{json.RawMessage(`2`)}},
		},
		{
			ID:     "reference_format",
			Assert: GenerationCondition{Op: "in", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "mime", Kind: GenerationImage, Role: "reference"}, Values: miniMaxImageMIMEs()},
		},
		{
			ID:     "reference_bytes",
			Assert: GenerationCondition{Op: "lte", Ref: GenerationValueRef{Source: "references", Aggregate: "each", Field: "bytes", Kind: GenerationImage, Role: "reference", Unit: "byte"}, Values: []json.RawMessage{json.RawMessage(fmt.Sprint(runningHubVideoImageMaxBytes))}},
		},
	}
}
