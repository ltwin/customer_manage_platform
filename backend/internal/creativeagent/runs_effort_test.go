package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestRunReasoningEffortValidationAndDispatch(t *testing.T) {
	f := setup(t)
	f.queue()
	conv := f.conversation(f.alice, f.canvasID)
	f.consent(f.alice, conv.ID)

	createRaw := func(raw string) (Run, error) {
		receipt, err := f.service.CreateRun(t.Context(), f.alice, creativeops.Command{
			OperationID: uuid.NewString(),
			CreatedAt:   time.Now().UTC(),
			Payload:     json.RawMessage(raw),
		})
		if err != nil {
			return Run{}, err
		}
		var run Run
		if err := json.Unmarshal(receipt.Outcome.Response, &run); err != nil {
			t.Fatal(err)
		}
		return run, nil
	}

	create := func(modelKey, effort string) (Run, error) {
		payload := map[string]any{
			"conversation_id": conv.ID,
			"model_key":       modelKey,
			"instruction": map[string]any{
				"schema_version":       instructionSchemaVersion,
				"instruction_segments": []InstructionSegment{{Type: "text", Text: "帮我分析构图"}},
			},
		}
		if effort != "" {
			payload["reasoning_effort"] = effort
		}
		raw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		return createRaw(string(raw))
	}

	// Explicit empty string and JSON null are rejected as ErrValidation per OpenAPI.
	for _, tc := range []struct {
		name string
		val  string
	}{
		{name: "empty string", val: `""`},
		{name: "null", val: `null`},
	} {
		t.Run("rejects "+tc.name, func(t *testing.T) {
			raw := `{"conversation_id":"` + conv.ID + `","model_key":"deepseek-flash-thinking","reasoning_effort":` + tc.val + `,"instruction":{"schema_version":1,"instruction_segments":[{"type":"text","text":"构图"}]}}`
			if _, err := createRaw(raw); !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("%s error = %v, want ErrValidation", tc.name, err)
			}
		})
	}

	// Unknown enum value is rejected as validation error.
	if _, err := create("deepseek-flash-thinking", "ultra"); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("unknown effort error = %v, want ErrValidation", err)
	}
	// Valid enum unsupported by deepseek-flash-thinking (only low/high/max).
	if _, err := create("deepseek-flash-thinking", "medium"); !errors.Is(err, ErrModelCapability) {
		t.Fatalf("unsupported effort error = %v, want ErrModelCapability", err)
	}

	// Valid effort is persisted on the run and forwarded to the gateway call.
	run, err := create("deepseek-flash-thinking", "low")
	if err != nil {
		t.Fatalf("create run with low effort: %v", err)
	}
	if run.ReasoningEffort != "low" {
		t.Fatalf("run.ReasoningEffort = %q, want low", run.ReasoningEffort)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatalf("execute run: %v", err)
	}
	f.vendor.mu.Lock()
	sent := make([]string, len(f.vendor.sent))
	for i, req := range f.vendor.sent {
		sent[i] = req.ReasoningEffort
	}
	f.vendor.mu.Unlock()
	if len(sent) == 0 || sent[0] != "low" {
		t.Fatalf("provider received reasoning_efforts %v, want first=low", sent)
	}

	// Re-reading the run still reports the persisted reasoning effort.
	snap, err := f.service.ReadRunSnapshot(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if snap.ReasoningEffort != "low" {
		t.Fatalf("snapshot reasoning_effort = %q, want low", snap.ReasoningEffort)
	}

	// Omitting reasoning_effort falls back to the model default ("high").
	defRun, err := create("deepseek-flash-thinking", "")
	if err != nil {
		t.Fatalf("create run with default effort: %v", err)
	}
	if defRun.ReasoningEffort != "high" {
		t.Fatalf("default run.ReasoningEffort = %q, want high", defRun.ReasoningEffort)
	}

	// Model without reasoning effort support refuses any explicit effort.
	useModel(t, f, func(m *llmgateway.ModelConfig) {
		m.Thinking = "disabled"
		m.ReasoningEffort = ""
		m.Capability.ReasoningEfforts = nil
	})
	if _, err := create(testModelKey, "low"); !errors.Is(err, ErrModelCapability) {
		t.Fatalf("non-thinking model effort error = %v, want ErrModelCapability", err)
	}
}

