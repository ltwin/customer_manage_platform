package llmgateway_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// protocolFixture serves one fake deployment and counts real attempts, so a
// hidden SDK or transport retry would be visible as a second request.
type protocolFixture struct {
	server   *httptest.Server
	requests atomic.Int64
	body     atomic.Value
}

func newProtocolFixture(t *testing.T, handler func(w http.ResponseWriter, r *http.Request)) *protocolFixture {
	t.Helper()
	f := &protocolFixture{}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests.Add(1)
		raw, _ := io.ReadAll(r.Body)
		f.body.Store(string(raw))
		handler(w, r)
	}))
	t.Cleanup(f.server.Close)
	return f
}

func (f *protocolFixture) model(t *testing.T, provider llmgateway.ProviderKey) llmgateway.ModelConfig {
	t.Helper()
	return llmgateway.ModelConfig{ModelKey: "chat", Deployment: llmgateway.Deployment{
		Provider:         provider,
		DeploymentKey:    "dep-1",
		BaseURL:          f.server.URL,
		CredentialEnv:    "TEST_KEY",
		RequestModelID:   "vendor-model",
		AcceptedModelIDs: []string{"vendor-model"},
		Capability:       llmgateway.Capability{ToolCalling: true, ContextTokens: 10000, MaxOutputTokens: 1000},
		Price:            usablePrice(),
		QueryCapability:  "none",
		CancelCapability: "none",
		Enabled:          true,
	}}
}

func snapshotFor(model llmgateway.ModelConfig) llmgateway.ModelSnapshot {
	return llmgateway.ModelSnapshot{
		ModelKey: model.ModelKey, CatalogVersion: "cat-1", DeploymentKey: model.DeploymentKey,
		Provider: model.Provider, RequestModelID: model.RequestModelID,
		AcceptedModelIDs: model.AcceptedModelIDs, PriceVersion: model.Price.Version,
		Currency: "USD", MaxOutputTokens: model.Capability.MaxOutputTokens,
	}
}

func toolRequest() llmgateway.ChatRequest {
	r := textRequest("chat")
	r.Tools = []llmgateway.ToolDefinition{{
		Name: "search_assets", Description: "查参考", SchemaVersion: 1,
		InputSchema: json.RawMessage(okToolSchema),
	}}
	r.ToolChoice = "auto"
	return r
}

func invoke(t *testing.T, f *protocolFixture, provider llmgateway.Provider, key llmgateway.ProviderKey, stream bool) (llmgateway.Result, error) {
	t.Helper()
	model := f.model(t, key)
	return provider.Invoke(context.Background(), llmgateway.ProviderRequest{
		Model:      model,
		Snapshot:   snapshotFor(model),
		Chat:       toolRequest(),
		Credential: "secret-value",
		Stream:     stream,
	})
}

const openAIToolStream = `data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"role":"assistant","content":"好的"}}]}

data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"search_ass","arguments":"{\"que"}}]}}]}

data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"ets","arguments":"ry\":\"逆光\"}"}}]}}]}

data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}

data: {"id":"req-1","model":"vendor-model","choices":[],"usage":{"prompt_tokens":120,"completion_tokens":30,"prompt_cache_hit_tokens":64,"prompt_cache_miss_tokens":56,"total_tokens":150}}

data: [DONE]
`

const anthropicToolStream = `data: {"type":"message_start","message":{"id":"req-1","model":"vendor-model","usage":{"input_tokens":56,"cache_read_input_tokens":64}}}

data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}

data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"好的"}}

data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_1","name":"search_assets"}}

data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"que"}}

data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"ry\":\"逆光\"}"}}

data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":56,"cache_read_input_tokens":64,"output_tokens":30}}

data: {"type":"message_stop"}
`

