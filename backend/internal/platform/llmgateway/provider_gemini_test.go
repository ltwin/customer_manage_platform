package llmgateway_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

const geminiToolBody = `{"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[` +
	`{"thought":true,"text":"先查一下参考素材"},` +
	`{"text":"好的"},` +
	`{"thoughtSignature":"sig-fc-1","functionCall":{"id":"call_1","name":"search_assets","args":{"query":"逆光"}}}` +
	`]}}],"usageMetadata":{"promptTokenCount":120,"cachedContentTokenCount":64,"candidatesTokenCount":18,"thoughtsTokenCount":12,"totalTokenCount":150}}`

const geminiToolStream = `data: {"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"content":{"role":"model","parts":[{"text":""}]}}]}

data: {"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"content":{"role":"model","parts":[{"thought":true,"text":"先查"}]}}]}

data: {"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"content":{"role":"model","parts":[{"thought":true,"text":"一下参考素材"}]}}]}

data: {"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"好"}]}}]}

data: {"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"的"}]}}]}

data: {"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"content":{"role":"model","parts":[{"thoughtSignature":"sig-fc-1","functionCall":{"id":"call_1","name":"search_assets","args":{"query":"逆光"}}}]}}]}

data: {"responseId":"resp_g1","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[{"text":""}]}}],"usageMetadata":{"promptTokenCount":120,"cachedContentTokenCount":64,"candidatesTokenCount":18,"thoughtsTokenCount":12,"totalTokenCount":150}}
`

func geminiModel(f *protocolFixture, t *testing.T) llmgateway.ModelConfig {
	t.Helper()
	model := f.model(t, llmgateway.ProviderGoogleGemini)
	model.ReasoningEffort = "medium"
	model.Capability.ReasoningEfforts = []string{"low", "medium", "high", "xhigh"}
	model.Capability.ToolChoice = true
	model.Capability.JSONObject = true
	model.Capability.ImageInput = true
	return model
}

func invokeGemini(t *testing.T, model llmgateway.ModelConfig, chat llmgateway.ChatRequest, stream bool, sink llmgateway.Sink) (llmgateway.Result, error) {
	t.Helper()
	return llmgateway.NewGoogleGemini(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
		Model: model, Snapshot: snapshotFor(model), Chat: chat, Credential: "secret-value", Stream: stream, Sink: sink,
	})
}

