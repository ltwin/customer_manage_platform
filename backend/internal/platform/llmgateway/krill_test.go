package llmgateway_test

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestKrillRoutingPreservesExistingDeployments(t *testing.T) {
	for _, tc := range []struct {
		name          string
		krill, aicode bool
		vendor        string
	}{
		{name: "neither"},
		{name: "existing only", aicode: true, vendor: "aicodewith"},
		{name: "krill only", krill: true, vendor: "krill-ai"},
		{name: "krill preferred", krill: true, aicode: true, vendor: "krill-ai"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			catalog, err := llmgateway.DefaultCatalog(func(env string) (string, bool) {
				return "test-key", env == "KRILL_AI_API_KEY" && tc.krill || env == "AICODEWITH_API_KEY" && tc.aicode
			})
			if err != nil {
				t.Fatal(err)
			}
			if len(catalog.List()) != 9 || !slices.Contains(catalog.Vendors(), "krill-ai") {
				t.Fatal("model identities or vendors changed")
			}
			for _, retired := range []string{"deepseek-flash", "deepseek-v4-pro", "gpt-6-sol", "gpt-6-astra"} {
				if _, err := catalog.Model(retired); !errors.Is(err, llmgateway.ErrNotFound) {
					t.Fatalf("retired model %s still listed: %v", retired, err)
				}
			}
			for _, key := range []string{"gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol"} {
				model, err := catalog.Model(key)
				if tc.vendor == "" {
					if !errors.Is(err, llmgateway.ErrUnavailable) {
						t.Fatalf("%s: %v", key, err)
					}
					continue
				}
				if err != nil {
					t.Fatal(err)
				}
				if model.VendorKey != tc.vendor || model.RequestModelID != key {
					t.Fatalf("wrong route: %+v", model)
				}
				if tc.aicode {
					old, err := catalog.Deployment(key, "aicodewith/api/"+key)
					if err != nil || old.VendorKey != "aicodewith" || old.ReasoningContext != "all_turns" {
						t.Fatalf("old request cannot resume: %+v %v", old, err)
					}
				}
			}
			// Every enabled built-in model must fit the default 20 USD monthly
			// limit on creativeagent's first-turn reservation hold
			// (window * 4 bytes input ceiling + max output tokens).
			const defaultMonthlyLimitMicros = 20_000_000
			// GPT-6.2 and GPT-6.3 deployments must conservatively bound official >272K +
			// 30-minute cache-write rates (2x input * 1.25x cache write, 1.5x output).
			minGPTRates := map[string]llmgateway.Rate{
				"gpt-6.3-astra": {InputCached: 800_000, InputUncached: 20_000_000, Output: 60_000_000},
				"gpt-6.2-sol":   {InputCached: 200_000, InputUncached: 5_000_000, Output: 15_000_000},
				"gpt-6.2-astra": {InputCached: 800_000, InputUncached: 20_000_000, Output: 60_000_000},
			}
			for _, entry := range catalog.List() {
				if entry.ModelKey == "gpt-6.3-astra" {
					if entry.Available != (tc.krill || tc.aicode) {
						t.Fatalf("wrong GPT-6.3 availability: %+v", entry)
					}
					if !entry.Available && entry.UnavailableWhy != "未配置 KRILL_AI_API_KEY 或 AICODEWITH_API_KEY" {
						t.Fatalf("wrong GPT-6.3 credential hint: %s", entry.UnavailableWhy)
					}
				}
				if !entry.Available {
					continue
				}
				model, err := catalog.Model(entry.ModelKey)
				if err != nil {
					t.Fatal(err)
				}
				bound := model.Price.UpperBound()
				if minRate, ok := minGPTRates[entry.ModelKey]; ok {
					if bound.InputCached < minRate.InputCached || bound.InputUncached < minRate.InputUncached || bound.Output < minRate.Output {
						t.Fatalf("%s (%s) upper bound %+v below official >272K+cache-write minimum %+v",
							entry.ModelKey, model.DeploymentKey, bound, minRate)
					}
				}
				hold := llmgateway.CostMicros(int64(model.InputWindowTokens()*4), bound.InputUncached) +
					llmgateway.CostMicros(int64(model.Capability.MaxOutputTokens), bound.Output)
				if hold > defaultMonthlyLimitMicros {
					t.Fatalf("%s (%s) first-turn hold %d exceeds default monthly limit %d",
						entry.ModelKey, model.DeploymentKey, hold, defaultMonthlyLimitMicros)
				}
			}
		})
	}
}