// TestTwoProtocolsProduceTheSameCompleteResult is the contract-independence
// proof required before a first vendor may be enabled.
func TestTwoProtocolsProduceTheSameCompleteResult(t *testing.T) {
	openAI := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, openAIToolStream)
	})
	anthropic := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, anthropicToolStream)
	})

	client := llmgateway.NewHTTPClient(5 * time.Second)
	first, err := invoke(t, openAI, llmgateway.NewOpenAICompatible(client), llmgateway.ProviderOpenAICompatible, true)
	if err != nil {
		t.Fatalf("openai compatible: %v", err)
	}
	second, err := invoke(t, anthropic, llmgateway.NewAnthropicMessages(client, ""), llmgateway.ProviderAnthropicMessage, true)
	if err != nil {
		t.Fatalf("anthropic: %v", err)
	}

	for name, got := range map[string]llmgateway.Result{"openai": first, "anthropic": second} {
		if got.Text != "好的" {
			t.Fatalf("%s: text %q", name, got.Text)
		}
		if got.FinishReason != llmgateway.FinishToolCalls || !got.Consumable() {
			t.Fatalf("%s: finish %q", name, got.FinishReason)
		}
		if len(got.ToolCalls) != 1 {
			t.Fatalf("%s: %d tool calls", name, len(got.ToolCalls))
		}
		call := got.ToolCalls[0]
		if call.ID != "call_1" || call.Name != "search_assets" {
			t.Fatalf("%s: fragments were not reassembled: %+v", name, call)
		}
		var arguments struct {
			Query string `json:"query"`
		}
		if err := json.Unmarshal(call.Arguments, &arguments); err != nil || arguments.Query != "逆光" {
			t.Fatalf("%s: arguments %s (%v)", name, call.Arguments, err)
		}
		if got.Usage.InputTotalTokens == nil || *got.Usage.InputTotalTokens != 120 {
			t.Fatalf("%s: input tokens %+v", name, got.Usage.InputTotalTokens)
		}
		if got.Usage.InputCachedTokens == nil || *got.Usage.InputCachedTokens != 64 {
			t.Fatalf("%s: cached tokens %+v", name, got.Usage.InputCachedTokens)
		}
		if got.Usage.OutputTokens == nil || *got.Usage.OutputTokens != 30 {
			t.Fatalf("%s: output tokens %+v", name, got.Usage.OutputTokens)
		}
	}
}

func TestCredentialNeverAppearsInTheRequestBody(t *testing.T) {
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret-value" {
			t.Errorf("credential must travel in the auth header, got %q", r.Header.Get("Authorization"))
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, openAIToolStream)
	})
	if _, err := invoke(t, fixture, llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)), llmgateway.ProviderOpenAICompatible, true); err != nil {
		t.Fatal(err)
	}
	if body, _ := fixture.body.Load().(string); strings.Contains(body, "secret-value") {
		t.Fatal("credential leaked into the request payload")
	}
}

func TestTruncatedAnswerNeverBecomesAnExecutableToolCall(t *testing.T) {
	// The arguments happen to be valid JSON, but the answer was cut off.
	const truncated = `{"id":"req-1","model":"vendor-model","choices":[{"index":0,"finish_reason":"length","message":{"content":"","tool_calls":[{"id":"call_1","type":"function","function":{"name":"search_assets","arguments":"{\"query\":\"a\"}"}}]}}],"usage":{"prompt_tokens":10,"completion_tokens":1000}}`
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, truncated)
	})
	result, err := invoke(t, fixture, llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)), llmgateway.ProviderOpenAICompatible, false)
	if err != nil {
		t.Fatal(err)
	}
	if result.FinishReason != llmgateway.FinishLength {
		t.Fatalf("finish %q", result.FinishReason)
	}
	if result.Consumable() {
		t.Fatal("a length-truncated answer must never produce tool steps")
	}
}

func TestUnterminatedStreamIsUnknownNotSuccess(t *testing.T) {
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, `data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"content":"部分"}}]}`+"\n\n")
	})
	_, err := invoke(t, fixture, llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)), llmgateway.ProviderOpenAICompatible, true)
	var providerErr *llmgateway.ProviderError
	if !errors.As(err, &providerErr) || providerErr.Outcome != llmgateway.OutcomeUnknown {
		t.Fatalf("an interrupted stream must stay unknown, got %v", err)
	}
	if providerErr.Retryable() {
		t.Fatal("unknown must never be retried automatically")
	}
}

