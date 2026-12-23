package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/cloudwego/eino/schema"
	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestLibraryClosedRedactsTranscriptArgumentsAndResultsPure(t *testing.T) {
	const canary = "CANARY-CHARACTER-ATTRIBUTION-9911"
	for _, toolName := range []string{createCharacterTool, reviseCharacterTool} {
		if !libraryResultTool(toolName, "") {
			t.Errorf("%s missing from libraryResultTool", toolName)
		}
		if !libraryProtectedTool(toolName) {
			t.Errorf("%s missing from libraryProtectedTool", toolName)
		}
		assistantBody := Body{
			Blocks: []Block{{Type: "text", Text: "正在写入角色卡"}},
			ToolCalls: []MessageCall{{
				ID:        "call_1",
				Name:      toolName,
				Arguments: fmt.Sprintf(`{"name":"芙宁娜","attribution":%q}`, canary),
			}},
		}
		closedAssistant := transcriptLine("assistant", assistantBody, false, true)
		if strings.Contains(closedAssistant, canary) {
			t.Errorf("%s closed transcript leaked arguments: %s", toolName, closedAssistant)
		}
		wantPlaceholder := fmt.Sprintf("\n调用 %s（[素材库检索已关闭，参数已省略]）", toolName)
		if !strings.Contains(closedAssistant, strings.TrimSpace(wantPlaceholder)) {
			t.Errorf("%s closed transcript missing placeholder: %s", toolName, closedAssistant)
		}
		openAssistant := transcriptLine("assistant", assistantBody, true, true)
		if !strings.Contains(openAssistant, canary) {
			t.Errorf("%s open transcript dropped arguments: %s", toolName, openAssistant)
		}

		toolBody := Body{
			ToolName: toolName,
			Blocks:   []Block{{Type: "text", Text: fmt.Sprintf(`{"title":"芙宁娜","character":{"name":%q}}`, canary)}},
		}
		closedTool := transcriptLine("tool", toolBody, false, true)
		if strings.Contains(closedTool, canary) || !strings.Contains(closedTool, libraryWithheld) {
			t.Errorf("%s closed tool transcript leaked result: %s", toolName, closedTool)
		}
	}

	// Secondary projections (P0-3): read_history / read_run_result with
	// contains_library=true OR missing legacy marker fail closed when !library,
	// while explicit contains_library=false stays readable.
	for _, toolName := range []string{readHistoryTool, readResultTool} {
		withLib := fmt.Sprintf(`{"messages":[{"text":%q}],"contains_library":true}`, canary)
		withoutLib := `{"messages":[{"text":"普通画布对话"}],"contains_library":false}`
		legacy := fmt.Sprintf(`{"messages":[{"text":%q}]}`, canary)

		if !payloadContainsLibrary(toolName, "", withLib) {
			t.Errorf("%s contains_library=true not detected", toolName)
		}
		if payloadContainsLibrary(toolName, "", withoutLib) {
			t.Errorf("%s contains_library=false falsely flagged", toolName)
		}
		if !payloadContainsLibrary(toolName, "", legacy) {
			t.Errorf("%s legacy missing marker must fail closed", toolName)
		}
		refusal := `{"success":false,"code":"render_error","message":"WebGL 上下文丢失"}`
		if payloadContainsLibrary(toolName, "", refusal) {
			t.Errorf("%s plain refusal envelope must not be treated as library payload", toolName)
		}
		for _, status := range []string{"failed", "expired", "cancelled"} {
			statusErr := fmt.Sprintf(`{"status":%q,"error":{"code":"render_error","message":"WebGL 上下文丢失"}}`, status)
			if payloadContainsLibrary(toolName, "", statusErr) {
				t.Errorf("%s plain status=%s envelope must not be treated as library payload", toolName, status)
			}
		}
		refusalWithBody := fmt.Sprintf(`{"success":false,"code":"partial","text":%q}`, canary)
		if !payloadContainsLibrary(toolName, "", refusalWithBody) {
			t.Errorf("%s error payload with text body must still fail closed", toolName)
		}
		statusWithRevs := `{"status":"failed","content_revision_ids":["ccrv_1"]}`
		if !payloadContainsLibrary(toolName, "", statusWithRevs) {
			t.Errorf("%s status error payload with content_revision_ids must fail closed", toolName)
		}
		// In compaction transcripts, contentReadTool strips read_history and
		// read_run_result bodies unconditionally (zero canary leak).
		closedLine := transcriptLine("tool", Body{ToolName: toolName, Blocks: []Block{{Type: "text", Text: withLib}}}, false, true)
		if strings.Contains(closedLine, canary) {
			t.Errorf("%s closed transcript leaked secondary projection: %s", toolName, closedLine)
		}
		legacyLine := transcriptLine("tool", Body{ToolName: toolName, Blocks: []Block{{Type: "text", Text: legacy}}}, false, true)
		if strings.Contains(legacyLine, canary) {
			t.Errorf("%s legacy closed transcript leaked secondary projection: %s", toolName, legacyLine)
		}
	}
	if !contextItemContainsLibrary([]byte(`{"tool_name":"read_history","contains_library":true}`)) {
		t.Error("contextItemContainsLibrary missed explicit true")
	}
	if contextItemContainsLibrary([]byte(`{"tool_name":"read_history","contains_library":false}`)) {
		t.Error("contextItemContainsLibrary falsely flagged explicit false")
	}
	if !contextItemContainsLibrary([]byte(`{"tool_input":{"name":"read_history"}}`)) {
		t.Error("contextItemContainsLibrary failed to fail-closed on legacy read_history")
	}
	if contextItemContainsLibrary([]byte(`{"tool_input":{"name":"read_canvas"}}`)) {
		t.Error("contextItemContainsLibrary falsely flagged legacy read_canvas")
	}
}

