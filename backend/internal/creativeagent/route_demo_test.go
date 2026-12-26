//go:build shootdemo

package creativeagent

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// Exercise the reduced demo catalog and actual run routing with local providers.
// In particular, a previous fallback must not reroute the next user message.
func TestShootDemoAstraRouting(t *testing.T) {
	f := setup(t)
	cred := func(key string) (string, bool) {
		return "local-stub", key == "KRILL_AI_API_KEY" || key == "AICODEWITH_API_KEY"
	}
	base, err := llmgateway.DefaultCatalog(cred)
	if err != nil {
		t.Fatal(err)
	}
	opts := llmgateway.Options{Catalog: base, Credential: cred}
	if err = llmgateway.ConfigureShootV10(t.Context(), f.alice, &opts); err != nil {
		t.Fatal(err)
	}
	gateway, err := llmgateway.New(llmgateway.Config{
		Catalog: opts.Catalog, Credential: cred, ChatRetry: true,
		Providers: map[llmgateway.ProviderKey]llmgateway.Provider{
			llmgateway.ProviderOpenAIResponses: stubResponses{f.vendor},
		},
		DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: opts.MonthlyLimitMicros, MonthlyTokenLimit: opts.MonthlyTokenLimit},
		RetryWait:     func(ctx context.Context, _ time.Duration) error { return ctx.Err() },
	})
	if err != nil {
		t.Fatal(err)
	}
	f.service.gateway, f.service.models = gateway, opts.Catalog
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	f.consent(f.alice, c.ID)
	const astra = "gpt-6.3-astra"
	const primary = "krill-ai/codex/" + astra
	const backup = "aicodewith/api/" + astra
	for _, tc := range []struct {
		reject   int
		expected []string
	}{{0, []string{primary}}, {1, []string{primary, backup}}, {2, []string{primary, backup}}, {0, []string{primary}}} {
		var seen []string
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			seen = append(seen, r.Model.DeploymentKey)
			if len(seen) <= tc.reject {
				return llmgateway.Result{}, &llmgateway.ProviderError{Outcome: llmgateway.OutcomeRejected, Class: "insufficient_balance", StatusCode: 402}
			}
			return scriptedResult(r), nil
		}
		receipt, err := f.service.CreateRun(t.Context(), f.alice, command(t, map[string]any{
			"conversation_id": c.ID, "model_key": astra,
			"instruction": map[string]any{"schema_version": instructionSchemaVersion, "instruction_segments": []InstructionSegment{{Type: "text", Text: "检查机位"}}},
		}))
		if err != nil {
			t.Fatal(err)
		}
		var run Run
		if err = json.Unmarshal(receipt.Outcome.Response, &run); err != nil {
			t.Fatal(err)
		}
		if err = f.work(f.alice, run.ID); err != nil {
			t.Fatal(err)
		}
		after, err := f.service.ReadRun(t.Context(), f.alice, run.ID)
		if err != nil || !slices.Equal(seen, tc.expected) {
			t.Fatalf("attempts %v, want %v, state=%s err=%v", seen, tc.expected, after.State, err)
		}
		if tc.reject < 2 {
			if after.State != RunSucceeded {
				t.Fatalf("route %v failed: %s", seen, after.ErrorCode)
			}
			continue
		}
		hint, err := f.service.DemoReplyIssue(t.Context(), f.alice, c.CanvasID, run.ID)
		if err != nil || hint.Code != "creative_model_balance_exhausted" || hint.ReportedBy != "AiCodeWith" || hint.Preferred != "Krill AI" {
			t.Fatalf("wrong last failure or new route %+v, err=%v", hint, err)
		}
	}
}
