package llmgateway_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestBuiltInCatalogDeclaresVerifiedReasoningEfforts(t *testing.T) {
	catalog, err := llmgateway.DefaultCatalog(func(string) (string, bool) { return "test-key", true })
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]struct {
		display string
		efforts []string
		def     string
	}{
		"deepseek-flash-thinking": {display: "DeepSeek Flash", efforts: []string{"low", "high", "max"}, def: "high"},
		"gpt-6.3-astra":           {display: "GPT-6.3 Astra", efforts: []string{"low", "medium", "high", "xhigh", "max"}, def: "medium"},
		"gpt-6.2-sol":             {display: "GPT-6.2 Sol", efforts: []string{"low", "medium", "high", "xhigh", "max"}, def: "medium"},
		"gpt-6.2-astra":           {display: "GPT-6.2 Astra", efforts: []string{"low", "medium", "high", "xhigh", "max"}, def: "medium"},
		"gpt-6.1-sol":             {display: "GPT-6.1 Sol", efforts: []string{"low", "medium", "high", "xhigh", "max"}, def: "medium"},
		"claude-opus-5-5":         {display: "Claude Opus 5.5", efforts: []string{"low", "medium", "high", "xhigh", "max"}, def: "medium"},
		"claude-sonnet-5-5":       {display: "Claude Sonnet 5.5", efforts: []string{"low", "medium", "high", "xhigh", "max"}, def: "medium"},
		"gemini-4-hydrogen":       {display: "Gemini 4 Hydrogen", efforts: []string{"low", "medium", "high", "xhigh"}, def: "medium"},
		"gemini-4-neon":           {display: "Gemini 4 Neon", efforts: []string{"low", "medium", "high", "xhigh"}, def: "medium"},
	}
	entries := catalog.List()
	if len(entries) != len(want) {
		t.Fatalf("got %d models, want %d", len(entries), len(want))
	}
	for _, entry := range entries {
		spec, ok := want[entry.ModelKey]
		if !ok {
			t.Fatalf("unexpected model %q", entry.ModelKey)
		}
		if entry.DisplayName != spec.display || !slices.Equal(entry.Capability.ReasoningEfforts, spec.efforts) || entry.DefaultReasoningEffort != spec.def {
			t.Fatalf("%s: got display=%q efforts=%v default=%q, want display=%q efforts=%v default=%q",
				entry.ModelKey, entry.DisplayName, entry.Capability.ReasoningEfforts, entry.DefaultReasoningEffort, spec.display, spec.efforts, spec.def)
		}
	}
}

func TestRoutedCatalogRequiresEveryDeploymentToCoverDeclaredEfforts(t *testing.T) {
	primary := routedDeployment("primary", "first")
	primary.Provider = llmgateway.ProviderOpenAIResponses
	primary.ReasoningEffort = "medium"
	primary.Capability.ReasoningEfforts = []string{"none", "low", "medium", "high"}

	weaker := routedDeployment("backup", "second")
	weaker.Provider = llmgateway.ProviderOpenAIResponses
	weaker.ReasoningEffort = "medium"
	weaker.Capability.ReasoningEfforts = []string{"low", "medium", "high"}

	model := routedModel("primary", "backup")
	model.Capability.ReasoningEfforts = []string{"none", "low", "medium", "high"}
	model.DefaultReasoningEffort = "medium"

	if _, err := llmgateway.NewRoutedCatalog("cat-1", "USD", []llmgateway.Model{model}, []llmgateway.Deployment{primary, weaker}); !errors.Is(err, llmgateway.ErrValidation) {
		t.Fatalf("expected validation error when fallback lacks effort option, got %v", err)
	}
}