func TestCompactionUsesRunReasoningEffort(t *testing.T) {
	cf := newCompactionFixture(t, testSummary)
	startWith := func(modelKey, effort string, segs ...InstructionSegment) Run {
		t.Helper()
		payload := map[string]any{
			"conversation_id": cf.conversation.ID,
			"model_key":       modelKey,
			"instruction": map[string]any{
				"schema_version":       instructionSchemaVersion,
				"instruction_segments": segs,
			},
		}
		if effort != "" {
			payload["reasoning_effort"] = effort
		}
		receipt, err := cf.service.CreateRun(t.Context(), cf.alice, command(t, payload))
		if err != nil {
			t.Fatalf("create run: %v", err)
		}
		var run Run
		if err := json.Unmarshal(receipt.Outcome.Response, &run); err != nil {
			t.Fatal(err)
		}
		if err := cf.work(cf.alice, run.ID); err != nil {
			t.Fatalf("work run: %v", err)
		}
		got, err := cf.service.ReadRun(t.Context(), cf.alice, run.ID)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}

	// Build three turns so /compact has history to summarize.
	cf.threeTurns()
	beforeCalls := cf.vendor.calls()

	// Manual /compact run with reasoning_effort=low must send low to the provider.
	manual := startWith("deepseek-flash-thinking", "low", InstructionSegment{Type: "command", Command: "compact"})
	if manual.State != RunSucceeded || manual.ReasoningEffort != "low" {
		t.Fatalf("manual compact run = %+v", manual)
	}
	cf.vendor.mu.Lock()
	var compactEfforts []string
	for _, req := range cf.vendor.sent[beforeCalls:] {
		if isCompactionRequest(req) {
			compactEfforts = append(compactEfforts, req.ReasoningEffort)
		}
	}
	cf.vendor.mu.Unlock()
	if len(compactEfforts) != 1 || compactEfforts[0] != "low" {
		t.Fatalf("manual compact efforts = %v, want [low]", compactEfforts)
	}

	// Automatic compaction inside a chat run with reasoning_effort=low must also send low.
	cf.text("第四轮：增加更多细节")
	cf.text("第五轮：确认最终方案")
	cf.text("第六轮：补充灯光参数")
	cf.service.limits.AutoCompactPercent = 1
	beforeAuto := cf.vendor.calls()
	auto := startWith("deepseek-flash-thinking", "low", InstructionSegment{Type: "text", Text: "继续整理"})
	if auto.State != RunSucceeded || auto.ReasoningEffort != "low" {
		t.Fatalf("auto compact run = %+v", auto)
	}
	cf.vendor.mu.Lock()
	var autoEfforts []string
	for _, req := range cf.vendor.sent[beforeAuto:] {
		if isCompactionRequest(req) {
			autoEfforts = append(autoEfforts, req.ReasoningEffort)
		}
	}
	cf.vendor.mu.Unlock()
	if len(autoEfforts) != 1 || autoEfforts[0] != "low" {
		t.Fatalf("auto compact efforts = %v, want [low]", autoEfforts)
	}
}

