package creativeagent

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// useRetryingGateway swaps in a gateway with the production retry chain and a
// wait that records instead of sleeping.
func useRetryingGateway(t *testing.T, f *fixture) *int {
	t.Helper()
	models, err := llmgateway.DefaultCatalog(deepSeekOnly)
	if err != nil {
		t.Fatal(err)
	}
	waits := 0
	gateway, err := llmgateway.New(llmgateway.Config{
		Catalog: models, Providers: map[llmgateway.ProviderKey]llmgateway.Provider{llmgateway.ProviderOpenAICompatible: f.vendor},
		Credential: deepSeekOnly, DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 100_000_000, MonthlyTokenLimit: 100_000_000},
		ChatRetry: true, RetryWait: func(ctx context.Context, delay time.Duration) error {
			if delay <= 0 || delay > 5*time.Second {
				t.Fatalf("delay %v", delay)
			}
			waits++
			return ctx.Err()
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	f.service.gateway = gateway
	return &waits
}

func TestExhaustedProvidersEndRunWithoutReconciliation(t *testing.T) {
	f := setup(t)
	waits := useRetryingGateway(t, f)
	f.queue()
	f.vendor.fail = &llmgateway.ProviderError{Outcome: llmgateway.OutcomeUnknown, Class: "server_error", StatusCode: 503}
	c := f.conversation(f.alice, f.canvasID)
	run, err := f.startRun(f.alice, c.ID, f.consent(f.alice, c.ID).ID, InstructionSegment{Type: "text", Text: "整理参考"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	after, err := f.service.ReadRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.State != RunFailed || after.ErrorCode != "creative_model_providers_exhausted" || after.SettlementState != "unknown" {
		t.Fatalf("run must fail while retaining billing evidence: %+v", after)
	}
	if f.vendor.calls() != 6 || *waits != 5 {
		t.Fatalf("calls=%d waits=%d", f.vendor.calls(), *waits)
	}
	if n := f.count("creative_agent_slots", "run_id=$1", run.ID); n != 0 {
		t.Fatal("failed run still holds its slot")
	}
	if n := f.count("llm_usage_reservations", "settlement_state='unknown' AND remaining_hold_micros>0"); n != 6 {
		t.Fatalf("unknown billing evidence lost: %d", n)
	}
	if _, err := f.service.SweepRuns(t.Context(), f.alice, 20); err != nil {
		t.Fatal(err)
	}
	after, err = f.service.ReadRun(t.Context(), f.alice, run.ID)
	if err != nil || after.State != RunFailed {
		t.Fatalf("sweep reopened run: %+v %v", after, err)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	if f.vendor.calls() != 6 {
		t.Fatal("redelivery purchased more attempts")
	}
}

// The step links only the request that answered; the attempt it superseded
// still holds unknown money, and the run must say so.
func TestRetriedSuccessKeepsSupersededAttemptUnsettled(t *testing.T) {
	f := setup(t)
	useRetryingGateway(t, f)
	f.queue()
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		if n == 1 {
			return llmgateway.Result{}, &llmgateway.ProviderError{Outcome: llmgateway.OutcomeUnknown, Class: "server_error", StatusCode: 503}
		}
		input, cached, output := int64(120), int64(0), int64(40)
		return llmgateway.Result{
			Text: "好的，我来整理这些参考。", FinishReason: llmgateway.FinishStop, Model: r.Snapshot.RequestModelID,
			Usage:             llmgateway.UsageEvidence{InputTotalTokens: &input, InputCachedTokens: &cached, OutputTokens: &output},
			ProviderRequestID: "stub-retried",
		}, nil
	}
	c := f.conversation(f.alice, f.canvasID)
	run, err := f.startRun(f.alice, c.ID, f.consent(f.alice, c.ID).ID, InstructionSegment{Type: "text", Text: "整理参考"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	after, err := f.service.ReadRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.State != RunSucceeded || after.SettlementState != "unknown" || f.vendor.calls() != 2 {
		t.Fatalf("retried success hid the superseded attempt: %+v calls=%d", after, f.vendor.calls())
	}

	// Nobody can learn that attempt's outcome any more. Once the gateway closes
	// it with an estimate, the run's money question closes too.
	if _, err := f.db.Exec(`UPDATE llm_attempts SET dispatched_at=dispatched_at-interval '24 minutes'`); err != nil {
		t.Fatal(err)
	}
	if n, err := f.service.gateway.SettleUnverifiable(t.Context(), f.alice, 10); err != nil || n != 1 {
		t.Fatalf("settled %d %v", n, err)
	}
	if _, err := f.service.SweepRuns(t.Context(), f.alice, 20); err != nil {
		t.Fatal(err)
	}
	if after, err = f.service.ReadRun(t.Context(), f.alice, run.ID); err != nil || after.SettlementState != "settled" {
		t.Fatalf("run still unsettled: %+v %v", after, err)
	}
	if n := f.count("llm_usage_reservations", "remaining_hold_micros>0 OR remaining_hold_tokens>0"); n != 0 {
		t.Fatalf("holds left: %d", n)
	}
}

// Exercise a real tool commit followed by a stalled reply, with both Responses
// deployments stubbed. A fallback must receive the receipt within the same turn.
type stubResponses struct{ *stubVendor }

func (stubResponses) Key() llmgateway.ProviderKey { return llmgateway.ProviderOpenAIResponses }

func TestImageReplyAfterProxyTimeout(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	credential := func(env string) (string, bool) {
		return "stub", env == "KRILL_AI_API_KEY" || env == "AICODEWITH_API_KEY"
	}
	defaults, err := llmgateway.DefaultCatalog(credential)
	if err != nil {
		t.Fatal(err)
	}
	const modelKey = "gpt-6.2-sol"
	primary, err := defaults.Model(modelKey)
	if err != nil {
		t.Fatal(err)
	}
	backup, err := defaults.Deployment(modelKey, "aicodewith/api/"+modelKey)
	if err != nil {
		t.Fatal(err)
	}
	model := llmgateway.Model{ModelKey: modelKey, DisplayName: primary.DisplayName, Capability: primary.Capability,
		ContextWindowTokens: primary.ContextWindowTokens, Deployments: []string{primary.DeploymentKey, backup.DeploymentKey}}
	catalog, err := llmgateway.NewRoutedCatalog(defaults.Version(), primary.Price.Currency, []llmgateway.Model{model}, []llmgateway.Deployment{primary.Deployment, backup.Deployment})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := llmgateway.New(llmgateway.Config{
		Catalog: catalog, Credential: credential, ChatRetry: true,
		Providers:     map[llmgateway.ProviderKey]llmgateway.Provider{llmgateway.ProviderOpenAIResponses: stubResponses{f.vendor}},
		DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 100_000_000, MonthlyTokenLimit: 100_000_000},
		RetryWait:     func(ctx context.Context, _ time.Duration) error { return ctx.Err() },
	})
	if err != nil {
		t.Fatal(err)
	}
	f.service.gateway, f.service.models = gateway, catalog
	var deployments []string
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
		deployments = append(deployments, r.Model.VendorKey)
		switch n {
		case 1:
			return scriptedResult(r, sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})), nil
		case 2:
			return scriptedResult(r, imageCall("edit", doc, "2", imageRenameLayer("人物"))), nil
		case 3:
			return llmgateway.Result{}, &llmgateway.ProviderError{Outcome: llmgateway.OutcomeUnknown, Class: "proxy_timeout", StatusCode: 524}
		}
		if lastTool(r)["written_revision"] != "3" {
			t.Error("fallback lost completed edit")
		}
		return scriptedResult(r), nil
	}
	payload := imageHintPayload(c, doc)
	payload["model_key"] = modelKey
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, payload))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	run = f.resume(run.ID)
	if run.State != RunSucceeded || run.SettlementState != "unknown" || !slices.Equal(deployments, []string{"krill-ai", "krill-ai", "krill-ai", "aicodewith"}) {
		t.Fatalf("state=%s code=%s settlement=%s deployments=%v", run.State, run.ErrorCode, run.SettlementState, deployments)
	}
	if err = f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	if f.vendor.calls() != 4 || imageRevision(t, f, doc) != 3 || f.count("creative_agent_steps", "run_id=$1 AND tool_key='edit_image_doc'", run.ID) != 1 {
		t.Fatal("replayed a completed step")
	}
}