func TestGeminiProtocolProducesTheSameCompleteResult(t *testing.T) {
	for _, stream := range []bool{false, true} {
		t.Run(map[bool]string{false: "single", true: "stream"}[stream], func(t *testing.T) {
			fixture := newProtocolFixture(t, func(w http.ResponseWriter, r *http.Request) {
				wantPath := "/v1beta/models/vendor-model:generateContent"
				wantQuery := ""
				if stream {
					wantPath = "/v1beta/models/vendor-model:streamGenerateContent"
					wantQuery = "alt=sse"
				}
				if r.URL.Path != wantPath || r.URL.RawQuery != wantQuery || r.Header.Get("Authorization") != "Bearer secret-value" {
					t.Errorf("request %s?%s auth=%q", r.URL.Path, r.URL.RawQuery, r.Header.Get("Authorization"))
				}
				if stream {
					w.Header().Set("Content-Type", "text/event-stream")
					_, _ = io.WriteString(w, geminiToolStream)
					return
				}
				_, _ = io.WriteString(w, geminiToolBody)
			})
			model := geminiModel(fixture, t)
			chat := toolRequest()
			chat.Messages = append([]llmgateway.Message{
				{Role: llmgateway.RoleSystem, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "你是摄影创作助手。"}}},
			}, chat.Messages...)
			chat.ToolChoice = "required"
			chat.ResponseFormat = "json_object"
			sink := &recordingSink{}

			result, err := invokeGemini(t, model, chat, stream, sink)
			if err != nil {
				t.Fatal(err)
			}
			if result.Text != "好的" || result.FinishReason != llmgateway.FinishToolCalls || !result.Consumable() {
				t.Fatalf("result %+v", result)
			}
			if len(result.ToolCalls) != 1 || result.ToolCalls[0].ID != "call_1" ||
				result.ToolCalls[0].Name != "search_assets" || string(result.ToolCalls[0].Arguments) != `{"query":"逆光"}` {
				t.Fatalf("tool calls %+v", result.ToolCalls)
			}
			// OutputTokens includes both candidatesTokenCount (18) and thoughtsTokenCount (12).
			if !result.Usage.Complete() || *result.Usage.InputTotalTokens != 120 || *result.Usage.InputCachedTokens != 64 ||
				*result.Usage.OutputTokens != 30 || *result.Usage.ReasoningTokens != 12 {
				t.Fatalf("usage %+v", result.Usage)
			}
			// Thought deltas must never reach the visible text sink.
			if stream && strings.Join(sink.deltas, "|") != "好|的" {
				t.Fatalf("deltas %q", sink.deltas)
			}
			if !strings.Contains(result.Reasoning, `"format":"google_gemini"`) || !strings.Contains(result.Reasoning, `"thoughtSignature":"sig-fc-1"`) {
				t.Fatalf("sealed reasoning %q", result.Reasoning)
			}
			if fixture.requests.Load() != 1 {
				t.Fatalf("%d attempts", fixture.requests.Load())
			}

			rawBody := fixture.body.Load().(string)
			if strings.Contains(rawBody, "secret-value") {
				t.Fatal("credential leaked into request body")
			}
			var sent struct {
				SystemInstruction struct {
					Parts []map[string]any `json:"parts"`
				} `json:"systemInstruction"`
				Contents []struct {
					Role  string           `json:"role"`
					Parts []map[string]any `json:"parts"`
				} `json:"contents"`
				Tools []struct {
					FunctionDeclarations []struct {
						Name                 string          `json:"name"`
						Description          string          `json:"description"`
						ParametersJSONSchema json.RawMessage `json:"parametersJsonSchema"`
					} `json:"functionDeclarations"`
				} `json:"tools"`
				ToolConfig struct {
					FunctionCallingConfig struct {
						Mode string `json:"mode"`
					} `json:"functionCallingConfig"`
				} `json:"toolConfig"`
				GenerationConfig struct {
					MaxOutputTokens  int    `json:"maxOutputTokens"`
					ResponseMimeType string `json:"responseMimeType"`
					ThinkingConfig   struct {
						ThinkingLevel string `json:"thinkingLevel"`
					} `json:"thinkingConfig"`
				} `json:"generationConfig"`
			}
			if err := json.Unmarshal([]byte(rawBody), &sent); err != nil {
				t.Fatal(err)
			}
			if len(sent.SystemInstruction.Parts) != 1 || sent.SystemInstruction.Parts[0]["text"] != "你是摄影创作助手。" {
				t.Fatalf("systemInstruction %+v", sent.SystemInstruction)
			}
			if len(sent.Contents) != 1 || sent.Contents[0].Role != "user" {
				t.Fatalf("contents %+v", sent.Contents)
			}
			if len(sent.Tools) != 1 || len(sent.Tools[0].FunctionDeclarations) != 1 ||
				sent.Tools[0].FunctionDeclarations[0].Name != "search_assets" ||
				!strings.Contains(string(sent.Tools[0].FunctionDeclarations[0].ParametersJSONSchema), `"additionalProperties":false`) {
				t.Fatalf("tools %+v", sent.Tools)
			}
			if sent.ToolConfig.FunctionCallingConfig.Mode != "ANY" {
				t.Fatalf("toolConfig mode %q", sent.ToolConfig.FunctionCallingConfig.Mode)
			}
			if sent.GenerationConfig.MaxOutputTokens != 256 ||
				sent.GenerationConfig.ResponseMimeType != "application/json" ||
				sent.GenerationConfig.ThinkingConfig.ThinkingLevel != "MEDIUM" {
				t.Fatalf("generationConfig %+v", sent.GenerationConfig)
			}
		})
	}
}