// A connection that breaks in the middle of an event leaves half a line
// behind. That is a lost stream, not a provider answering outside the
// contract: it must read as a transport failure, never as malformed_chunk.
// The events that arrived whole before the cut still reach the sink.
func TestStreamCutMidEventIsTransportNotMalformed(t *testing.T) {
	for _, tc := range []struct {
		name, cut string
		key       llmgateway.ProviderKey
		provider  func(*http.Client) llmgateway.Provider
	}{
		{"openai", `data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"content":"好的"}}]}` + "\n\n" +
			`data: {"id":"req-1","model":"vendor-model","choi`,
			llmgateway.ProviderOpenAICompatible, func(c *http.Client) llmgateway.Provider { return llmgateway.NewOpenAICompatible(c) }},
		{"anthropic", `data: {"type":"message_start","message":{"id":"req-1","model":"vendor-model"}}` + "\n\n" +
			`data: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}` + "\n\n" +
			`data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"好的"}}` + "\n\n" +
			`data: {"type":"content_block_st`,
			llmgateway.ProviderAnthropicMessage, func(c *http.Client) llmgateway.Provider { return llmgateway.NewAnthropicMessages(c, "") }},
		{"responses", `data: {"type":"response.output_text.delta","delta":"好的"}` + "\n\n" +
			`data: {"type":"response.function_call_arguments.delta","delta":"{\"obj`,
			llmgateway.ProviderOpenAIResponses, func(c *http.Client) llmgateway.Provider { return llmgateway.NewOpenAIResponses(c) }},
		{"gemini", `data: {"responseId":"req-1","modelVersion":"vendor-model","candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"好的"}]}}]}` + "\n\n" +
			`data: {"responseId":"req-1","modelVersion":"vendor-mod`,
			llmgateway.ProviderGoogleGemini, func(c *http.Client) llmgateway.Provider { return llmgateway.NewGoogleGemini(c) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				flusher, ok := w.(http.Flusher)
				if !ok {
					t.Error("the test server cannot flush a partial stream")
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, tc.cut)
				flusher.Flush()
				panic(http.ErrAbortHandler) // drop the connection mid-line
			})
			model := fixture.model(t, tc.key)
			sink := &recordingSink{}
			_, err := tc.provider(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
				Model: model, Snapshot: snapshotFor(model), Chat: toolRequest(), Credential: "k", Stream: true, Sink: sink,
			})
			var providerErr *llmgateway.ProviderError
			if !errors.As(err, &providerErr) || providerErr.Outcome != llmgateway.OutcomeUnknown || providerErr.Class != "transport" {
				t.Fatalf("a stream cut mid-event must be a transport failure, got %v", err)
			}
			if got := strings.Join(sink.deltas, ""); got != "好的" {
				t.Fatalf("deltas before the cut %q", got)
			}
		})
	}
}

// A stream the server closes cleanly may still end its last line without a
// newline; that line is read as before.
func TestCleanStreamEndWithoutNewlineStillCompletes(t *testing.T) {
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, strings.TrimSuffix(openAIToolStream, "\n"))
	})
	result, err := invoke(t, fixture, llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)), llmgateway.ProviderOpenAICompatible, true)
	if err != nil || result.Text != "好的" || len(result.ToolCalls) != 1 {
		t.Fatalf("result %+v err %v", result, err)
	}
}

func TestUnexpectedModelRoutingIsAProtocolError(t *testing.T) {
	const routed = `{"id":"req-1","model":"some-other-model","choices":[{"index":0,"finish_reason":"stop","message":{"content":"hi"}}]}`
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, routed)
	})
	_, err := invoke(t, fixture, llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)), llmgateway.ProviderOpenAICompatible, false)
	var providerErr *llmgateway.ProviderError
	if !errors.As(err, &providerErr) || providerErr.Outcome != llmgateway.OutcomeProtocol {
		t.Fatalf("a silent model switch must be refused, got %v", err)
	}
}

func TestMissingUsageStaysUnknownInsteadOfZero(t *testing.T) {
	const noUsage = `{"id":"req-1","model":"vendor-model","choices":[{"index":0,"finish_reason":"stop","message":{"content":"hi"}}]}`
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, noUsage)
	})
	result, err := invoke(t, fixture, llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)), llmgateway.ProviderOpenAICompatible, false)
	if err != nil {
		t.Fatal(err)
	}
	if result.Usage.InputTotalTokens != nil || result.Usage.OutputTokens != nil || result.Usage.Complete() {
		t.Fatalf("absent usage must stay nil, got %+v", result.Usage)
	}
}