func TestLegacyPreEffortStepReplaysWithoutConflict(t *testing.T) {
	f := setup(t)
	f.queue()
	conv := f.conversation(f.alice, f.canvasID)
	f.consent(f.alice, conv.ID)

	// Start with an old-style fixed-effort catalog (no ReasoningEfforts list,
	// older catalog version, deployment default "high") and pause after the
	// provider already produced and stored a paid result, before consuming it.
	thinking, err := f.service.models.Model("deepseek-flash-thinking")
	if err != nil {
		t.Fatal(err)
	}
	legacyModel := thinking
	legacyModel.Capability.ReasoningEfforts = nil
	legacyModel.ReasoningEffort = "high"
	legacyCatalog, err := llmgateway.NewCatalog("legacy-pre-effort-v1", legacyModel.Price.Currency, []llmgateway.ModelConfig{legacyModel})
	if err != nil {
		t.Fatal(err)
	}
	legacyGW, err := llmgateway.New(llmgateway.Config{
		Catalog:       legacyCatalog,
		Providers:     map[llmgateway.ProviderKey]llmgateway.Provider{llmgateway.ProviderOpenAICompatible: f.vendor},
		Credential:    func(string) (string, bool) { return "test", true },
		DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 5_000_000},
	})
	if err != nil {
		t.Fatal(err)
	}
	legacySvc, err := NewService(legacyGW, legacyCatalog, f.skills)
	if err != nil {
		t.Fatal(err)
	}
	f.service = legacySvc
	f.queue()

	receipt, err := f.service.CreateRun(t.Context(), f.alice, command(t, map[string]any{
		"conversation_id": conv.ID,
		"model_key":       "deepseek-flash-thinking",
		"instruction": map[string]any{
			"schema_version":       instructionSchemaVersion,
			"instruction_segments": []InstructionSegment{{Type: "text", Text: "升级前发送的消息"}},
		},
	}))
	if err != nil {
		t.Fatalf("create legacy run: %v", err)
	}
	var run Run
	if err := json.Unmarshal(receipt.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}

	// Simulate worker claiming and executing step 0 under the legacy catalog,
	// failing consumption after the provider already answered so the run returns
	// to queued with a recorded model step and a succeeded gateway request.
	held, err := legacySvc.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatalf("claim legacy run: %v", err)
	}
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
		res := scriptedResult(r)
		res.Text = "升级前已付费结果"
		return res, nil
	}
	runErr := func() error {
		chat := llmgateway.ChatRequest{
			ContractVersion: llmgateway.ContractVersion,
			ModelKey:        "deepseek-flash-thinking",
			OutputLimit:     legacyModel.Capability.MaxOutputTokens,
			Messages:        []llmgateway.Message{{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "升级前发送的消息"}}}},
		}
		stepID, bindingKey, err := legacySvc.prepareModelStep(t.Context(), f.alice, held, "", chat, contextComposition{Bytes: map[string]int{}}, nil)
		if err != nil {
			return err
		}
		if stepID == "" || bindingKey == "" {
			t.Fatal("missing step")
		}
		consumeAbort := errors.New("crash before business consume")
		_, err = legacyGW.Call(t.Context(), llmgateway.CallSession{
			Scope:         f.alice,
			Limits:        func(tx store.TxAccountScope) llmgateway.LimitView { return tx.LLMLimitView() },
			CallerService: callerService,
			CallerGroupID: held.RunID,
			GroupDeadline: held.Deadline,
			ModelKey:      "deepseek-flash-thinking",
			OutputLimit:   legacyModel.Capability.MaxOutputTokens,
			Deadline:      held.Deadline,
		}, llmgateway.CallInput{
			BindingKey: bindingKey,
			Chat:       chat,
			Consume:    func(store.TxAccountScope, llmgateway.Result) error { return consumeAbort },
		})
		if !errors.Is(err, consumeAbort) {
			return err
		}
		// Re-queue the run as rescue would after worker crash.
		_, err = f.db.Exec(`UPDATE creative_agent_runs SET state='queued', lease_until=NULL WHERE id=$1`, held.RunID)
		return err
	}()
	if runErr != nil {
		t.Fatalf("prepare legacy interrupted step: %v", runErr)
	}
	if calls := f.vendor.calls(); calls != 1 {
		t.Fatalf("legacy calls = %d, want 1", calls)
	}

	// Upgrade worker to the new catalog (new catalog version + configurable
	// ReasoningEfforts [low, high, max]) and replay the exact same step.
	upgradedModel := thinking
	upgradedModel.Capability.ReasoningEfforts = []string{"low", "high", "max"}
	upgradedModel.ReasoningEffort = "high"
	upgradedCatalog, err := llmgateway.NewCatalog("upgraded-effort-v2", upgradedModel.Price.Currency, []llmgateway.ModelConfig{upgradedModel})
	if err != nil {
		t.Fatal(err)
	}
	upgradedGW, err := llmgateway.New(llmgateway.Config{
		Catalog:       upgradedCatalog,
		Providers:     map[llmgateway.ProviderKey]llmgateway.Provider{llmgateway.ProviderOpenAICompatible: f.vendor},
		Credential:    func(string) (string, bool) { return "test", true },
		DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 5_000_000},
	})
	if err != nil {
		t.Fatal(err)
	}
	upgradedSvc, err := NewService(upgradedGW, upgradedCatalog, f.skills)
	if err != nil {
		t.Fatal(err)
	}
	reclaimed, err := upgradedSvc.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatalf("upgraded claimRun: %v", err)
	}
	if reclaimed.ReasoningEffort != "high" {
		t.Fatalf("reclaimed.ReasoningEffort = %q, want high", reclaimed.ReasoningEffort)
	}
	replayedChat := llmgateway.ChatRequest{
		ContractVersion: llmgateway.ContractVersion,
		ModelKey:        "deepseek-flash-thinking",
		ReasoningEffort: reclaimed.ReasoningEffort,
		OutputLimit:     upgradedModel.Capability.MaxOutputTokens,
		Messages:        []llmgateway.Message{{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "升级前发送的消息"}}}},
	}
	_, bindingKey, err := upgradedSvc.prepareModelStep(t.Context(), f.alice, reclaimed, "", replayedChat, contextComposition{Bytes: map[string]int{}}, nil)
	if err != nil {
		t.Fatalf("upgraded prepareModelStep falsely rejected legacy step: %v", err)
	}
	consumedText := ""
	outcome, err := upgradedGW.Call(t.Context(), llmgateway.CallSession{
		Scope:           f.alice,
		Limits:          func(tx store.TxAccountScope) llmgateway.LimitView { return tx.LLMLimitView() },
		CallerService:   callerService,
		CallerGroupID:   reclaimed.RunID,
		GroupDeadline:   reclaimed.Deadline,
		ModelKey:        "deepseek-flash-thinking",
		ReasoningEffort: reclaimed.ReasoningEffort,
		OutputLimit:     upgradedModel.Capability.MaxOutputTokens,
		Deadline:        reclaimed.Deadline,
	}, llmgateway.CallInput{
		BindingKey: bindingKey,
		Chat:       replayedChat,
		Consume: func(_ store.TxAccountScope, res llmgateway.Result) error {
			consumedText = res.Text
			return nil
		},
	})
	if err != nil {
		t.Fatalf("upgraded gateway replay failed: %v", err)
	}
	if outcome.Dispatched || f.vendor.calls() != 1 || consumedText != "升级前已付费结果" {
		t.Fatalf("replay should consume existing paid result without extra call: dispatched=%v calls=%d text=%q",
			outcome.Dispatched, f.vendor.calls(), consumedText)
	}
}