func TestGeminiThoughtSignatureReplayMergesStreamAndIsolatesDeployments(t *testing.T) {
	// Trailing empty-text part carrying thoughtSignature (the real AiCodeWith
	// streaming shape) must merge onto the visible text part so replay never
	// sends an invalid empty-text part.
	const trailingSigStream = `data: {"responseId":"resp_t1","modelVersion":"gemini-4-hydrogen-sonar","candidates":[{"index":0,"content":{"role":"model","parts":[{"text":""}]}}]}

data: {"responseId":"resp_t1","modelVersion":"gemini-4-hydrogen-sonar","candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"查一下"}]}}]}

data: {"responseId":"resp_t1","modelVersion":"gemini-4-hydrogen-sonar","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[{"text":"","thoughtSignature":"sig-text-merged"}]}}],"usageMetadata":{"promptTokenCount":50,"candidatesTokenCount":3,"thoughtsTokenCount":10,"totalTokenCount":63}}
`
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, trailingSigStream)
	})
	model := geminiModel(fixture, t)
	model.RequestModelID = "gemini-4-hydrogen"
	model.AcceptedModelIDs = []string{"gemini-4-hydrogen", "gemini-4-hydrogen-sonar"}

	firstText, err := invokeGemini(t, model, textRequest("chat"), true, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Proto3 omits cachedContentTokenCount when 0; InputCachedTokens must settle as 0.
	if !firstText.Usage.Complete() || *firstText.Usage.InputTotalTokens != 50 || *firstText.Usage.InputCachedTokens != 0 || *firstText.Usage.OutputTokens != 13 {
		t.Fatalf("proto3 zero-cache usage %+v", firstText.Usage)
	}

	// Parallel function calls + trailing empty text part.
	const parallelBody = `{"responseId":"resp_p1","modelVersion":"gemini-4-hydrogen-sonar","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[` +
		`{"thoughtSignature":"sig-par-1","functionCall":{"id":"fc_1","name":"search_assets","args":{"query":"逆光","limit":2}}},` +
		`{"functionCall":{"id":"fc_2","name":"search_assets","args":{"query":"侧光"}}},` +
		`{"text":""}` +
		`]}}],"usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":20,"totalTokenCount":120}}`
	parFixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, parallelBody)
	})
	parModel := geminiModel(parFixture, t)
	parModel.DeploymentKey = model.DeploymentKey
	parModel.RequestModelID = "gemini-4-hydrogen"
	parModel.AcceptedModelIDs = []string{"gemini-4-hydrogen", "gemini-4-hydrogen-sonar"}

	parResult, err := invokeGemini(t, parModel, toolRequest(), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(parResult.ToolCalls) != 2 || parResult.FinishReason != llmgateway.FinishToolCalls {
		t.Fatalf("parallel result %+v", parResult)
	}

	imgBytes := []byte("fake-png-bytes")
	imgBlock := llmgateway.Block{
		Kind: llmgateway.BlockImageInput,
		Image: &llmgateway.ImageInput{
			RevisionID: "ccrv_1",
			Digest:     "sha256-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
			MIME:       "image/png",
			ByteSize:   int64(len(imgBytes)),
			Open:       func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(imgBytes)), nil },
		},
	}

	chat := toolRequest()
	chat.ToolChoice = ""
	chat.Messages = []llmgateway.Message{
		{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "找参考"}, imgBlock}},
		// Turn 1: text with merged trailing signature (replayed).
		{Role: llmgateway.RoleAssistant, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: firstText.Text}}, Reasoning: firstText.Reasoning},
		{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "同时搜两种光"}}},
		// Turn 2: parallel calls with signature on first call (replayed, empty text dropped).
		{Role: llmgateway.RoleAssistant, ToolCalls: parResult.ToolCalls, Reasoning: parResult.Reasoning},
		{Role: llmgateway.RoleTool, ToolCallID: "fc_1", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "一张图"}, imgBlock}},
		{Role: llmgateway.RoleTool, ToolCallID: "fc_2", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "两张图"}}},
		// Turn 3: edited words must drop stale signature.
		{Role: llmgateway.RoleAssistant, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "改过的话"}}, Reasoning: firstText.Reasoning},
		{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "总结一下"}}},
	}
	if err := chat.Validate(); err != nil {
		t.Fatal(err)
	}
	if _, err := invokeGemini(t, parModel, chat, false, nil); err != nil {
		t.Fatal(err)
	}
	raw := parFixture.body.Load().(string)
	var sent struct {
		Contents []struct {
			Role  string           `json:"role"`
			Parts []map[string]any `json:"parts"`
		} `json:"contents"`
	}
	if err := json.Unmarshal([]byte(raw), &sent); err != nil {
		t.Fatal(err)
	}
	// user, model(text+sig), user, model(2 calls, sig on 1st), user(2 merged functionResponses), model(edited, no sig), user.
	if len(sent.Contents) != 7 {
		t.Fatalf("contents count %d, want 7: %s", len(sent.Contents), raw)
	}
	// Verify no empty-text part exists anywhere in replayed model turns.
	for ci, c := range sent.Contents {
		for pi, p := range c.Parts {
			if txt, hasText := p["text"]; hasText && txt == "" {
				t.Fatalf("contents[%d].parts[%d] has empty text: %s", ci, pi, raw)
			}
		}
	}
	// Turn 0 user carries inlineData image.
	inline := sent.Contents[0].Parts[1]["inlineData"].(map[string]any)
	if inline["mimeType"] != "image/png" || inline["data"] != base64.StdEncoding.EncodeToString(imgBytes) {
		t.Fatalf("user inlineData %v", inline)
	}
	// Turn 1 model has merged text + thoughtSignature.
	if len(sent.Contents[1].Parts) != 1 || sent.Contents[1].Parts[0]["text"] != "查一下" || sent.Contents[1].Parts[0]["thoughtSignature"] != "sig-text-merged" {
		t.Fatalf("turn 1 replay %+v", sent.Contents[1].Parts)
	}
	// Turn 3 model has exactly 2 functionCall parts (empty text dropped) with signature on first.
	if len(sent.Contents[3].Parts) != 2 || sent.Contents[3].Parts[0]["thoughtSignature"] != "sig-par-1" {
		t.Fatalf("turn 3 parallel replay %+v", sent.Contents[3].Parts)
	}
	// Turn 4 user merges both parallel functionResponses, first carrying multimodal parts + $ref.
	if sent.Contents[4].Role != "user" || len(sent.Contents[4].Parts) != 2 {
		t.Fatalf("parallel tool responses not merged: %+v", sent.Contents[4])
	}
	fr0 := sent.Contents[4].Parts[0]["functionResponse"].(map[string]any)
	if fr0["name"] != "search_assets" || fr0["id"] != "fc_1" || len(fr0["parts"].([]any)) != 1 {
		t.Fatalf("multimodal functionResponse %+v", fr0)
	}
	fr1 := sent.Contents[4].Parts[1]["functionResponse"].(map[string]any)
	if fr1["name"] != "search_assets" || fr1["id"] != "fc_2" {
		t.Fatalf("second functionResponse %+v", fr1)
	}
	// Turn 5 edited assistant turn must NOT carry stale signature.
	if _, hasSig := sent.Contents[5].Parts[0]["thoughtSignature"]; hasSig {
		t.Fatalf("edited turn replayed stale signature: %+v", sent.Contents[5])
	}

	// Another deployment must never receive this deployment's thought signatures.
	otherDep := parModel
	otherDep.DeploymentKey = "other/api/gemini-4-hydrogen"
	if _, err := invokeGemini(t, otherDep, chat, false, nil); err != nil {
		t.Fatal(err)
	}
	if otherRaw := parFixture.body.Load().(string); strings.Contains(otherRaw, "sig-text-merged") || strings.Contains(otherRaw, "sig-par-1") {
		t.Fatalf("thoughtSignature leaked to another deployment: %s", otherRaw)
	}

	// DeepSeek thinking deployment must treat Gemini sealed reasoning as opaque and send empty reasoning_content.
	deepseek := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"id":"r","model":"vendor-model","choices":[{"index":0,"finish_reason":"stop","message":{"content":"好"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}`)
	})
	dsModel := deepseek.model(t, llmgateway.ProviderOpenAICompatible)
	dsModel.Thinking = "enabled"
	dsChat := toolRequestWithoutChoice()
	dsChat.Messages = append(dsChat.Messages,
		llmgateway.Message{Role: llmgateway.RoleAssistant, Reasoning: parResult.Reasoning, ToolCalls: parResult.ToolCalls},
		llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "fc_1", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "a"}}},
		llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "fc_2", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "b"}}},
	)
	if _, err := llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
		Model: dsModel, Snapshot: snapshotFor(dsModel), Chat: dsChat, Credential: "k",
	}); err != nil {
		t.Fatal(err)
	}
	if dsRaw := deepseek.body.Load().(string); strings.Contains(dsRaw, "sig-par-1") || strings.Contains(dsRaw, "google_gemini") {
		t.Fatalf("sealed Gemini reasoning leaked to DeepSeek: %s", dsRaw)
	}
}

func TestGeminiSynthesizesIDWhenFunctionCallOmitsIt(t *testing.T) {
	const noIDBody = `{"responseId":"resp_noid","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[` +
		`{"thoughtSignature":"sig-noid","functionCall":{"name":"search_assets","args":{"query":"夜景"}}}` +
		`]}}],"usageMetadata":{"promptTokenCount":40,"candidatesTokenCount":10,"totalTokenCount":50}}`
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, noIDBody)
	})
	model := geminiModel(fixture, t)
	first, err := invokeGemini(t, model, toolRequest(), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.ToolCalls) != 1 || first.ToolCalls[0].ID == "" {
		t.Fatalf("expected synthesized non-empty call id, got %+v", first.ToolCalls)
	}
	chat := toolRequest()
	chat.ToolChoice = ""
	chat.Messages = append(chat.Messages,
		llmgateway.Message{Role: llmgateway.RoleAssistant, ToolCalls: first.ToolCalls, Reasoning: first.Reasoning},
		llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: first.ToolCalls[0].ID, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "无结果"}}},
	)
	if _, err := invokeGemini(t, model, chat, false, nil); err != nil {
		t.Fatal(err)
	}
	var sent struct {
		Contents []struct {
			Role  string           `json:"role"`
			Parts []map[string]any `json:"parts"`
		} `json:"contents"`
	}
	if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
		t.Fatal(err)
	}
	// Replayed functionCall and matching functionResponse both omit wire id when upstream omitted it.
	fc := sent.Contents[1].Parts[0]["functionCall"].(map[string]any)
	fr := sent.Contents[2].Parts[0]["functionResponse"].(map[string]any)
	if _, hasID := fc["id"]; hasID {
		t.Fatalf("replayed functionCall unexpectedly sent id: %+v", fc)
	}
	if _, hasID := fr["id"]; hasID || fr["name"] != "search_assets" {
		t.Fatalf("functionResponse %+v", fr)
	}
	if sent.Contents[1].Parts[0]["thoughtSignature"] != "sig-noid" {
		t.Fatalf("thoughtSignature lost on id-less replay: %+v", sent.Contents[1].Parts[0])
	}
}