// Priority Experiment 3 (character card privacy half):
// Canary text in character card create/revise calls must NEVER leave in either
// outbound gateway requests (assistant ToolCalls[].Arguments + tool results) or
// compaction transcripts once library search is turned off; existing summaries
// are retired on toggle; and toggling library search off between bindMessages
// and dispatch Admit is blocked with ErrLibraryClosed.
func TestPriorityExperiment3CharacterCardCanaryZeroLeakAfterLibraryClosed(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	c := f.conversation(f.alice, f.canvasID)
	f.agree(f.alice, true)

	img := f.unlistedImage()
	const createCanary = "CANARY-CREATE-ATTR-77123"
	const reviseCanary = "CANARY-REVISE-APPEAR-88456"

	createArgs := fmt.Sprintf(`{"name":"芙宁娜","appearance":"白发异色瞳","views":[{"content_revision_id":%q,"view":"front"}],"attribution":%q}`, img, createCanary)
	var createdAssetID string

	turn := 0
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
		if len(r.Chat.Tools) == 0 {
			return scriptedResult(r), nil
		}
		turn++
		switch turn {
		case 1:
			return scriptedResult(r, call("cc1", 0, createCharacterTool, createArgs)), nil
		case 2:
			res := toolResult(r, 0)
			var card createCharacterToolResult
			if err := json.Unmarshal([]byte(res), &card); err != nil || card.AssetID == "" {
				t.Fatalf("unexpected create result: %s (%v)", res, err)
			}
			createdAssetID = card.AssetID
			reviseArgs := fmt.Sprintf(`{"asset_id":%q,"expected_revision":"1","appearance":%q}`, createdAssetID, reviseCanary)
			return scriptedResult(r, call("cc2", 0, reviseCharacterTool, reviseArgs)), nil
		default:
			return scriptedResult(r), nil
		}
	}
	run1, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "帮我建角色卡并修改"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run1.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := f.service.ReadRun(ctx, f.alice, run1.ID); err != nil || got.State != RunSucceeded {
		t.Fatalf("run1=%+v err=%v", got, err)
	}

	// Seed a live compaction checkpoint created while library search was open.
	if _, err := f.db.Exec(`INSERT INTO creative_agent_compactions
		(account_id,id,conversation_id,run_id,covers_through_ordinal,summary,trigger,model_key,tokens_before,tokens_after,created_at)
		VALUES ('agent-a','cccp_00000000-0000-4000-8000-000000000099',$1,$2,1,$3,'manual','m',100,50,now())`,
		c.ID, run1.ID, "旧摘要含 "+createCanary); err != nil {
		t.Fatal(err)
	}

	// Turn library search OFF: old checkpoint must be retired immediately.
	f.agree(f.alice, false)
	if n := f.count("creative_agent_compactions", "conversation_id=$1 AND invalidated_at IS NULL", c.ID); n != 0 {
		t.Fatalf("closing library search did not invalidate live compaction checkpoints: %d", n)
	}

	// Run 2 with library OFF: verify real outbound gateway request has zero canary
	// and redacts BOTH tool call arguments and tool results while keeping pairing valid.
	var observedReq llmgateway.ChatRequest
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
		if len(r.Chat.Tools) > 0 {
			observedReq = r.Chat
		}
		return scriptedResult(r), nil
	}
	run2, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "继续聊聊"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run2.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := f.service.ReadRun(ctx, f.alice, run2.ID); err != nil || got.State != RunSucceeded {
		t.Fatalf("run2=%+v err=%v", got, err)
	}
	for _, tool := range observedReq.Tools {
		if tool.Name == createCharacterTool || tool.Name == reviseCharacterTool {
			t.Fatalf("tool %s still exposed when library closed", tool.Name)
		}
	}
	rawReq, err := json.Marshal(observedReq)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{createCanary, reviseCanary, "芙宁娜"} {
		if strings.Contains(string(rawReq), secret) {
			t.Fatalf("closed library outbound request leaked %q:\n%s", secret, rawReq)
		}
	}
	redactedArgsCount := 0
	withheldResultsCount := 0
	callIDs := map[string]bool{}
	resultIDs := map[string]bool{}
	for _, m := range observedReq.Messages {
		for _, tc := range m.ToolCalls {
			callIDs[tc.ID] = true
			if tc.Name == createCharacterTool || tc.Name == reviseCharacterTool {
				if string(tc.Arguments) != libraryArgsWithheld {
					t.Errorf("assistant %s arguments not withheld: %s", tc.Name, tc.Arguments)
				}
				redactedArgsCount++
			}
		}
		if m.ToolCallID != "" {
			resultIDs[m.ToolCallID] = true
			for _, b := range m.Blocks {
				if b.Text == libraryWithheld {
					withheldResultsCount++
				}
			}
		}
	}
	if redactedArgsCount != 2 || withheldResultsCount != 2 || len(callIDs) != len(resultIDs) {
		t.Fatalf("pairing or redaction counts wrong: args=%d results=%d calls=%v resultsMap=%v", redactedArgsCount, withheldResultsCount, callIDs, resultIDs)
	}
	// Stored DB messages must remain unmutated.
	if n := f.count("creative_agent_messages", "conversation_id=$1 AND body::text LIKE $2", c.ID, "%"+createCanary+"%"); n == 0 {
		t.Fatal("bindMessages mutated persisted DB arguments")
	}

	// Compaction transcript with library OFF must also contain zero canary.
	var maxOrd int64
	if err := f.db.QueryRow(`SELECT max(ordinal) FROM creative_agent_messages WHERE conversation_id=$1`, c.ID).Scan(&maxOrd); err != nil {
		t.Fatal(err)
	}
	var compactReq llmgateway.ChatRequest
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		compactReq, err = f.service.compactionRequestInTx(ctx, tx, c.ID, compactionPlan{CoversThrough: maxOrd}, 1<<20)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	rawCompact, err := json.Marshal(compactReq)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{createCanary, reviseCanary, "芙宁娜"} {
		if strings.Contains(string(rawCompact), secret) {
			t.Fatalf("closed library compaction transcript leaked %q:\n%s", secret, rawCompact)
		}
	}
	if !strings.Contains(string(rawCompact), "[素材库检索已关闭，参数已省略]") {
		t.Fatalf("compaction transcript missing argument redaction marker: %s", rawCompact)
	}

	// Dispatch guard window (P2-5): drive the REAL production runExecution
	// Admit callback (not a hand-mirrored copy). Bind unredacted character call
	// arguments while library is ON, then toggle library OFF before Admit ->
	// Admit must fail with ErrLibraryClosed.
	f.agree(f.alice, true)
	run3, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "再看一眼"})
	if err != nil {
		t.Fatal(err)
	}
	held3, err := f.service.claimRun(ctx, f.alice, run3.ID)
	if err != nil {
		t.Fatal(err)
	}
	exec3, err := f.service.newRunExecution(ctx, f.alice, held3)
	if err != nil {
		t.Fatal(err)
	}
	src := []*schema.Message{
		{
			Role: schema.Assistant,
			ToolCalls: []schema.ToolCall{{
				ID:       "call_char",
				Function: schema.FunctionCall{Name: createCharacterTool, Arguments: createArgs},
			}},
		},
	}
	gw := []llmgateway.Message{
		{
			Role: llmgateway.RoleAssistant,
			ToolCalls: []llmgateway.ToolCall{{
				ID:        "call_char",
				Name:      createCharacterTool,
				Arguments: json.RawMessage(createArgs),
			}},
		},
	}
	if _, err := exec3.runtime.bindMessages(ctx, src, gw); err != nil {
		t.Fatal(err)
	}
	if !exec3.runtime.carriesLibrary() {
		t.Fatal("binding unredacted create_character arguments did not mark carriesLibrary")
	}
	f.agree(f.alice, false)
	err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		return exec3.admitDispatchInTx(ctx, tx)
	})
	if !errors.Is(err, ErrLibraryClosed) {
		t.Fatalf("expected ErrLibraryClosed from production Admit on mid-flight toggle, got %v", err)
	}
}

