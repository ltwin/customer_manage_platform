package llmgateway_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

const responsesReasoningItem = `{"type":"reasoning","id":"rs_1","summary":[],"encrypted_content":"gAAAA-sealed"}`

const responsesToolBody = `{"id":"resp_1","model":"vendor-model","status":"completed","output":[` +
	responsesReasoningItem + `,` +
	`{"type":"message","id":"msg_1","role":"assistant","content":[{"type":"output_text","text":"好的"}]},` +
	`{"type":"function_call","id":"fc_1","call_id":"call_1","name":"search_assets","arguments":"{\"query\":\"逆光\"}"}` +
	`],"usage":{"input_tokens":120,"input_tokens_details":{"cached_tokens":64},"output_tokens":30,"output_tokens_details":{"reasoning_tokens":12}}}`

var responsesToolStream = `event: response.created
data: {"type":"response.created","response":{"id":"resp_1","model":"vendor-model","status":"in_progress","output":[]}}

event: response.output_text.delta
data: {"type":"response.output_text.delta","delta":"好"}

event: response.output_text.delta
data: {"type":"response.output_text.delta","delta":"的"}

event: response.completed
data: {"type":"response.completed","response":` + responsesToolBody + `}
`

func invokeResponses(t *testing.T, model llmgateway.ModelConfig, chat llmgateway.ChatRequest, stream bool, sink llmgateway.Sink) (llmgateway.Result, error) {
	t.Helper()
	return llmgateway.NewOpenAIResponses(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
		Model: model, Snapshot: snapshotFor(model), Chat: chat, Credential: "secret-value", Stream: stream, Sink: sink,
	})
}

func TestResponsesProtocolProducesTheSameCompleteResult(t *testing.T) {
	for _, stream := range []bool{false, true} {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/responses" || r.Header.Get("Authorization") != "Bearer secret-value" {
				t.Errorf("request %s %q", r.URL.Path, r.Header.Get("Authorization"))
			}
			if stream {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, responsesToolStream)
				return
			}
			_, _ = io.WriteString(w, responsesToolBody)
		})
		model := fixture.model(t, llmgateway.ProviderOpenAIResponses)
		model.ReasoningEffort = "medium"
		model.ReasoningContext = "all_turns"
		sink := &recordingSink{}
		result, err := invokeResponses(t, model, toolRequest(), stream, sink)
		if err != nil {
			t.Fatal(err)
		}
		if result.Text != "好的" || result.FinishReason != llmgateway.FinishToolCalls || len(result.ToolCalls) != 1 ||
			result.ToolCalls[0].ID != "call_1" || string(result.ToolCalls[0].Arguments) != `{"query":"逆光"}` {
			t.Fatalf("stream=%v result %+v", stream, result)
		}
		if *result.Usage.InputTotalTokens != 120 || *result.Usage.InputCachedTokens != 64 ||
			*result.Usage.OutputTokens != 30 || *result.Usage.ReasoningTokens != 12 {
			t.Fatalf("usage %+v", result.Usage)
		}
		if stream && strings.Join(sink.deltas, "|") != "好|的" {
			t.Fatalf("deltas %q", sink.deltas)
		}
		if fixture.requests.Load() != 1 {
			t.Fatalf("%d attempts", fixture.requests.Load())
		}
		var sent map[string]any
		if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
			t.Fatal(err)
		}
		// Stateless, with the sealed reasoning asked for so it can come back.
		if sent["store"] != false || sent["max_output_tokens"] != float64(256) ||
			sent["include"].([]any)[0] != "reasoning.encrypted_content" {
			t.Fatalf("request %v", sent)
		}
		reasoning := sent["reasoning"].(map[string]any)
		if reasoning["effort"] != "medium" || reasoning["context"] != "all_turns" {
			t.Fatalf("reasoning %v", reasoning)
		}
		tool := sent["tools"].([]any)[0].(map[string]any)
		if tool["type"] != "function" || tool["name"] != "search_assets" || tool["parameters"] == nil {
			t.Fatalf("tool %v", tool)
		}
		input := sent["input"].([]any)[0].(map[string]any)
		part := input["content"].([]any)[0].(map[string]any)
		if input["role"] != "user" || part["type"] != "input_text" {
			t.Fatalf("input %v", input)
		}
		// No system text of ours, so none is sent; see the instructions test.
		if _, ok := sent["instructions"]; ok {
			t.Fatalf("instructions without a system message: %v", sent["instructions"])
		}
		if strings.Contains(fixture.body.Load().(string), "secret-value") {
			t.Fatal("credential in the body")
		}
	}
}