func TestGeminiReplaysThoughtSignatureAfterCallerRewritesCallIDsAndTrimsText(t *testing.T) {
	cases := []struct {
		name         string
		responseBody string
		wantWireIDs  []string
	}{
		{
			name: "upstream ids preserved while caller projects step ids",
			responseBody: `{"responseId":"resp_rw1","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[` +
				`{"thought":true,"text":"先查两组素材"},` +
				`{"text":" 好的，我先查一下。\n"},` +
				`{"thoughtSignature":"sig-rw-1","functionCall":{"id":"fc_up_1","name":"search_assets","args":{"query":"逆光"}}},` +
				`{"functionCall":{"id":"fc_up_2","name":"search_assets","args":{"query":"侧光"}}}` +
				`]}}],"usageMetadata":{"promptTokenCount":50,"candidatesTokenCount":20,"thoughtsTokenCount":10,"totalTokenCount":80}}`,
			wantWireIDs: []string{"fc_up_1", "fc_up_2"},
		},
		{
			name: "upstream omits ids while caller projects step ids",
			responseBody: `{"responseId":"resp_rw2","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[` +
				`{"text":"\n正在搜索 "},` +
				`{"thoughtSignature":"sig-rw-2","functionCall":{"name":"search_assets","args":{"query":"逆光"}}},` +
				`{"functionCall":{"name":"search_assets","args":{"query":"侧光"}}}` +
				`]}}],"usageMetadata":{"promptTokenCount":50,"candidatesTokenCount":20,"thoughtsTokenCount":10,"totalTokenCount":80}}`,
			wantWireIDs: []string{"", ""},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, tc.responseBody)
			})
			model := geminiModel(fixture, t)
			first, err := invokeGemini(t, model, toolRequest(), false, nil)
			if err != nil {
				t.Fatal(err)
			}
			if len(first.ToolCalls) != 2 || first.Reasoning == "" {
				t.Fatalf("unexpected first turn: %+v", first)
			}

			// Mimic creativeagent: rewrite call IDs to durable step_index IDs
			// (runtime.go) and trim surrounding whitespace on persisted text
			// (execute.go).
			rewrittenCalls := []llmgateway.ToolCall{
				{ID: "step_42_0", Index: 0, Name: first.ToolCalls[0].Name, Arguments: first.ToolCalls[0].Arguments},
				{ID: "step_42_1", Index: 1, Name: first.ToolCalls[1].Name, Arguments: first.ToolCalls[1].Arguments},
			}
			chat := toolRequest()
			chat.ToolChoice = ""
			chat.Messages = append(chat.Messages,
				llmgateway.Message{
					Role:      llmgateway.RoleAssistant,
					Blocks:    []llmgateway.Block{{Kind: llmgateway.BlockText, Text: strings.TrimSpace(first.Text)}},
					ToolCalls: rewrittenCalls,
					Reasoning: first.Reasoning,
				},
				llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "step_42_0", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "图1"}}},
				llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "step_42_1", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "图2"}}},
			)
			if _, err := invokeGemini(t, model, chat, false, nil); err != nil {
				t.Fatal(err)
			}

			var sent struct {
				Contents []struct {
					Role  string           `json:"role"`
					Parts []map[string]any `json:"parts"`
				} `json:"contents"`
			}
			if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
				t.Fatal(err)
			}
			if len(sent.Contents) != 3 {
				t.Fatalf("contents %d, want 3", len(sent.Contents))
			}
			var replayedSig string
			var replayedFC []map[string]any
			for _, part := range sent.Contents[1].Parts {
				if sig, _ := part["thoughtSignature"].(string); sig != "" {
					replayedSig = sig
				}
				if fc, ok := part["functionCall"].(map[string]any); ok {
					replayedFC = append(replayedFC, fc)
				}
			}
			if replayedSig == "" || len(replayedFC) != 2 {
				t.Fatalf("signature or calls lost on rewritten-id replay: %+v", sent.Contents[1].Parts)
			}
			if len(sent.Contents[2].Parts) != 2 {
				t.Fatalf("expected 2 merged functionResponse parts, got %+v", sent.Contents[2].Parts)
			}
			for i, wantID := range tc.wantWireIDs {
				gotFCID, hasFCID := replayedFC[i]["id"]
				fr := sent.Contents[2].Parts[i]["functionResponse"].(map[string]any)
				gotFRID, hasFRID := fr["id"]
				if wantID == "" {
					if hasFCID || hasFRID {
						t.Fatalf("call %d unexpectedly sent wire id fc=%v fr=%v", i, gotFCID, gotFRID)
					}
				} else if gotFCID != wantID || gotFRID != wantID {
					t.Fatalf("call %d wire id mismatch fc=%v fr=%v want=%s", i, gotFCID, gotFRID, wantID)
				}
			}

			// Tampering with tool arguments must still strip the sealed signature.
			tampered := chat
			tampered.Messages = slices.Clone(chat.Messages)
			tampered.Messages[1].ToolCalls = []llmgateway.ToolCall{
				{ID: "step_42_0", Index: 0, Name: first.ToolCalls[0].Name, Arguments: json.RawMessage(`{"query":"改过"}`)},
				rewrittenCalls[1],
			}
			if _, err := invokeGemini(t, model, tampered, false, nil); err != nil {
				t.Fatal(err)
			}
			if raw := fixture.body.Load().(string); strings.Contains(raw, "sig-rw-") {
				t.Fatalf("tampered args still replayed signature: %s", raw)
			}
		})
	}
}