// P0-1: Closing library search must block all three compaction race windows,
// WITH a non-empty PreviousID referencing a prior summary containing canary text:
//  1. Queued compaction executed after library closed: invalidated PreviousID is
//     not spliced back and outbound compaction request has zero canary.
//  2. Library closed between build tx and gateway dispatch Admit: Admit rejects
//     the stale request and compactInRun rebuilds a redacted request with zero canary.
//  3. Library closed while compaction model call is in flight (between Admit and
//     Consume): Consume refuses to activate the late summary (0 active checkpoints).
func TestP01CompactionConsentRaceWindows(t *testing.T) {
	const prevCanary = "CANARY-PREV-SUMMARY-P01-4422"
	const cardCanary = "CANARY-CARD-MSG-P01-8899"

	setupWithPreviousSummary := func(t *testing.T) (*fixture, Conversation, string, int64) {
		t.Helper()
		f := setup(t)
		f.queue()
		c := f.conversation(f.alice, f.canvasID)
		f.agree(f.alice, true)

		// Turn 1..3: create a character card message containing cardCanary plus ordinary turns.
		img := f.unlistedImage()
		createArgs := fmt.Sprintf(`{"name":"芙宁娜","appearance":"白发异色瞳","views":[{"content_revision_id":%q,"view":"front"}],"attribution":%q}`, img, cardCanary)
		turn := 0
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			if len(r.Chat.Tools) == 0 {
				return scriptedResult(r), nil
			}
			turn++
			if turn == 1 {
				return scriptedResult(r, call("c1", 0, createCharacterTool, createArgs)), nil
			}
			return scriptedResult(r), nil
		}
		for _, text := range []string{"建卡", "继续一", "继续二", "继续三"} {
			r, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: text})
			if err != nil {
				t.Fatal(err)
			}
			if err := f.work(f.alice, r.ID); err != nil {
				t.Fatal(err)
			}
		}
		var maxOrd int64
		if err := f.db.QueryRow(`SELECT max(ordinal) FROM creative_agent_messages WHERE conversation_id=$1`, c.ID).Scan(&maxOrd); err != nil {
			t.Fatal(err)
		}
		prevID := "cccp_" + uuid.NewString()
		var runID string
		if err := f.db.QueryRow(`SELECT id FROM creative_agent_runs WHERE conversation_id=$1 ORDER BY created_at LIMIT 1`, c.ID).Scan(&runID); err != nil {
			t.Fatal(err)
		}
		// Seed active previous summary covering ordinal 1 with prevCanary.
		if _, err := f.db.Exec(`INSERT INTO creative_agent_compactions
			(account_id,id,conversation_id,run_id,covers_through_ordinal,summary,trigger,model_key,tokens_before,tokens_after,created_at)
			VALUES ('agent-a',$1,$2,$3,1,$4,'manual',$5,100,50,now())`,
			prevID, c.ID, runID, "旧摘要携带 "+prevCanary, testModelKey); err != nil {
			t.Fatal(err)
		}
		return f, c, prevID, maxOrd
	}

	validCompactionText := "## 创作目标与当前方向\n继续创作角色视觉方案并保持一致风格与构图要求，以下为交接摘要正文内容。"

	t.Run("window1_queued_compaction_after_library_closed_drops_invalidated_previous", func(t *testing.T) {
		f, c, prevID, maxOrd := setupWithPreviousSummary(t)
		ctx := t.Context()

		// Queue /compact while library is ON -> compaction_plan records non-empty PreviousID!
		compactRun, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "command", Command: compactCommand})
		if err != nil {
			t.Fatal(err)
		}
		planned, err := readCompactionRun(ctx, f.alice, compactRun.ID)
		if err != nil || planned.Plan.PreviousID != prevID {
			t.Fatalf("precondition: expected plan.PreviousID=%s, got %+v (%v)", prevID, planned.Plan, err)
		}
		if planned.Plan.CoversThrough <= planned.Plan.From {
			planned.Plan.CoversThrough = maxOrd
			rawPlan, _ := json.Marshal(planned.Plan)
			if _, err := f.db.Exec(`UPDATE creative_agent_runs SET compaction_plan=$2 WHERE id=$1`, compactRun.ID, rawPlan); err != nil {
				t.Fatal(err)
			}
		}

		// Close library BEFORE worker executes the queued compaction.
		f.agree(f.alice, false)

		var observedCompact string
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			raw, _ := json.Marshal(r.Chat)
			observedCompact = string(raw)
			res := scriptedResult(r)
			res.Text = validCompactionText
			return res, nil
		}
		if err := f.work(f.alice, compactRun.ID); err != nil {
			t.Fatal(err)
		}
		if observedCompact == "" {
			t.Fatal("compaction model call did not execute")
		}
		for _, secret := range []string{prevCanary, cardCanary, "芙宁娜"} {
			if strings.Contains(observedCompact, secret) {
				t.Fatalf("Window 1 leaked %q in compaction request:\n%s", secret, observedCompact)
			}
		}
		// New checkpoint must have NULL previous_compaction_id (never linking invalidated prevID).
		var linkedPrev *string
		if err := f.db.QueryRow(`SELECT previous_compaction_id FROM creative_agent_compactions WHERE run_id=$1`, compactRun.ID).Scan(&linkedPrev); err != nil {
			t.Fatal(err)
		}
		if linkedPrev != nil {
			t.Fatalf("Window 1 linked invalidated previous_compaction_id=%q", *linkedPrev)
		}
	})

	t.Run("window2_library_closed_between_build_and_dispatch_rebuilds_redacted", func(t *testing.T) {
		f, c, prevID, _ := setupWithPreviousSummary(t)
		ctx := t.Context()

		compactRun, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "command", Command: compactCommand})
		if err != nil {
			t.Fatal(err)
		}
		planned, err := readCompactionRun(ctx, f.alice, compactRun.ID)
		if err != nil || planned.Plan.PreviousID != prevID {
			t.Fatalf("precondition: expected plan.PreviousID=%s, got %+v (%v)", prevID, planned.Plan, err)
		}

		// Close library right after the first build tx commits, BEFORE gateway Admit runs!
		f.service.testBeforeCompactionDispatch = func() {
			f.agree(f.alice, false)
		}
		var sentRequests []string
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			raw, _ := json.Marshal(r.Chat)
			sentRequests = append(sentRequests, string(raw))
			res := scriptedResult(r)
			res.Text = validCompactionText
			return res, nil
		}
		if err := f.work(f.alice, compactRun.ID); err != nil {
			t.Fatal(err)
		}
		if len(sentRequests) != 1 {
			t.Fatalf("expected exactly 1 redacted gateway dispatch after rebuild, got %d", len(sentRequests))
		}
		for _, secret := range []string{prevCanary, cardCanary, "芙宁娜"} {
			if strings.Contains(sentRequests[0], secret) {
				t.Fatalf("Window 2 leaked %q in dispatched compaction request:\n%s", secret, sentRequests[0])
			}
		}
	})

	t.Run("window3_library_closed_in_flight_refuses_to_activate_late_summary", func(t *testing.T) {
		f, c, prevID, _ := setupWithPreviousSummary(t)
		ctx := t.Context()

		compactRun, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "command", Command: compactCommand})
		if err != nil {
			t.Fatal(err)
		}
		planned, err := readCompactionRun(ctx, f.alice, compactRun.ID)
		if err != nil || planned.Plan.PreviousID != prevID {
			t.Fatalf("precondition: expected plan.PreviousID=%s, got %+v (%v)", prevID, planned.Plan, err)
		}

		// Close library WHILE the compaction model call is in flight (after Admit, before Consume).
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			f.agree(f.alice, false)
			res := scriptedResult(r)
			res.Text = validCompactionText + " 含延迟摘要 " + cardCanary
			return res, nil
		}
		if err := f.work(f.alice, compactRun.ID); err != nil {
			t.Fatal(err)
		}
		// Zero active compaction checkpoints may exist after library closed in flight!
		if n := f.count("creative_agent_compactions", "conversation_id=$1 AND invalidated_at IS NULL", c.ID); n != 0 {
			t.Fatalf("Window 3 activated %d stale compaction checkpoint(s) after library closed in flight", n)
		}
	})
}