// The sealed reasoning goes back to the model that wrote it, in the order it
// was produced, and nowhere else.
func TestResponsesReasoningReturnsOnlyToItsOwnModel(t *testing.T) {
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, responsesToolBody)
	})
	model := fixture.model(t, llmgateway.ProviderOpenAIResponses)
	model.ReasoningEffort = "medium"
	first, err := invokeResponses(t, model, toolRequest(), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(first.Reasoning, "gAAAA-sealed") {
		t.Fatalf("reasoning %q", first.Reasoning)
	}

	chat := toolRequest()
	chat.ToolChoice = ""
	chat.Messages = append(chat.Messages,
		llmgateway.Message{Role: llmgateway.RoleAssistant, Reasoning: first.Reasoning, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "好的"}},
			ToolCalls: first.ToolCalls},
		llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "call_1", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "无结果"}}},
		llmgateway.Message{Role: llmgateway.RoleAssistant, Reasoning: "DeepSeek 的思考原文", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "没找到"}}},
		llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "再试试"}}},
	)
	if err := chat.Validate(); err != nil {
		t.Fatal(err)
	}
	sentTypes := func() []string {
		t.Helper()
		var sent struct {
			Input []map[string]any `json:"input"`
		}
		if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
			t.Fatal(err)
		}
		var types []string
		for _, item := range sent.Input {
			kind, _ := item["type"].(string)
			if kind == "" {
				kind = item["role"].(string)
			}
			if kind == "function_call_output" && item["output"] != "无结果" {
				t.Fatalf("tool output %v", item["output"])
			}
			types = append(types, kind)
		}
		return types
	}
	if _, err := invokeResponses(t, model, chat, false, nil); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(sentTypes(), ","); got != "user,reasoning,message,function_call,function_call_output,message,user" {
		t.Fatalf("input order %s", got)
	}
	if strings.Contains(fixture.body.Load().(string), "DeepSeek 的思考原文") {
		t.Fatal("another vendor's reasoning reached this model")
	}

	// A rejected new envelope cannot fall back to legacy reasoning replay.
	changed := chat
	changed.Messages = append([]llmgateway.Message(nil), chat.Messages...)
	changed.Messages[1].ToolCalls = append([]llmgateway.ToolCall(nil), first.ToolCalls...)
	changed.Messages[1].ToolCalls[0].Arguments = json.RawMessage(`{"query":"changed"}`)
	if _, err = invokeResponses(t, model, changed, false, nil); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(fixture.body.Load().(string), "gAAAA-sealed") {
		t.Fatal("mismatched reasoning replayed")
	}
	// Restore the historical envelope shape to exercise compatibility.
	var legacy map[string]json.RawMessage
	if err = json.Unmarshal([]byte(first.Reasoning), &legacy); err != nil {
		t.Fatal(err)
	}
	delete(legacy, "visible")
	delete(legacy, "order")
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	changed.Messages[1] = chat.Messages[1]
	changed.Messages[1].Reasoning = string(raw)
	if _, err = invokeResponses(t, model, changed, false, nil); err != nil || !strings.Contains(fixture.body.Load().(string), "gAAAA-sealed") {
		t.Fatal("legacy envelope", err)
	}

	// Neither another model nor the same model behind another deployment can
	// open these items.
	other := model
	other.RequestModelID, other.AcceptedModelIDs = "other-model", []string{"other-model", "vendor-model"}
	relay := model
	relay.DeploymentKey = "other-vendor/vendor-model"
	for name, elsewhere := range map[string]llmgateway.ModelConfig{"model": other, "deployment": relay} {
		if _, err := invokeResponses(t, elsewhere, chat, false, nil); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(fixture.body.Load().(string), "gAAAA-sealed") {
			t.Fatalf("sealed reasoning went to a different %s", name)
		}
	}

	// A thinking chat-completions deployment still gets the field, empty.
	deepseek := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"id":"r","model":"vendor-model","choices":[{"index":0,"finish_reason":"stop","message":{"content":"好"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`)
	})
	thinking := deepseek.model(t, llmgateway.ProviderOpenAICompatible)
	thinking.Thinking = "enabled"
	if _, err := llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
		Model: thinking, Snapshot: snapshotFor(thinking), Chat: chat, Credential: "k",
	}); err != nil {
		t.Fatal(err)
	}
	body := deepseek.body.Load().(string)
	if strings.Contains(body, "gAAAA-sealed") || !strings.Contains(body, `"reasoning_content":""`) {
		t.Fatalf("chat completions got %s", body)
	}
}

func TestResponsesUnfinishedAnswersAreNeverSuccess(t *testing.T) {
	cases := []struct {
		name, body string
		stream     bool
		finish     llmgateway.FinishReason
		outcome    llmgateway.Outcome
	}{
		{name: "truncated", finish: llmgateway.FinishLength,
			body: `{"id":"r","model":"vendor-model","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"function_call","call_id":"c","name":"search_assets","arguments":"{\"que"}]}`},
		{name: "filtered", finish: llmgateway.FinishRefused,
			body: `{"id":"r","model":"vendor-model","status":"incomplete","incomplete_details":{"reason":"content_filter"},"output":[]}`},
		{name: "failed", outcome: llmgateway.OutcomeUnknown,
			body: `{"id":"r","model":"vendor-model","status":"failed","error":{"code":"server_error","message":"boom"},"output":[]}`},
		{name: "unterminated stream", stream: true, outcome: llmgateway.OutcomeUnknown,
			body: "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"好\"}\n\n"},
		{name: "stream error", stream: true, outcome: llmgateway.OutcomeUnknown,
			body: "event: error\ndata: {\"type\":\"error\",\"message\":\"overloaded\"}\n\n"},
		{name: "rerouted", outcome: llmgateway.OutcomeProtocol,
			body: `{"id":"r","model":"gpt-4o","status":"completed","output":[]}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, c.body)
			})
			result, err := invokeResponses(t, fixture.model(t, llmgateway.ProviderOpenAIResponses), toolRequest(), c.stream, nil)
			if c.outcome != "" {
				var provider *llmgateway.ProviderError
				if !errors.As(err, &provider) || provider.Outcome != c.outcome {
					t.Fatalf("err %v", err)
				}
				return
			}
			if err != nil || result.FinishReason != c.finish || result.Consumable() {
				t.Fatalf("result %+v err %v", result, err)
			}
		})
	}
}