func TestWakeDoesNotMergeDifferentReasoningEfforts(t *testing.T) {
	f := setup(t)
	f.queue()
	conv := f.conversation(f.alice, f.canvasID)
	f.consent(f.alice, conv.ID)

	createDoneRun := func(effort string) Run {
		t.Helper()
		receipt, err := f.service.CreateRun(t.Context(), f.alice, command(t, map[string]any{
			"conversation_id":  conv.ID,
			"model_key":        "deepseek-flash-thinking",
			"reasoning_effort": effort,
			"instruction": map[string]any{
				"schema_version":       instructionSchemaVersion,
				"instruction_segments": []InstructionSegment{{Type: "text", Text: "任务 " + effort}},
			},
		}))
		if err != nil {
			t.Fatal(err)
		}
		var run Run
		if err := json.Unmarshal(receipt.Outcome.Response, &run); err != nil {
			t.Fatal(err)
		}
		if err := f.work(f.alice, run.ID); err != nil {
			t.Fatal(err)
		}
		return run
	}

	lowRun := createDoneRun("low")
	maxRun := createDoneRun("max")

	// Insert one pending notice per run (same conversation, model, and nil skill).
	base := time.Now().UTC().Truncate(time.Millisecond)
	insertRealNotice := func(source Run, at time.Time) string {
		t.Helper()
		var msgID string
		if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			m, err := f.service.appendMessageInTx(t.Context(), tx, conv.ID, newMessage{
				Role: "user", Status: "complete",
				Body: Body{Blocks: []Block{{Type: "text", Text: "后台任务完成"}}},
			})
			msgID = m.ID
			return err
		}); err != nil {
			t.Fatal(err)
		}
		id := "cctask_" + uuid.NewString()
		if _, err := f.db.Exec(`INSERT INTO creative_agent_tool_tasks(id,account_id,conversation_id,canvas_id,source_run_id,tool_step_id,tool_key,source_id,mode,state,result,finished_at,model_key,notification_state,notification_message_id,revision)
VALUES($1,'agent-a',$2,$3,$4,$5,'generate_node',$6,'background','succeeded','{}',$7,'deepseek-flash-thinking','pending',$8,2)`,
			id, conv.ID, f.canvasID, source.ID, "ccst_"+uuid.NewString(), "src_"+id, at, msgID); err != nil {
			t.Fatal(err)
		}
		return id
	}

	nLow := insertRealNotice(lowRun, base)
	f.schedule(nLow)
	nMax := insertRealNotice(maxRun, base.Add(time.Second))
	f.schedule(nMax)

	// Scheduling nMax must not push nLow's wake_after forward — they are distinct groups.
	if got := f.wakeAt(nLow); !got.Equal(base.Add(wakeQuiet)) {
		t.Fatalf("low notice wake_after moved to %v, want %v (separate from max)", got.Sub(base), wakeQuiet)
	}

	// Make both due and wake: nLow opens a low wake run; nMax must NOT be
	// attached to nLow's wake run (it is postponed while the conversation is busy).
	f.dueNow(nLow, nMax)
	if _, err := f.service.WakeDueToolTasks(t.Context(), f.st, 10); err != nil {
		t.Fatalf("WakeDueToolTasks: %v", err)
	}
	var lowWakeRun, maxWakeRun *string
	if err := f.db.QueryRow(`SELECT wake_run_id FROM creative_agent_tool_tasks WHERE id=$1`, nLow).Scan(&lowWakeRun); err != nil {
		t.Fatal(err)
	}
	if err := f.db.QueryRow(`SELECT wake_run_id FROM creative_agent_tool_tasks WHERE id=$1`, nMax).Scan(&maxWakeRun); err != nil {
		t.Fatal(err)
	}
	if lowWakeRun == nil || *lowWakeRun == "" {
		t.Fatal("expected low notice to open a wake run")
	}
	if maxWakeRun != nil && *maxWakeRun == *lowWakeRun {
		t.Fatalf("max notice was wrongly merged into low wake run %s", *lowWakeRun)
	}
	wokeLow, err := f.service.ReadRun(t.Context(), f.alice, *lowWakeRun)
	if err != nil {
		t.Fatal(err)
	}
	if wokeLow.ReasoningEffort != "low" {
		t.Fatalf("low wake run effort = %q, want low", wokeLow.ReasoningEffort)
	}
}