// P0-2:
// (a) Run created with frozen compaction summary -> library closed before worker
//
//	runs -> outbound request omits invalidated summary (zero canary), AND
//	invalidating a bound summary between bindMessages and production Admit
//	refuses dispatch cleanly.
//
// (b) Canary appearing ONLY in historical ReasoningContent of a protected
//
//	character tool call is cleared when library search is closed.
func TestP02FrozenCompactionInvalidationAndReasoningRedaction(t *testing.T) {
	t.Run("frozen_compaction_summary_dropped_when_library_closed_before_execution_and_dispatch", func(t *testing.T) {
		f := setup(t)
		f.queue()
		ctx := t.Context()
		c := f.conversation(f.alice, f.canvasID)
		f.agree(f.alice, true)

		const summaryCanary = "CANARY-FROZEN-SUMMARY-P02-5511"
		r0, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "第一轮"})
		if err != nil {
			t.Fatal(err)
		}
		if err := f.work(f.alice, r0.ID); err != nil {
			t.Fatal(err)
		}
		compID := "cccp_" + uuid.NewString()
		if _, err := f.db.Exec(`INSERT INTO creative_agent_compactions
			(account_id,id,conversation_id,run_id,covers_through_ordinal,summary,trigger,model_key,tokens_before,tokens_after,created_at)
			VALUES ('agent-a',$1,$2,$3,2,$4,'manual',$5,100,50,now())`,
			compID, c.ID, r0.ID, "交接摘要 "+summaryCanary, testModelKey); err != nil {
			t.Fatal(err)
		}

		// Freeze run1 while library is ON (creative_run_inputs now holds summaryCanary).
		run1, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "冻结后关库"})
		if err != nil {
			t.Fatal(err)
		}
		if n := f.count("creative_run_inputs", "run_id=$1 AND input_role='compaction'", run1.ID); n == 0 {
			t.Fatal("precondition: run1 did not freeze compaction summary")
		}

		// Close library AFTER freeze and BEFORE worker runs.
		f.agree(f.alice, false)
		var sentRaw string
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			if len(r.Chat.Tools) > 0 {
				b, _ := json.Marshal(r.Chat)
				sentRaw = string(b)
			}
			return scriptedResult(r), nil
		}
		if err := f.work(f.alice, run1.ID); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(sentRaw, summaryCanary) {
			t.Fatalf("frozen invalidated summary leaked into outbound request:\n%s", sentRaw)
		}

		// Also verify bind->dispatch window: bind active compaction summary while
		// library is ON, then close library before production Admit -> ErrLibraryClosed!
		f.agree(f.alice, true)
		compID2 := "cccp_" + uuid.NewString()
		if _, err := f.db.Exec(`INSERT INTO creative_agent_compactions
			(account_id,id,conversation_id,run_id,covers_through_ordinal,summary,trigger,model_key,tokens_before,tokens_after,created_at)
			VALUES ('agent-a',$1,$2,$3,2,$4,'manual',$5,100,50,now())`,
			compID2, c.ID, run1.ID, "交接摘要2 "+summaryCanary, testModelKey); err != nil {
			t.Fatal(err)
		}
		run2, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "绑定后关库"})
		if err != nil {
			t.Fatal(err)
		}
		held2, err := f.service.claimRun(ctx, f.alice, run2.ID)
		if err != nil {
			t.Fatal(err)
		}
		exec2, err := f.service.newRunExecution(ctx, f.alice, held2)
		if err != nil {
			t.Fatal(err)
		}
		gw := make([]llmgateway.Message, len(exec2.prompt))
		for i, m := range exec2.prompt {
			gw[i] = llmgateway.Message{Role: llmgateway.Role(m.Role), Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: m.Content}}}
		}
		if _, err := exec2.runtime.bindMessages(ctx, exec2.prompt, gw); err != nil {
			t.Fatal(err)
		}
		if !slices.Contains(exec2.runtime.boundCompactions(), compID2) {
			t.Fatalf("boundCompactions=%v missing %s", exec2.runtime.boundCompactions(), compID2)
		}
		f.agree(f.alice, false)
		err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			return exec2.admitDispatchInTx(ctx, tx)
		})
		if !errors.Is(err, ErrLibraryClosed) {
			t.Fatalf("expected ErrLibraryClosed when bound compaction invalidated before Admit, got %v", err)
		}
	})

	t.Run("reasoning_only_canary_on_protected_call_redacted_when_library_closed", func(t *testing.T) {
		f := setup(t)
		useModel(t, f, func(m *llmgateway.ModelConfig) { m.Thinking = "enabled" })
		f.queue()
		c := f.conversation(f.alice, f.canvasID)
		f.agree(f.alice, true)

		const reasoningCanary = "CANARY-REASONING-ONLY-P02-7744"
		img := f.unlistedImage()
		createArgs := fmt.Sprintf(`{"name":"测试角色","appearance":"短发","views":[{"content_revision_id":%q,"view":"front"}]}`, img)
		turn := 0
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			if len(r.Chat.Tools) == 0 {
				return scriptedResult(r), nil
			}
			turn++
			if turn == 1 {
				res := scriptedResult(r, call("r1", 0, createCharacterTool, createArgs))
				res.Reasoning = "思考过程：" + reasoningCanary
				return res, nil
			}
			return scriptedResult(r), nil
		}
		run1, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "建卡"})
		if err != nil {
			t.Fatal(err)
		}
		if err := f.work(f.alice, run1.ID); err != nil {
			t.Fatal(err)
		}
		if n := f.count("creative_agent_messages", "conversation_id=$1 AND reasoning LIKE $2", c.ID, "%"+reasoningCanary+"%"); n == 0 {
			t.Fatal("precondition: reasoning canary was not persisted on assistant message")
		}

		// Close library and run turn 2 with thinking model (HandsBackReasoning=true).
		f.agree(f.alice, false)
		var sentRaw string
		f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
			if len(r.Chat.Tools) > 0 {
				b, _ := json.Marshal(r.Chat)
				sentRaw = string(b)
			}
			return scriptedResult(r), nil
		}
		run2, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "继续"})
		if err != nil {
			t.Fatal(err)
		}
		if err := f.work(f.alice, run2.ID); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(sentRaw, reasoningCanary) {
			t.Fatalf("reasoning-only canary leaked after library closed:\n%s", sentRaw)
		}
	})
}