// The leading system text goes out as instructions: a relay fills an absent
// one with its own prompt. A later system message keeps its place in input.
func TestResponsesSystemTextTravelsAsInstructions(t *testing.T) {
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, responsesToolBody)
	})
	system := func(text string) llmgateway.Message {
		return llmgateway.Message{Role: llmgateway.RoleSystem, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: text}}}
	}
	chat := toolRequest()
	chat.Messages = append([]llmgateway.Message{system("你是摄影创作助手。"), system("回答尽量简短。")},
		append(chat.Messages, system("以下是之前对话的摘要。"))...)
	if _, err := invokeResponses(t, fixture.model(t, llmgateway.ProviderOpenAIResponses), chat, false, nil); err != nil {
		t.Fatal(err)
	}
	var sent struct {
		Instructions string           `json:"instructions"`
		Input        []map[string]any `json:"input"`
	}
	if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
		t.Fatal(err)
	}
	if sent.Instructions != "你是摄影创作助手。\n\n回答尽量简短。" {
		t.Fatalf("instructions %q", sent.Instructions)
	}
	if len(sent.Input) != 2 || sent.Input[0]["role"] != "user" || sent.Input[1]["role"] != "system" {
		t.Fatalf("input %v", sent.Input)
	}
}

func visualToolTurn() llmgateway.ChatRequest {
	chat := toolRequest()
	chat.ToolChoice = ""
	b := llmgateway.Block{Kind: llmgateway.BlockImageInput, Image: &llmgateway.ImageInput{
		RevisionID: "ccrv_example", Digest: "sha256-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
		MIME: "image/png", ByteSize: 3, Open: func(context.Context) (io.ReadCloser, error) { return io.NopCloser(strings.NewReader("ABC")), nil },
	}}
	chat.Messages = append(chat.Messages,
		llmgateway.Message{Role: llmgateway.RoleAssistant, ToolCalls: []llmgateway.ToolCall{{ID: "look", Name: "search_assets", Arguments: json.RawMessage(`{}`)}}},
		llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: "look", Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: `{"revision":"4"}`}, b}},
		llmgateway.Message{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "继续"}}})
	return chat
}

func TestResponsesToolImageOrder(t *testing.T) {
	f := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, responsesToolBody) })
	if _, err := invokeResponses(t, f.model(t, llmgateway.ProviderOpenAIResponses), visualToolTurn(), false, nil); err != nil {
		t.Fatal(err)
	}
	var body struct {
		Input []struct {
			Type   string
			Role   string
			ID     string `json:"call_id"`
			Output []struct {
				Type, Text string
				URL        string `json:"image_url"`
			}
		}
	}
	if err := json.Unmarshal([]byte(f.body.Load().(string)), &body); err != nil {
		t.Fatal(err)
	}
	last := len(body.Input) - 1
	if last < 2 || body.Input[last].Role != "user" || body.Input[last-2].ID != "look" {
		t.Fatalf("turn order: %+v", body)
	}
	r := body.Input[last-1]
	if r.Type != "function_call_output" || r.ID != "look" || len(r.Output) != 2 || r.Output[0].Text != `{"revision":"4"}` || r.Output[1].Type != "input_image" || r.Output[1].URL != "data:image/png;base64,QUJD" {
		t.Fatalf("missing result: %+v", r)
	}
}