func TestGeminiSinglePreservesDistinctPartBoundaries(t *testing.T) {
	const body = `{"responseId":"resp_parts","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[` +
		`{"text":"A"},{"text":"B","thoughtSignature":"sig-b"}` +
		`]}}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":4,"thoughtsTokenCount":2,"totalTokenCount":16}}`
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, body)
	})
	model := geminiModel(fixture, t)
	first, err := invokeGemini(t, model, textRequest("m"), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if first.Text != "AB" {
		t.Fatalf("text %q, want AB", first.Text)
	}
	next := textRequest("m")
	next.Messages = append(next.Messages,
		llmgateway.Message{Role: llmgateway.RoleAssistant, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: first.Text}}, Reasoning: first.Reasoning},
		llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "继续"}}},
	)
	if _, err := invokeGemini(t, model, next, false, nil); err != nil {
		t.Fatal(err)
	}
	var sent struct {
		Contents []struct {
			Parts []map[string]any `json:"parts"`
		} `json:"contents"`
	}
	if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
		t.Fatal(err)
	}
	parts := sent.Contents[1].Parts
	if len(parts) != 2 || parts[0]["text"] != "A" || parts[0]["thoughtSignature"] != nil ||
		parts[1]["text"] != "B" || parts[1]["thoughtSignature"] != "sig-b" {
		t.Fatalf("single-response part boundaries not preserved: %+v", parts)
	}
}

