package llmgateway

import "encoding/json"

const generationPromptLimit = 16000

// GenerationPolicy 绑定一个逻辑模型在一个部署上的已编译能力、费用规则和 Adapter 版本。
type GenerationPolicy struct {
	Definition GenerationPolicyDefinition
	Target     GenerationPolicyTarget
	Policy     *CompiledGenerationPolicy
}

// ImagePolicy 保留既有生图调用方的类型别名；新代码可直接使用 GenerationPolicy。
type ImagePolicy = GenerationPolicy

// generationInputSchema 共用生成输入信封，允许的参考种类与参数能力由各模型模式定义。
func generationInputSchema(referenceKinds []string, parameters map[string]any) (json.RawMessage, error) {
	reference := map[string]any{
		"type": "object", "additionalProperties": false,
		"required": []string{"role", "revision_id", "digest", "kind", "mime", "byte_size"},
		"properties": map[string]any{
			"role":        map[string]any{"type": "string", "enum": []string{"reference"}},
			"kind":        map[string]any{"type": "string", "enum": referenceKinds},
			"revision_id": map[string]any{"type": "string"},
			"digest":      map[string]any{"type": "string"},
			"mime":        map[string]any{"type": "string"},
			"byte_size":   map[string]any{"type": "integer"},
		},
	}
	return json.Marshal(map[string]any{
		"type": "object", "additionalProperties": false,
		"required": []string{"prompt", "parameters"},
		"properties": map[string]any{
			"prompt":     map[string]any{"type": "string", "minLength": 1, "maxLength": generationPromptLimit},
			"parameters": parameters,
			"references": map[string]any{"type": "array", "maxItems": 50, "items": reference},
		},
	})
}

// imageGenerationInputSchema 共用生图输入信封，文字参考通过句内引用编入提示词。
func imageGenerationInputSchema(parameters map[string]any) (json.RawMessage, error) {
	return generationInputSchema([]string{"image", "text"}, parameters)
}