// P0-3: >8 KiB read_history page carrying character card excerpt spills to a
// context item with contains_library=true; after closing library search,
// read_run_result is refused (and legacy unmarked read_history items also fail
// closed), and subsequent model requests redact both the read_history pointer
// preview and prior read_run_result messages.
func TestP03ReadHistoryAndReadRunResultLibraryProvenance(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	c := f.conversation(f.alice, f.canvasID)
	f.agree(f.alice, true)

	const cardCanary = "CANARY-HIST-SPILL-P03-3399"
	img := f.unlistedImage()
	createArgs := fmt.Sprintf(`{"name":%q,"appearance":"长发","views":[{"content_revision_id":%q,"view":"front"}]}`, cardCanary, img)
	turn := 0
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
		if len(r.Chat.Tools) == 0 {
			return scriptedResult(r), nil
		}
		turn++
		if turn == 1 {
			return scriptedResult(r, call("cc1", 0, createCharacterTool, createArgs)), nil
		}
		return scriptedResult(r), nil
	}
	run1, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "建卡"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run1.ID); err != nil {
		t.Fatal(err)
	}
	// Seed 12 bulky user turns (>8 KiB total in read_history page alongside the character card message).
	for i := 0; i < 12; i++ {
		if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			_, err := f.service.appendMessageInTx(ctx, tx, c.ID, newMessage{
				Role:   "user",
				Status: "complete",
				Body:   Body{Blocks: []Block{{Type: "text", Text: fmt.Sprintf("填充历史第%d条：%s", i, strings.Repeat("甲乙丙丁", 220))}}},
			})
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}

	// Start run2 with library ON: call read_history -> spills >8 KiB -> call read_run_result once while open.
	run2, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "查历史"})
	if err != nil {
		t.Fatal(err)
	}
	held2, err := f.service.claimRun(ctx, f.alice, run2.ID)
	if err != nil {
		t.Fatal(err)
	}
	exec2, err := f.service.newRunExecution(ctx, f.alice, held2)
	if err != nil {
		t.Fatal(err)
	}
	h := exec2.runtime
	histStep := "ccst_" + uuid.NewString()
	insertToolStep(t, f, run2.ID, histStep, readHistoryTool, 1, `{"before_ordinal":0,"limit":20}`)
	histRaw, err := h.readHistory(ctx, `{"before_ordinal":0,"limit":20}`)
	if err != nil {
		t.Fatalf("readHistory: %v", err)
	}
	if len(histRaw) <= inlineResultBytes || !strings.Contains(histRaw, cardCanary) || !strings.Contains(histRaw, `"contains_library":true`) {
		t.Fatalf("precondition: expected >8 KiB library-bearing read_history, len=%d containsCanary=%v", len(histRaw), strings.Contains(histRaw, cardCanary))
	}
	var pointerJSON string
	if err := f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		pointerJSON, err = h.publishResultInTx(ctx, tx, publishedCall{
			StepID: histStep, CallID: histStep + "_0", Name: readHistoryTool, Args: `{"before_ordinal":0,"limit":20}`, Result: histRaw,
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var ptr struct {
		ItemID          string `json:"item_id"`
		ContainsLibrary bool   `json:"contains_library"`
	}
	if err := json.Unmarshal([]byte(pointerJSON), &ptr); err != nil || ptr.ItemID == "" || !ptr.ContainsLibrary {
		t.Fatalf("spill pointer missing item_id or contains_library=true: %s", pointerJSON)
	}

	// Read first chunk while library is OPEN -> succeeds with contains_library=true.
	openChunk, err := h.readRunResult(ctx, fmt.Sprintf(`{"item_id":%q,"offset":0,"limit":4096}`, ptr.ItemID))
	if err != nil || !strings.Contains(openChunk, `"contains_library":true`) {
		t.Fatalf("open read_run_result failed: %s (%v)", openChunk, err)
	}

	// Binding read_history pointer + read_run_result while open sets carriesLibrary -> closing before Admit fails!
	srcOpen := []*schema.Message{
		{Role: schema.Assistant, ToolCalls: []schema.ToolCall{
			{ID: "h1", Function: schema.FunctionCall{Name: readHistoryTool, Arguments: `{"before_ordinal":0,"limit":20}`}},
			{ID: "r1", Function: schema.FunctionCall{Name: readResultTool, Arguments: fmt.Sprintf(`{"item_id":%q,"offset":0,"limit":4096}`, ptr.ItemID)}},
		}},
		schema.ToolMessage(pointerJSON, "h1"),
		schema.ToolMessage(openChunk, "r1"),
	}
	gwOpen := make([]llmgateway.Message, len(srcOpen))
	for i, m := range srcOpen {
		gwOpen[i] = llmgateway.Message{Role: llmgateway.Role(m.Role), Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: m.Content}}, ToolCallID: m.ToolCallID}
	}
	if _, err := h.bindMessages(ctx, srcOpen, gwOpen); err != nil {
		t.Fatal(err)
	}
	if !h.carriesLibrary() {
		t.Fatal("binding library-bearing read_history/read_run_result did not set carriesLibrary")
	}

	// Now close library search!
	f.agree(f.alice, false)

	// 1. Production Admit blocks the already-bound request.
	err = f.alice.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		return exec2.admitDispatchInTx(ctx, tx)
	})
	if !errors.Is(err, ErrLibraryClosed) {
		t.Fatalf("production Admit did not block library-bearing read_history/read_run_result: %v", err)
	}

	// 2. Subsequent read_run_result on the spilled item is refused!
	_, err = h.readRunResult(ctx, fmt.Sprintf(`{"item_id":%q,"offset":0,"limit":4096}`, ptr.ItemID))
	var pub creativeops.Public
	if !errors.As(err, &pub) || !strings.Contains(pub.PublicMessage(), "素材库检索已关闭") {
		t.Fatalf("closed library read_run_result should refuse with libraryWithheld, got %v", err)
	}

	// 3. Legacy context item missing contains_library in source_manifest also fails closed!
	if _, err := f.db.Exec(`UPDATE creative_agent_context_items SET source_manifest = source_manifest - 'contains_library' WHERE id=$1`, ptr.ItemID); err != nil {
		t.Fatal(err)
	}
	_, err = h.readRunResult(ctx, fmt.Sprintf(`{"item_id":%q,"offset":0,"limit":4096}`, ptr.ItemID))
	if !errors.As(err, &pub) || !strings.Contains(pub.PublicMessage(), "素材库检索已关闭") {
		t.Fatalf("legacy unmarked read_history context item did not fail closed: %v", err)
	}

	// 4. Subsequent bindMessages redacts BOTH the read_history pointer (incl. preview) and prior read_run_result!
	srcClosed := []*schema.Message{
		{Role: schema.Assistant, ToolCalls: []schema.ToolCall{
			{ID: "h1", Function: schema.FunctionCall{Name: readHistoryTool, Arguments: `{"before_ordinal":0,"limit":20}`}},
			{ID: "r1", Function: schema.FunctionCall{Name: readResultTool, Arguments: fmt.Sprintf(`{"item_id":%q,"offset":0,"limit":4096}`, ptr.ItemID)}},
		}},
		schema.ToolMessage(pointerJSON, "h1"),
		schema.ToolMessage(openChunk, "r1"),
	}
	gwClosed := make([]llmgateway.Message, len(srcClosed))
	for i, m := range srcClosed {
		gwClosed[i] = llmgateway.Message{Role: llmgateway.Role(m.Role), Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: m.Content}}, ToolCallID: m.ToolCallID}
	}
	boundClosed, err := h.bindMessages(ctx, srcClosed, gwClosed)
	if err != nil {
		t.Fatal(err)
	}
	rawClosed, _ := json.Marshal(boundClosed)
	if strings.Contains(string(rawClosed), cardCanary) || strings.Contains(string(rawClosed), ptr.ItemID) {
		t.Fatalf("closed library bindMessages leaked read_history pointer or read_run_result:\n%s", rawClosed)
	}
	if boundClosed[1].Blocks[0].Text != libraryWithheld || boundClosed[2].Blocks[0].Text != libraryWithheld {
		t.Fatalf("expected libraryWithheld on both tool outputs: %+v %+v", boundClosed[1].Blocks, boundClosed[2].Blocks)
	}
}