func TestGeminiStreamInvalidArgumentAndCredentialRedaction(t *testing.T) {
	t.Run("in-stream 400 is invalid_request with redacted credential", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"error\":{\"code\":400,\"status\":\"INVALID_ARGUMENT\",\"message\":\"bad schema for Bearer secret-value\"}}\n\n")
		})
		_, err := invokeGemini(t, geminiModel(fixture, t), toolRequest(), true, nil)
		var providerErr *llmgateway.ProviderError
		if !errors.As(err, &providerErr) || providerErr.Outcome != llmgateway.OutcomeUnknown ||
			providerErr.Class != "invalid_request" || providerErr.StatusCode != http.StatusBadRequest {
			t.Fatalf("got err %v, want unknown/invalid_request/400", err)
		}
		if strings.Contains(providerErr.Detail, "secret-value") || !strings.Contains(providerErr.Detail, "bad schema") {
			t.Fatalf("unexpected detail: %q", providerErr.Detail)
		}
	})

	t.Run("in-stream 503 stays stream_error", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "data: {\"error\":{\"code\":503,\"status\":\"UNAVAILABLE\",\"message\":\"overloaded\"}}\n\n")
		})
		_, err := invokeGemini(t, geminiModel(fixture, t), toolRequest(), true, nil)
		var providerErr *llmgateway.ProviderError
		if !errors.As(err, &providerErr) || providerErr.Outcome != llmgateway.OutcomeUnknown ||
			providerErr.Class != "stream_error" || providerErr.StatusCode != http.StatusServiceUnavailable {
			t.Fatalf("got err %v, want unknown/stream_error/503", err)
		}
	})

	t.Run("http 400 redacts echoed credential while keeping diagnostics", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = io.WriteString(w, `{"error":{"code":400,"message":"rejected header Bearer secret-value due to invalid field"}}`)
		})
		_, err := invokeGemini(t, geminiModel(fixture, t), toolRequest(), false, nil)
		var providerErr *llmgateway.ProviderError
		if !errors.As(err, &providerErr) || providerErr.Outcome != llmgateway.OutcomeRejected ||
			providerErr.Class != "invalid_request" || providerErr.StatusCode != http.StatusBadRequest {
			t.Fatalf("got err %v, want rejected/invalid_request/400", err)
		}
		if strings.Contains(err.Error(), "secret-value") || !strings.Contains(providerErr.Detail, "invalid field") {
			t.Fatalf("unexpected detail: %q", providerErr.Detail)
		}
	})
}