func TestReasoningEffortCapabilityAndRequestHash(t *testing.T) {
	catalog, err := llmgateway.DefaultCatalog(func(string) (string, bool) { return "test-key", true })
	if err != nil {
		t.Fatal(err)
	}
	gpt62, err := catalog.Model("gpt-6.2-sol")
	if err != nil {
		t.Fatal(err)
	}
	thinking, err := catalog.Model("deepseek-flash-thinking")
	if err != nil {
		t.Fatal(err)
	}
	geminiHydrogen, err := catalog.Model("gemini-4-hydrogen")
	if err != nil {
		t.Fatal(err)
	}
	geminiNeon, err := catalog.Model("gemini-4-neon")
	if err != nil {
		t.Fatal(err)
	}
	// Synthetic models covering none-capable and fixed non-thinking catalogs.
	noneCapable := gpt62
	noneCapable.Capability.ReasoningEfforts = []string{"none", "low", "medium", "high"}
	noEffort := thinking
	noEffort.Thinking = "disabled"
	noEffort.ReasoningEffort = ""
	noEffort.Capability.ReasoningEfforts = nil

	req := textRequest("gpt-6.2-sol")
	req.ReasoningEffort = "ultra"
	if err := req.Validate(); !errors.Is(err, llmgateway.ErrValidation) {
		t.Fatalf("expected validation error for unknown effort, got %v", err)
	}

	for _, tc := range []struct {
		name   string
		model  llmgateway.ModelConfig
		effort string
		allow  bool
	}{
		{name: "gpt-6.2-sol rejects none", model: gpt62, effort: "none", allow: false},
		{name: "gpt-6.2-sol rejects minimal", model: gpt62, effort: "minimal", allow: false},
		{name: "gpt-6.2-sol accepts xhigh", model: gpt62, effort: "xhigh", allow: true},
		{name: "gpt-6.2-sol accepts max", model: gpt62, effort: "max", allow: true},
		{name: "none-capable accepts none", model: noneCapable, effort: "none", allow: true},
		{name: "none-capable rejects minimal", model: noneCapable, effort: "minimal", allow: false},
		{name: "no-effort model rejects any effort", model: noEffort, effort: "low", allow: false},
		{name: "deepseek-flash-thinking accepts low", model: thinking, effort: "low", allow: true},
		{name: "deepseek-flash-thinking rejects medium", model: thinking, effort: "medium", allow: false},
		{name: "gemini-4-hydrogen accepts low", model: geminiHydrogen, effort: "low", allow: true},
		{name: "gemini-4-hydrogen accepts xhigh", model: geminiHydrogen, effort: "xhigh", allow: true},
		{name: "gemini-4-hydrogen rejects minimal", model: geminiHydrogen, effort: "minimal", allow: false},
		{name: "gemini-4-hydrogen rejects max", model: geminiHydrogen, effort: "max", allow: false},
		{name: "gemini-4-neon accepts high", model: geminiNeon, effort: "high", allow: true},
		{name: "gemini-4-neon rejects none", model: geminiNeon, effort: "none", allow: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := textRequest(tc.model.ModelKey)
			r.ReasoningEffort = tc.effort
			if err := r.Validate(); err != nil {
				t.Fatalf("validate: %v", err)
			}
			err := llmgateway.CheckCapability(r, tc.model)
			if tc.allow && err != nil {
				t.Fatalf("expected allow, got %v", err)
			}
			if !tc.allow && !errors.Is(err, llmgateway.ErrCapability) {
				t.Fatalf("expected ErrCapability, got %v", err)
			}
		})
	}

	snap := catalog.Snapshot(gpt62)
	baseReq := textRequest("gpt-6.2-sol")
	highReq := textRequest("gpt-6.2-sol")
	highReq.ReasoningEffort = "high"
	maxReq := textRequest("gpt-6.2-sol")
	maxReq.ReasoningEffort = "max"
	hBase, err := llmgateway.RequestHash(baseReq, snap)
	if err != nil {
		t.Fatal(err)
	}
	hHigh, err := llmgateway.RequestHash(highReq, snap)
	if err != nil {
		t.Fatal(err)
	}
	hMax, err := llmgateway.RequestHash(maxReq, snap)
	if err != nil {
		t.Fatal(err)
	}
	if hBase == hHigh || hHigh == hMax {
		t.Fatalf("distinct reasoning efforts must produce distinct request hashes: %s %s %s", hBase, hHigh, hMax)
	}
}