// P1-1: Turning library access OFF after discovering character tools in
// the SAME run must remove create_character, revise_character, and other
// library-only tools from the next outbound Tools declaration.
func TestP11MidRunLibraryToggleRemovesCharacterToolsOnNextTurn(t *testing.T) {
	f := setup(t)
	f.queue()
	ctx := t.Context()
	c := f.conversation(f.alice, f.canvasID)
	f.agree(f.alice, true)

	var beforeClose, afterClose []string
	turn := 0
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
		if len(r.Chat.Tools) == 0 {
			return scriptedResult(r), nil
		}
		names := make([]string, len(r.Chat.Tools))
		for i, tool := range r.Chat.Tools {
			names[i] = tool.Name
		}
		// Bring the character tools into view before closing the library.
		if turn == 0 {
			turn++
			return scriptedResult(r, call("find", 0, searchToolsTool, `{"names":["create_character","revise_character"]}`)), nil
		}
		turn++
		if turn == 2 {
			beforeClose = names
			// Close the library before preparing the next request.
			f.agree(f.alice, false)
			return scriptedResult(r, call("rc1", 0, readCanvasTool, `{"offset":0,"limit":10}`)), nil
		}
		afterClose = names
		return scriptedResult(r), nil
	}
	run, err := f.startRun(f.alice, c.ID, "", InstructionSegment{Type: "text", Text: "先看看画布再决定"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := f.service.ReadRun(ctx, f.alice, run.ID); err != nil || got.State != RunSucceeded {
		t.Fatalf("run=%+v err=%v", got, err)
	}
	if !slices.Contains(beforeClose, createCharacterTool) || !slices.Contains(beforeClose, reviseCharacterTool) {
		t.Fatalf("discovery should expose character write tools: %v", beforeClose)
	}
	for _, forbidden := range []string{createCharacterTool, reviseCharacterTool, readLibraryTool, organizeAssetsTool, saveLibraryTool} {
		if slices.Contains(afterClose, forbidden) {
			t.Fatalf("still declared %s after mid-run library close: %v", forbidden, afterClose)
		}
	}
}