func TestStatusEvidenceIsClassifiedAndNeverRetriedInternally(t *testing.T) {
	cases := []struct {
		status     int
		unaccepted []int
		outcome    llmgateway.Outcome
		retry      bool
	}{
		{status: http.StatusBadRequest, outcome: llmgateway.OutcomeRejected},
		{status: http.StatusUnauthorized, outcome: llmgateway.OutcomeRejected},
		{status: http.StatusRequestEntityTooLarge, outcome: llmgateway.OutcomeUnknown},
		{status: 522, outcome: llmgateway.OutcomeUnknown},
		{status: 524, outcome: llmgateway.OutcomeUnknown},
		{status: http.StatusPaymentRequired, outcome: llmgateway.OutcomeRejected},
		{status: http.StatusInternalServerError, outcome: llmgateway.OutcomeUnknown},
		{status: http.StatusServiceUnavailable, outcome: llmgateway.OutcomeUnknown},
		// A deployment that was never verified to refuse before processing
		// must not have its 429 treated as free: a retry could pay twice.
		{status: http.StatusTooManyRequests, outcome: llmgateway.OutcomeUnknown},
		// Only a deployment that declares it earns the retryable classification.
		{status: http.StatusTooManyRequests, unaccepted: []int{429}, outcome: llmgateway.OutcomeUnaccepted, retry: true},
	}
	for _, tc := range cases {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, `{"error":{"message":"x"}}`)
		})
		model := fixture.model(t, llmgateway.ProviderOpenAICompatible)
		model.UnacceptedStatuses = tc.unaccepted
		provider := llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5 * time.Second))
		_, err := provider.Invoke(context.Background(), llmgateway.ProviderRequest{
			Model: model, Snapshot: snapshotFor(model), Chat: toolRequest(), Credential: "secret-value",
		})
		var providerErr *llmgateway.ProviderError
		if !errors.As(err, &providerErr) {
			t.Fatalf("status %d: want provider error, got %v", tc.status, err)
		}
		if (tc.status == 522 || tc.status == 524) && (providerErr.Class != "proxy_timeout" || providerErr.StatusCode != tc.status) {
			t.Fatalf("missing proxy timeout evidence: %v", providerErr)
		}
		if tc.status == 413 && providerErr.Class != "request_too_large" {
			t.Fatalf("unexpected class %s", providerErr.Class)
		}
		if providerErr.Outcome != tc.outcome || providerErr.Retryable() != tc.retry {
			t.Fatalf("status %d (declared %v): outcome %s retryable %v",
				tc.status, tc.unaccepted, providerErr.Outcome, providerErr.Retryable())
		}
		if got := fixture.requests.Load(); got != 1 {
			t.Fatalf("status %d: the adapter made %d attempts; implicit retries must be off", tc.status, got)
		}
	}
}

func TestDuplicateToolCallIdentityIsRefused(t *testing.T) {
	const duplicated = `{"id":"req-1","model":"vendor-model","choices":[{"index":0,"finish_reason":"tool_calls","message":{"tool_calls":[
		{"id":"call_1","type":"function","function":{"name":"search_assets","arguments":"{}"}},
		{"id":"call_1","type":"function","function":{"name":"search_assets","arguments":"{}"}}]}}]}`
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, duplicated)
	})
	_, err := invoke(t, fixture, llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)), llmgateway.ProviderOpenAICompatible, false)
	var providerErr *llmgateway.ProviderError
	if !errors.As(err, &providerErr) || providerErr.Outcome != llmgateway.OutcomeProtocol {
		t.Fatalf("duplicate call ids must be refused, got %v", err)
	}
}

type recordingSink struct{ deltas, resets []string }

func (s *recordingSink) Delta(kind llmgateway.DeltaKind, text string) {
	if kind == llmgateway.DeltaText {
		s.deltas = append(s.deltas, text)
	}
}
func (s *recordingSink) Reset() { s.resets = append(s.resets, "reset") }