func TestKrillAstraInputEstimateCoversReportedUsage(t *testing.T) {
	chat := liveChat(2000, "用一句话说明逆光人像的要点。")
	chat.ModelKey = "gpt-6.3-astra"
	if got := llmgateway.EstimateInputTokens(chat); got < 3493 {
		t.Fatalf("estimated %d input tokens, Krill reported 3493", got)
	}
	chat.ModelKey = "gpt-6.2-astra"
	if got := llmgateway.EstimateInputTokens(chat); got >= 3493 {
		t.Fatalf("unexpected GPT-6.3 overhead on GPT-6.2: %d", got)
	}
}

func TestKrillResponsesUseChannelEndpointAndOmitRelayExtension(t *testing.T) {
	catalog, err := llmgateway.DefaultCatalog(func(env string) (string, bool) { return "test-key", env == "KRILL_AI_API_KEY" })
	if err != nil {
		t.Fatal(err)
	}
	for _, stream := range []bool{false, true} {
		t.Run(map[bool]string{false: "json", true: "stream"}[stream], func(t *testing.T) {
			fixture := newProtocolFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/backend-api/codex/responses" || r.Header.Get("Authorization") != "Bearer secret-value" {
					t.Errorf("wrong endpoint or authentication")
				}
				body := strings.ReplaceAll(responsesToolBody, "vendor-model", "gpt-6.1-sol")
				if stream {
					w.Header().Set("Content-Type", "text/event-stream")
					body = strings.ReplaceAll(responsesToolStream, "vendor-model", "gpt-6.1-sol")
				}
				_, _ = io.WriteString(w, body)
			})
			model, err := catalog.Model("gpt-6.1-sol")
			if err != nil {
				t.Fatal(err)
			}
			if model.BaseURL != "https://api.kbsfdxc.net/backend-api/codex" {
				t.Fatal(model.BaseURL)
			}
			model.BaseURL = fixture.server.URL + "/backend-api/codex"
			chat := toolRequest()
			chat.ModelKey = model.ModelKey
			// Existing conversation history must not send AiCodeWith's sealed
			// reasoning to Krill, while retaining text and tool results.
			chat.Messages = append(chat.Messages, llmgateway.Message{Role: llmgateway.RoleAssistant,
				Reasoning: `{"format":"openai_responses","deployment":"aicodewith/api/gpt-6.1-sol","model":"gpt-6.1-sol","items":[` + responsesReasoningItem + `]}`,
				Blocks:    []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "之前的回答"}},
			})
			result, err := invokeResponses(t, model, chat, stream, nil)
			if err != nil {
				t.Fatal(err)
			}
			if result.Model != model.ModelKey || len(result.ToolCalls) != 1 || result.Usage.InputCachedTokens == nil || *result.Usage.InputCachedTokens != 64 {
				t.Fatalf("bad result: %+v", result)
			}
			var body struct {
				Model     string            `json:"model"`
				Store     bool              `json:"store"`
				Reasoning map[string]string `json:"reasoning"`
				Include   []string          `json:"include"`
			}
			raw := fixture.body.Load().(string)
			if err := json.Unmarshal([]byte(raw), &body); err != nil {
				t.Fatal(err)
			}
			if body.Model != model.ModelKey || body.Store || body.Reasoning["effort"] != "medium" || !slices.Contains(body.Include, "reasoning.encrypted_content") {
				t.Fatalf("bad request: %s", raw)
			}
			if _, exists := body.Reasoning["context"]; exists {
				t.Fatal("relay extension sent to Krill")
			}
			if strings.Contains(raw, "gAAAA-sealed") || !strings.Contains(raw, "之前的回答") {
				t.Fatal("history migration lost text or leaked sealed reasoning")
			}
			if fixture.requests.Load() != 1 {
				t.Fatal("unexpected retry")
			}
		})
	}
}