func TestAdaptersSendCallerReasoningEffortOverride(t *testing.T) {
	t.Run("openai responses", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, responsesToolBody)
		})
		model := fixture.model(t, llmgateway.ProviderOpenAIResponses)
		model.ReasoningEffort = "medium"
		chat := toolRequest()
		chat.ReasoningEffort = "xhigh"
		if _, err := invokeResponses(t, model, chat, false, nil); err != nil {
			t.Fatal(err)
		}
		var sent struct {
			Reasoning struct {
				Effort string `json:"effort"`
			} `json:"reasoning"`
		}
		if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
			t.Fatal(err)
		}
		if sent.Reasoning.Effort != "xhigh" {
			t.Fatalf("responses effort = %q, want xhigh", sent.Reasoning.Effort)
		}
	})

	t.Run("anthropic messages", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, anthropicThinkingBody)
		})
		model := fixture.model(t, llmgateway.ProviderAnthropicMessage)
		model.ReasoningEffort = "medium"
		chat := textRequest("chat")
		chat.ReasoningEffort = "max"
		if _, err := llmgateway.NewAnthropicMessages(llmgateway.NewHTTPClient(5*time.Second), "").Invoke(context.Background(), llmgateway.ProviderRequest{
			Model: model, Snapshot: snapshotFor(model), Chat: chat, Credential: "secret-value",
		}); err != nil {
			t.Fatal(err)
		}
		var sent struct {
			OutputConfig struct {
				Effort string `json:"effort"`
			} `json:"output_config"`
		}
		if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
			t.Fatal(err)
		}
		if sent.OutputConfig.Effort != "max" {
			t.Fatalf("anthropic effort = %q, want max", sent.OutputConfig.Effort)
		}
	})

	t.Run("openai compatible deepseek thinking", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, `{"id":"r","model":"vendor-model","choices":[{"index":0,"finish_reason":"stop","message":{"content":"好"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`)
		})
		model := fixture.model(t, llmgateway.ProviderOpenAICompatible)
		model.Thinking = "enabled"
		model.ReasoningEffort = "high"
		chat := textRequest("chat")
		chat.ReasoningEffort = "low"
		if _, err := llmgateway.NewOpenAICompatible(llmgateway.NewHTTPClient(5*time.Second)).Invoke(context.Background(), llmgateway.ProviderRequest{
			Model: model, Snapshot: snapshotFor(model), Chat: chat, Credential: "secret-value",
		}); err != nil {
			t.Fatal(err)
		}
		var sent struct {
			ReasoningEffort string `json:"reasoning_effort"`
		}
		if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
			t.Fatal(err)
		}
		if sent.ReasoningEffort != "low" {
			t.Fatalf("openai compatible effort = %q, want low", sent.ReasoningEffort)
		}
	})

	t.Run("google gemini", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, geminiToolBody)
		})
		model := geminiModel(fixture, t)
		chat := textRequest("chat")
		chat.ReasoningEffort = "xhigh"
		if _, err := invokeGemini(t, model, chat, false, nil); err != nil {
			t.Fatal(err)
		}
		var sent struct {
			GenerationConfig struct {
				ThinkingConfig struct {
					ThinkingLevel string `json:"thinkingLevel"`
				} `json:"thinkingConfig"`
			} `json:"generationConfig"`
		}
		if err := json.Unmarshal([]byte(fixture.body.Load().(string)), &sent); err != nil {
			t.Fatal(err)
		}
		if sent.GenerationConfig.ThinkingConfig.ThinkingLevel != "XHIGH" {
			t.Fatalf("gemini thinkingLevel = %q, want XHIGH", sent.GenerationConfig.ThinkingConfig.ThinkingLevel)
		}
	})
}