func TestResponsesPrefixObservations(t *testing.T) {
	for _, tt := range []struct {
		ext  string
		want int
	}{
		{"", -1}, {`"input_transformations":[],`, 0}, {`"input_transformations":[{"reason":"prefix_mismatch","id":"secret"},{"reason":"other"}],`, 1},
		{`"input_transformations":{"unrecognized":true},`, -1},
	} {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, "{"+tt.ext+responsesToolBody[1:])
		})
		model := fixture.model(t, llmgateway.ProviderOpenAIResponses)
		result, err := invokeResponses(t, model, toolRequest(), false, nil)
		if err != nil {
			t.Fatal(err)
		}
		n := result.Usage.PrefixMismatches
		if (n == nil) != (tt.want == -1) || n != nil && *n != tt.want || result.Usage.EncodedBytes != len(fixture.body.Load().(string)) {
			t.Fatal(tt.want, result.Usage)
		}
	}
}

func TestResponsesInterleavedReplaysWithScopedIDs(t *testing.T) {
	t.Run("sealed", func(t *testing.T) { checkInterleavedReplay(t, true) })
	t.Run("without-reasoning", func(t *testing.T) { checkInterleavedReplay(t, false) })
}
func checkInterleavedReplay(t *testing.T, sealed bool) {
	body := strings.Replace(responsesToolBody, `{"type":"message"`, `{"type":"function_call","call_id":"first","name":"search_assets","arguments":"{\"query\":\"局部\",\"x\":9007199254740993,\"scale\":[1e-3,-2.30E+4]}"},{"type":"message"`, 1)
	if !sealed {
		body = strings.Replace(body, responsesReasoningItem+",", "", 1)
	}
	fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, body) })
	model := fixture.model(t, llmgateway.ProviderOpenAIResponses)
	r, err := invokeResponses(t, model, toolRequest(), false, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Include real storage normalization and the consumer boundary.
	f := setupGateway(t, defaultBudget())
	f.provider.result = r
	stored, err := f.gateway.Call(t.Context(), f.callSession(f.a, "run-replay"), llmgateway.CallInput{BindingKey: "run-replay:1", Chat: textRequest("chat")})
	if err != nil {
		t.Fatal(err)
	}
	if string(stored.Result.ToolCalls[0].Arguments) == string(r.ToolCalls[0].Arguments) {
		t.Fatal("expected JSONB normalization")
	}
	r = stored.Result
	chat := toolRequest()
	chat.ToolChoice = ""
	for _, prefix := range []string{"one", "two"} {
		calls := append([]llmgateway.ToolCall(nil), r.ToolCalls...)
		for k := range calls {
			calls[k].ID = prefix + calls[k].ID
		}
		chat.Messages = append(chat.Messages, llmgateway.Message{Role: llmgateway.RoleAssistant, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: r.Text}}, ToolCalls: calls, Reasoning: r.Reasoning})
		for _, call := range calls {
			chat.Messages = append(chat.Messages, llmgateway.Message{Role: llmgateway.RoleTool, ToolCallID: call.ID, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "ok"}}})
		}
	}
	if _, err = invokeResponses(t, model, chat, false, nil); err != nil {
		t.Fatal(err)
	}
	var sent struct {
		Input []struct {
			Type string
			Call string `json:"call_id"`
		}
	}
	if err = json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
		t.Fatal(err)
	}
	var calls []string
	for _, v := range sent.Input[1:] {
		calls = append(calls, v.Type+v.Call)
	}
	want := "reasoning,function_callfirst,message,function_callcall_1,function_call_outputfirst,function_call_outputcall_1,reasoning,function_calltwofirst,message,function_calltwocall_1,function_call_outputtwofirst,function_call_outputtwocall_1"
	if !sealed {
		want = strings.ReplaceAll(want, "reasoning,", "")
	}
	if strings.Join(calls, ",") != want {
		t.Fatal(calls)
	}
	// A window transition discards only sealed items. Provider IDs, visible
	// order and the duplicate-ID fallback must still be identical.
	for j, m := range chat.Messages {
		chat.Messages[j].Reasoning = llmgateway.WindowReplayMetadata(m.Reasoning)
	}
	if _, err = invokeResponses(t, model, chat, false, nil); err != nil {
		t.Fatal(err)
	}
	// Decode into fresh elements; message items do not have a call_id.
	sent.Input = nil
	if err = json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
		t.Fatal(err)
	}
	calls = nil
	for _, v := range sent.Input[1:] {
		calls = append(calls, v.Type+v.Call)
	}
	if strings.Join(calls, ",") != strings.ReplaceAll(want, "reasoning,", "") {
		t.Fatal(calls)
	}
	if chat.Messages[1].ToolCalls[0].ID != "onefirst" {
		t.Fatal("journal mutated")
	}
}