func TestWithdrawnReasoningEffortRefusesClaimRetryAndWake(t *testing.T) {
	f := setup(t)
	f.queue()
	conv := f.conversation(f.alice, f.canvasID)
	f.consent(f.alice, conv.ID)

	receipt, err := f.service.CreateRun(t.Context(), f.alice, command(t, map[string]any{
		"conversation_id":  conv.ID,
		"model_key":        "deepseek-flash-thinking",
		"reasoning_effort": "low",
		"instruction": map[string]any{
			"schema_version":       instructionSchemaVersion,
			"instruction_segments": []InstructionSegment{{Type: "text", Text: "低强度任务"}},
		},
	}))
	if err != nil {
		t.Fatal(err)
	}
	var queuedRun Run
	if err := json.Unmarshal(receipt.Outcome.Response, &queuedRun); err != nil {
		t.Fatal(err)
	}

	// Shrink catalog to empty ReasoningEfforts with fixed default "high":
	// claimRun must refuse the queued "low" run instead of silently running "high".
	thinking, err := f.service.models.Model("deepseek-flash-thinking")
	if err != nil {
		t.Fatal(err)
	}
	fixedHigh := thinking
	fixedHigh.Capability.ReasoningEfforts = nil
	fixedHigh.ReasoningEffort = "high"
	shrunkCatalog, err := llmgateway.NewCatalog("shrunk-fixed-high", fixedHigh.Price.Currency, []llmgateway.ModelConfig{fixedHigh})
	if err != nil {
		t.Fatal(err)
	}
	shrunkGW, err := llmgateway.New(llmgateway.Config{
		Catalog:       shrunkCatalog,
		Providers:     map[llmgateway.ProviderKey]llmgateway.Provider{llmgateway.ProviderOpenAICompatible: f.vendor},
		Credential:    func(string) (string, bool) { return "test", true },
		DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 5_000_000},
	})
	if err != nil {
		t.Fatal(err)
	}
	shrunkSvc, err := NewService(shrunkGW, shrunkCatalog, f.skills)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := shrunkSvc.claimRun(t.Context(), f.alice, queuedRun.ID); !errors.Is(err, ErrRunState) {
		t.Fatalf("claimRun after effort withdrawn = %v, want ErrRunState (ended queued)", err)
	}
	ended, err := shrunkSvc.ReadRun(t.Context(), f.alice, queuedRun.ID)
	if err != nil {
		t.Fatal(err)
	}
	if ended.State != RunFailed || ended.ErrorCode != "creative_model_capability_missing" {
		t.Fatalf("ended run = state:%s code:%s, want failed/creative_model_capability_missing", ended.State, ended.ErrorCode)
	}

	// RetryRun against the frozen "low" run must also be refused as ErrModelCapability.
	if _, err := shrunkSvc.RetryRun(t.Context(), f.alice, command(t, map[string]any{
		"run_id":   queuedRun.ID,
		"step_ids": []string{"ccst_any"},
	})); !errors.Is(err, ErrModelCapability) {
		t.Fatalf("RetryRun after effort withdrawn = %v, want ErrModelCapability", err)
	}

	// applyFrozenReasoningEffort unit checks: fixed "high" still allows a run frozen on "high",
	// and refuses "low"; narrowed list [high, max] refuses "low".
	mFixed := fixedHigh
	if eff, err := applyFrozenReasoningEffort(&mFixed, "high"); err != nil || eff != "" {
		t.Fatalf("fixed high on frozen high = (%q, %v), want (\"\", nil)", eff, err)
	}
	if _, err := applyFrozenReasoningEffort(&mFixed, "low"); !errors.Is(err, ErrModelCapability) {
		t.Fatalf("fixed high on frozen low = %v, want ErrModelCapability", err)
	}
	mNarrow := thinking
	mNarrow.Capability.ReasoningEfforts = []string{"high", "max"}
	if _, err := applyFrozenReasoningEffort(&mNarrow, "low"); !errors.Is(err, ErrModelCapability) {
		t.Fatalf("narrowed [high,max] on frozen low = %v, want ErrModelCapability", err)
	}
}