func TestResponsesReasoningEffortNoneAndCrossDeploymentFailover(t *testing.T) {
	const priorSealed = `{"format":"openai_responses","deployment":"krill-ai/codex/gpt-6-sol","model":"gpt-6-sol","items":[` + responsesReasoningItem + `]}`

	t.Run("same deployment switching high to none sends effort none and keeps text", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, strings.ReplaceAll(responsesToolBody, "vendor-model", "gpt-6-sol"))
		})
		model := fixture.model(t, llmgateway.ProviderOpenAIResponses)
		model.DeploymentKey = "krill-ai/codex/gpt-6-sol"
		model.RequestModelID = "gpt-6-sol"
		model.AcceptedModelIDs = []string{"gpt-6-sol"}
		model.ReasoningEffort = "medium"
		chat := toolRequest()
		chat.ModelKey = "gpt-6-sol"
		chat.ReasoningEffort = "none"
		chat.Messages = append(chat.Messages, llmgateway.Message{
			Role:      llmgateway.RoleAssistant,
			Reasoning: priorSealed,
			Blocks:    []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "上一轮思考结论"}},
		})
		if _, err := invokeResponses(t, model, chat, false, nil); err != nil {
			t.Fatal(err)
		}
		raw := fixture.body.Load().(string)
		var sent struct {
			Reasoning struct {
				Effort string `json:"effort"`
			} `json:"reasoning"`
		}
		if err := json.Unmarshal([]byte(raw), &sent); err != nil {
			t.Fatal(err)
		}
		if sent.Reasoning.Effort != "none" {
			t.Fatalf("effort = %q, want none", sent.Reasoning.Effort)
		}
		if !strings.Contains(raw, "上一轮思考结论") || !strings.Contains(raw, "gAAAA-sealed") {
			t.Fatalf("same-deployment history lost text or sealed reasoning: %s", raw)
		}
	})

	t.Run("cross deployment failover strips foreign sealed reasoning while keeping text and tool call", func(t *testing.T) {
		fixture := newProtocolFixture(t, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = io.WriteString(w, strings.ReplaceAll(responsesToolBody, "vendor-model", "gpt-6-sol"))
		})
		model := fixture.model(t, llmgateway.ProviderOpenAIResponses)
		model.DeploymentKey = "aicodewith/api/gpt-6-sol"
		model.RequestModelID = "gpt-6-sol"
		model.AcceptedModelIDs = []string{"gpt-6-sol"}
		model.ReasoningEffort = "medium"
		chat := toolRequest()
		chat.ModelKey = "gpt-6-sol"
		chat.ReasoningEffort = "none"
		chat.Messages = append(chat.Messages,
			llmgateway.Message{
				Role:      llmgateway.RoleAssistant,
				Reasoning: priorSealed,
				Blocks:    []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "保留正文"}},
				ToolCalls: []llmgateway.ToolCall{{ID: "call_1", Name: "lookup", Arguments: json.RawMessage(`{"q":"a"}`)}},
			},
			llmgateway.Message{
				Role:       llmgateway.RoleTool,
				ToolCallID: "call_1",
				Blocks:     []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "工具结果"}},
			},
		)
		if _, err := invokeResponses(t, model, chat, false, nil); err != nil {
			t.Fatal(err)
		}
		raw := fixture.body.Load().(string)
		if strings.Contains(raw, "gAAAA-sealed") {
			t.Fatalf("foreign sealed reasoning leaked across deployments: %s", raw)
		}
		if !strings.Contains(raw, "保留正文") || !strings.Contains(raw, "工具结果") {
			t.Fatalf("failover dropped text or tool result: %s", raw)
		}
	})
}

func TestChatRetryRouteReplayChecksReasoningEffortHash(t *testing.T) {
	primary, backup := routedDeployment("primary", "first"), routedDeployment("backup", "second")
	primary.Thinking, backup.Thinking = "enabled", "enabled"
	primary.ReasoningEffort, backup.ReasoningEffort = "medium", "medium"
	primary.Capability.ReasoningEfforts = []string{"low", "medium", "high", "max"}
	backup.Capability.ReasoningEfforts = []string{"low", "medium", "high", "max"}
	model := routedModel("primary", "backup")
	model.Capability.ReasoningEfforts = []string{"low", "medium", "high", "max"}
	model.DefaultReasoningEffort = "medium"

	catalog, err := llmgateway.NewRoutedCatalog("effort-retry", "USD", []llmgateway.Model{model}, []llmgateway.Deployment{primary, backup})
	if err != nil {
		t.Fatal(err)
	}
	f := setupGatewayWith(t, defaultBudget(), catalog)
	configureRetry(t, f, catalog, func(context.Context, time.Duration) error { return nil })

	var received []string
	f.provider.observe = func(req llmgateway.ProviderRequest) {
		received = append(received, req.Chat.ReasoningEffort)
	}

	session := f.callSession(f.a, "effort-route-run")
	lowChat := textRequest("chat")
	lowChat.ReasoningEffort = "low"
	consumed := 0
	in := llmgateway.CallInput{
		BindingKey: "turn-1",
		Chat:       lowChat,
		Consume:    func(store.TxAccountScope, llmgateway.Result) error { consumed++; return nil },
	}
	if _, err := f.gateway.Call(t.Context(), session, in); err != nil {
		t.Fatalf("initial call: %v", err)
	}
	if len(received) != 1 || received[0] != "low" || consumed != 1 {
		t.Fatalf("got received=%v consumed=%d", received, consumed)
	}

	// Same binding key with identical effort replays without paying again.
	replay, err := f.gateway.Call(t.Context(), session, in)
	if err != nil || !replay.AlreadyConsumed || len(received) != 1 {
		t.Fatalf("same-effort replay: outcome=%+v err=%v calls=%d", replay, err, len(received))
	}

	// Reusing the completed route's binding key with a different effort must conflict.
	maxChat := textRequest("chat")
	maxChat.ReasoningEffort = "max"
	if _, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: "turn-1",
		Chat:       maxChat,
		Consume:    func(store.TxAccountScope, llmgateway.Result) error { consumed++; return nil },
	}); !errors.Is(err, llmgateway.ErrConflict) {
		t.Fatalf("changed effort on succeeded route = %v, want ErrConflict", err)
	}

	// Active route with withdrawn primary must also refuse altered effort instead of failing over.
	calls := 0
	f.provider.observe = func(req llmgateway.ProviderRequest) {
		calls++
		f.provider.err = &llmgateway.ProviderError{Outcome: llmgateway.OutcomeUnknown, Class: "timeout"}
	}
	ctxCancel, cancel := context.WithCancel(t.Context())
	configureRetry(t, f, catalog, func(context.Context, time.Duration) error {
		cancel()
		return context.Canceled
	})
	if _, err := f.gateway.Call(ctxCancel, session, llmgateway.CallInput{BindingKey: "turn-active", Chat: lowChat}); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected canceled after first failed attempt, got %v", err)
	}
	// Withdraw primary deployment and try replaying the active route with effort=max.
	primaryDisabled := primary
	primaryDisabled.Enabled = false
	primaryDisabled.DisabledReason = "withdrawn"
	updated, err := llmgateway.NewRoutedCatalog("effort-retry-2", "USD", []llmgateway.Model{model}, []llmgateway.Deployment{primaryDisabled, backup})
	if err != nil {
		t.Fatal(err)
	}
	f.provider.observe = func(req llmgateway.ProviderRequest) {
		calls++
		f.provider.err = nil
	}
	configureRetry(t, f, updated, func(context.Context, time.Duration) error { return nil })
	beforeCalls := calls
	if _, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{BindingKey: "turn-active", Chat: maxChat}); !errors.Is(err, llmgateway.ErrConflict) {
		t.Fatalf("changed effort on active route with withdrawn primary = %v, want ErrConflict", err)
	}
	if calls != beforeCalls {
		t.Fatalf("mutated replay dispatched to backup (%d -> %d)", beforeCalls, calls)
	}
}