func TestGeminiUnfinishedBlockedAndErrorResponses(t *testing.T) {
	cases := []struct {
		name, body string
		stream     bool
		finish     llmgateway.FinishReason
		outcome    llmgateway.Outcome
	}{
		{
			name:   "max_tokens truncates",
			finish: llmgateway.FinishLength,
			body:   `{"responseId":"r1","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"MAX_TOKENS","content":{"role":"model","parts":[{"text":"半句"},{"functionCall":{"id":"c1","name":"search_assets","args":{"query":"a"}}}]}}],"usageMetadata":{"promptTokenCount":10,"thoughtsTokenCount":256,"totalTokenCount":266}}`,
		},
		{
			name:   "safety candidate refusal",
			finish: llmgateway.FinishRefused,
			body:   `{"responseId":"r2","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"SAFETY","content":{"role":"model","parts":[]}}],"usageMetadata":{"promptTokenCount":10,"totalTokenCount":10}}`,
		},
		{
			name:   "prompt blocked refusal",
			finish: llmgateway.FinishRefused,
			body:   `{"responseId":"r3","modelVersion":"vendor-model","promptFeedback":{"blockReason":"SAFETY"},"usageMetadata":{"promptTokenCount":10,"totalTokenCount":10}}`,
		},
		{
			name:   "malformed function call finish",
			finish: llmgateway.FinishError,
			body:   `{"responseId":"r4","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"MALFORMED_FUNCTION_CALL","content":{"role":"model","parts":[]}}]}`,
		},
		{
			name:    "unterminated stream",
			stream:  true,
			outcome: llmgateway.OutcomeUnknown,
			body:    "data: {\"responseId\":\"r5\",\"modelVersion\":\"vendor-model\",\"candidates\":[{\"index\":0,\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"半\"}]}}]}\n\n",
		},
		{
			name:    "mid-stream error object",
			stream:  true,
			outcome: llmgateway.OutcomeUnknown,
			body:    "data: {\"error\":{\"code\":503,\"message\":\"overloaded\",\"status\":\"UNAVAILABLE\"}}\n\n",
		},
		{
			name:    "silent model switch",
			outcome: llmgateway.OutcomeProtocol,
			body:    `{"responseId":"r6","modelVersion":"gemini-2.5-flash","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[{"text":"hi"}]}}]}`,
		},
		{
			name:    "extra candidate index",
			outcome: llmgateway.OutcomeProtocol,
			body:    `{"responseId":"r7","modelVersion":"vendor-model","candidates":[{"index":0,"finishReason":"STOP","content":{"role":"model","parts":[{"text":"a"}]}},{"index":1,"finishReason":"STOP","content":{"role":"model","parts":[{"text":"b"}]}}]}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				if tc.stream {
					w.Header().Set("Content-Type", "text/event-stream")
				}
				_, _ = io.WriteString(w, tc.body)
			})
			result, err := invokeGemini(t, geminiModel(fixture, t), toolRequest(), tc.stream, nil)
			if tc.outcome != "" {
				var providerErr *llmgateway.ProviderError
				if !errors.As(err, &providerErr) || providerErr.Outcome != tc.outcome {
					t.Fatalf("got err %v, want outcome %s", err, tc.outcome)
				}
				return
			}
			if err != nil || result.FinishReason != tc.finish || result.Consumable() {
				t.Fatalf("result %+v err %v", result, err)
			}
			if tc.name == "max_tokens truncates" {
				if result.Usage.OutputTokens == nil || *result.Usage.OutputTokens != 256 || *result.Usage.ReasoningTokens != 256 {
					t.Fatalf("thoughts-only output usage %+v", result.Usage)
				}
			}
			if tc.name == "prompt blocked refusal" {
				if !result.Usage.Complete() || *result.Usage.OutputTokens != 0 {
					t.Fatalf("blocked usage %+v", result.Usage)
				}
			}
		})
	}
}

func TestGeminiModelsAreListedWithTheirLimits(t *testing.T) {
	catalog, err := llmgateway.DefaultCatalog(func(env string) (string, bool) {
		return "test-key", env == "AICODEWITH_API_KEY"
	})
	if err != nil {
		t.Fatal(err)
	}
	wantEfforts := []string{"low", "medium", "high", "xhigh"}
	for _, tc := range []struct {
		key      string
		name     string
		accepted []string
		rate     llmgateway.Rate
	}{
		{
			key:      "gemini-4-hydrogen",
			name:     "Gemini 4 Hydrogen",
			accepted: []string{"gemini-4-hydrogen", "gemini-4-hydrogen-sonar"},
			rate:     llmgateway.Rate{InputCached: 75_000, InputUncached: 1_500_000, Output: 7_500_000},
		},
		{
			key:      "gemini-4-neon",
			name:     "Gemini 4 Neon",
			accepted: []string{"gemini-4-neon"},
			rate:     llmgateway.Rate{InputCached: 300_000, InputUncached: 3_000_000, Output: 15_000_000},
		},
	} {
		model, err := catalog.Model(tc.key)
		if err != nil {
			t.Fatal(err)
		}
		if model.DisplayName != tc.name ||
			model.Provider != llmgateway.ProviderGoogleGemini ||
			model.BaseURL != "https://api.aicodewith.ai/gemini_cli" ||
			model.RequestModelID != tc.key ||
			model.VendorKey != "aicodewith" ||
			model.DeploymentKey != "aicodewith/api/"+tc.key ||
			!model.HandsBackReasoning() {
			t.Fatalf("%s: %+v", tc.key, model)
		}
		if !slices.Equal(model.AcceptedModelIDs, tc.accepted) {
			t.Fatalf("%s accepted %v, want %v", tc.key, model.AcceptedModelIDs, tc.accepted)
		}
		if !model.Capability.ImageInput || !model.Capability.ToolCalling || !model.Capability.ToolChoice ||
			model.Capability.JSONObject || model.Capability.Temperature ||
			model.Capability.ContextTokens != 1_048_576 || model.Capability.MaxOutputTokens != 65_536 ||
			model.InputWindowTokens() != 256_000 ||
			!slices.Equal(model.Capability.ReasoningEfforts, wantEfforts) || model.ReasoningEffort != "medium" {
			t.Fatalf("%s capability %+v", tc.key, model.Capability)
		}
		if got := model.Price.UpperBound(); got != tc.rate {
			t.Fatalf("%s price %+v, want %+v", tc.key, got, tc.rate)
		}
		// Temperature (ignored by Gemini 3.6+) and json_object (hangs on
		// AiCodeWith /gemini_cli) are refused upfront.
		for name, mutate := range map[string]func(*llmgateway.ChatRequest){
			"temperature": func(c *llmgateway.ChatRequest) { v := 0.3; c.Temperature = &v },
			"json_object": func(c *llmgateway.ChatRequest) { c.ResponseFormat = "json_object" },
		} {
			req := textRequest(tc.key)
			mutate(&req)
			if err := llmgateway.CheckCapability(req, model); !errors.Is(err, llmgateway.ErrCapability) {
				t.Fatalf("%s accepted %s: %v", tc.key, name, err)
			}
		}
	}

	// Catalog validation must reject Gemini deployments declaring efforts the
	// Gemini thinkingLevel enum does not support.
	for _, badEffort := range []string{"none", "max"} {
		dep := routedDeployment("bad-gemini", "aicodewith")
		dep.Provider = llmgateway.ProviderGoogleGemini
		dep.ReasoningEffort = badEffort
		dep.Capability.ReasoningEfforts = []string{badEffort}
		m := routedModel("bad-gemini")
		m.Capability.ReasoningEfforts = []string{badEffort}
		m.DefaultReasoningEffort = badEffort
		if _, err := llmgateway.NewRoutedCatalog("bad-cat", "USD", []llmgateway.Model{m}, []llmgateway.Deployment{dep}); !errors.Is(err, llmgateway.ErrValidation) {
			t.Fatalf("expected validation error for gemini effort %q, got %v", badEffort, err)
		}
	}
}