// Both protocols hand visible text fragments to the sink as they arrive, while
// the result itself is still only the reassembled, validated answer.
func TestStreamedTextReachesTheSinkWithoutChangingTheResult(t *testing.T) {
	for _, tc := range []struct {
		name     string
		stream   string
		key      llmgateway.ProviderKey
		provider func(*http.Client) llmgateway.Provider
	}{
		{"openai", openAIToolStream, llmgateway.ProviderOpenAICompatible, func(c *http.Client) llmgateway.Provider { return llmgateway.NewOpenAICompatible(c) }},
		{"anthropic", anthropicToolStream, llmgateway.ProviderAnthropicMessage, func(c *http.Client) llmgateway.Provider { return llmgateway.NewAnthropicMessages(c, "") }},
		{"gemini", geminiToolStream, llmgateway.ProviderGoogleGemini, func(c *http.Client) llmgateway.Provider { return llmgateway.NewGoogleGemini(c) }},
	} {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, tc.stream)
		})
		model := fixture.model(t, tc.key)
		sink := &recordingSink{}
		result, err := tc.provider(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
			Model: model, Snapshot: snapshotFor(model), Chat: toolRequest(), Credential: "k", Stream: true, Sink: sink,
		})
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		// Tool argument fragments are not text and never reach a DeltaText sink.
		if strings.Join(sink.deltas, "") != "好的" || result.Text != "好的" || len(sink.resets) != 0 {
			t.Fatalf("%s: deltas %q result %q resets %v", tc.name, sink.deltas, result.Text, sink.resets)
		}
	}
}

const openAIThinkingStream = `data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"先看"}}]}

data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"reasoning_content":"画布"}}]}

data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{"content":"好的"}}]}

data: {"id":"req-1","model":"vendor-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: {"id":"req-1","model":"vendor-model","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}

data: [DONE]
`

// A thinking deployment refuses a request offering tools unless every earlier
// assistant turn carries its reasoning back (DeepSeek: 400 "The
// reasoning_content in the thinking mode must be passed back"). The reasoning
// is read from the answer, never streamed as visible text, and sent back on
// every assistant message — empty when it is not known.
func TestThinkingReasoningIsReadAndHandedBack(t *testing.T) {
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, openAIThinkingStream)
	})
	model := fixture.model(t, llmgateway.ProviderOpenAICompatible)
	model.Thinking = "enabled"
	chat := toolRequest()
	chat.ToolChoice = ""
	chat.Messages = append(chat.Messages,
		llmgateway.Message{Role: llmgateway.RoleAssistant, Reasoning: "上一轮的思考", ToolCalls: []llmgateway.ToolCall{{ID: "call_1", Name: "search_assets", Arguments: json.RawMessage(`{"query":"逆光"}`)}}},
		llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "call_1", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "无结果"}}},
		llmgateway.Message{Role: llmgateway.RoleAssistant, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "没找到"}}},
		llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "再试试"}}},
	)
	if err := chat.Validate(); err != nil {
		t.Fatal(err)
	}
	sink := &recordingSink{}
	invokeWith := func(model llmgateway.ModelConfig) llmgateway.Result {
		t.Helper()
		result, err := llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
			Model: model, Snapshot: snapshotFor(model), Chat: chat, Credential: "k", Stream: true, Sink: sink,
		})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	result := invokeWith(model)
	if result.Reasoning != "先看画布" || result.Text != "好的" || strings.Join(sink.deltas, "") != "好的" {
		t.Fatalf("reasoning %q text %q deltas %q", result.Reasoning, result.Text, sink.deltas)
	}
	var sent struct {
		Messages []map[string]any `json:"messages"`
	}
	if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
		t.Fatal(err)
	}
	var reasoning []any
	for _, m := range sent.Messages {
		if m["role"] == "assistant" {
			value, ok := m["reasoning_content"]
			if !ok {
				t.Fatalf("assistant message without reasoning_content: %v", m)
			}
			reasoning = append(reasoning, value)
		} else if _, ok := m["reasoning_content"]; ok {
			t.Fatalf("%v message carries reasoning_content", m["role"])
		}
	}
	if len(reasoning) != 2 || reasoning[0] != "上一轮的思考" || reasoning[1] != "" {
		t.Fatalf("reasoning sent back: %q", reasoning)
	}

	// A deployment without thinking never receives the field.
	model.Thinking = "disabled"
	invokeWith(model)
	if strings.Contains(fixture.body.Load().(string), "reasoning_content") {
		t.Fatal("non-thinking deployment received reasoning_content")
	}

	// The reasoning is part of what the request says, so it is in its identity.
	other := chat
	other.Messages = append([]llmgateway.Message(nil), chat.Messages...)
	other.Messages[1].Reasoning = "另一种思考"
	snapshot := snapshotFor(model)
	a, _ := llmgateway.RequestHash(chat, snapshot)
	b, _ := llmgateway.RequestHash(other, snapshot)
	if a == b {
		t.Fatal("reasoning does not change the request hash")
	}
}