func TestCallSessionReasoningEffortAppliesOutsideEino(t *testing.T) {
	dep := routedDeployment("primary", "first")
	dep.Thinking = "enabled"
	dep.ReasoningEffort = "medium"
	dep.Capability.ReasoningEfforts = []string{"low", "medium", "high"}
	model := routedModel("primary")
	model.Capability.ReasoningEfforts = []string{"low", "medium", "high"}
	model.DefaultReasoningEffort = "medium"

	catalog, err := llmgateway.NewRoutedCatalog("session-effort", "USD", []llmgateway.Model{model}, []llmgateway.Deployment{dep})
	if err != nil {
		t.Fatal(err)
	}
	f := setupGatewayWith(t, defaultBudget(), catalog)

	var seen []string
	f.provider.observe = func(req llmgateway.ProviderRequest) {
		seen = append(seen, req.Chat.ReasoningEffort)
	}

	// Direct Call inherits CallSession.ReasoningEffort.
	session := f.callSession(f.a, "direct-run")
	session.ReasoningEffort = "high"
	if _, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: "direct-turn",
		Chat:       textRequest("chat"),
	}); err != nil {
		t.Fatalf("direct call: %v", err)
	}
	if len(seen) != 1 || seen[0] != "high" {
		t.Fatalf("direct call saw efforts %v, want [high]", seen)
	}

	// Conflicting effort between session and chat is rejected.
	conflictChat := textRequest("chat")
	conflictChat.ReasoningEffort = "low"
	if _, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: "conflict-turn",
		Chat:       conflictChat,
	}); !errors.Is(err, llmgateway.ErrValidation) {
		t.Fatalf("conflicting effort = %v, want ErrValidation", err)
	}

	// Staged PrepareCallInTx + AdvanceCall also inherits CallSession.ReasoningEffort.
	staged := f.callSession(f.a, "staged-run")
	staged.ReasoningEffort = "low"
	staged.Admit = func(store.TxAccountScope) error { return nil }
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, err := f.gateway.PrepareCallInTx(t.Context(), tx, staged, "staged-turn", textRequest("chat"))
		return err
	}); err != nil {
		t.Fatalf("prepare staged: %v", err)
	}
	if _, err := f.gateway.AdvanceCall(t.Context(), staged, "staged-turn", textRequest("chat"), false); err != nil {
		t.Fatalf("advance staged: %v", err)
	}
	if len(seen) != 2 || seen[1] != "low" {
		t.Fatalf("staged call saw efforts %v, want second=low", seen)
	}
}
