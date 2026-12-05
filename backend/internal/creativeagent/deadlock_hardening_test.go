package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
)

func (f *fixture) dbDeadlocks() int64 {
	f.t.Helper()
	var n int64
	if err := f.db.QueryRow(`SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()`).Scan(&n); err != nil {
		f.t.Fatal(err)
	}
	return n
}

// F-01: finishToolTask must take bare L1 before L3 (creative_projects), so
// concurrent L1 -> L3 project work (such as CreateRun / ArchiveProject) on the
// same account and project cannot deadlock, while disabled accounts can still
// settle already-running tasks. Uses pg_locks WaitForAdvisoryWaiter to prove
// finishToolTask genuinely blocks on L1 before txA acquires L3.
func TestFinishToolTaskAndConcurrentProjectWorkDoNotDeadlock(t *testing.T) {
	f := setup(t)
	run := parkOnClient(t, f)
	var stepID string
	if err := f.db.QueryRow(`SELECT id FROM creative_agent_steps WHERE run_id=$1 AND kind='tool'`, run.ID).Scan(&stepID); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{
		`DELETE FROM creative_agent_context_items WHERE source_step_id_snapshot=$1`,
		`DELETE FROM creative_agent_messages WHERE source_step_id=$1`,
	} {
		if _, err := f.db.Exec(q, stepID); err != nil {
			t.Fatal(err)
		}
	}

	source := &fakeToolSource{outcome: doneWith(`{"ok":true}`)}
	f.service.toolSources = map[string]toolTaskSource{"render_view": source, "generate_node": source}
	taskID := f.insertToolTask("render_view", modeForeground, run.ID, stepID, true)
	deadlocksBefore := f.dbDeadlocks()

	l1Held := make(chan struct{})
	releaseL1 := make(chan struct{})
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(releaseL1) }) }
	defer release()
	txADone := make(chan error, 1)
	go func() {
		txADone <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(l1Held)
			<-releaseL1
			return creativecanvas.LockProjectForWorkInTx(t.Context(), tx, f.canvasID)
		})
	}()

	<-l1Held
	txBDone := make(chan error, 1)
	go func() {
		_, err := f.service.FinishDueToolTasks(t.Context(), f.st, 10)
		txBDone <- err
	}()

	storetest.WaitForAdvisoryWaiter(t, f.db)
	release()

	if err := <-txADone; err != nil {
		t.Fatalf("L1->L3 project transaction failed: %v", err)
	}
	if err := <-txBDone; err != nil {
		t.Fatalf("FinishDueToolTasks failed: %v", err)
	}
	if got := f.taskRow(taskID); got.State != taskSucceeded || source.calls.Load() != 1 {
		t.Fatalf("task=%+v settle_calls=%d, want succeeded once", got, source.calls.Load())
	}
	if dl := f.dbDeadlocks() - deadlocksBefore; dl != 0 {
		t.Fatalf("deadlocks incremented by %d", dl)
	}

	// Bare L1 must allow an inactive account to still settle an in-flight background task.
	bgID := f.insertToolTask("generate_node", modeBackground, run.ID, "ccst_"+uuid.NewString(), true)
	if _, err := f.db.Exec(`UPDATE accounts SET status='pending_verification' WHERE id='agent-a'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.FinishDueToolTasks(t.Context(), f.st, 10); err != nil {
		t.Fatalf("disabled-account task settlement failed: %v", err)
	}
	if got := f.taskRow(bgID); got.State != taskSucceeded {
		t.Fatalf("disabled-account task=%+v, want succeeded", got)
	}
}

// F-02: wakeToolTask must take bare L1 before L3/L4 so openWakeRunInTx (inside
// savepoint) cannot invert L1 -> L3/L4 against concurrent L1 -> L3 work, while
// disabled accounts still record skipUnavailable cleanly instead of failing.
func TestWakeToolTaskAndConcurrentProjectWorkDoNotDeadlock(t *testing.T) {
	f := setup(t)
	run, handle := finishedInBackground(t, f)
	f.dueNow(handle)
	deadlocksBefore := f.dbDeadlocks()

	l1Held := make(chan struct{})
	releaseL1 := make(chan struct{})
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(releaseL1) }) }
	defer release()
	txADone := make(chan error, 1)
	go func() {
		txADone <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(l1Held)
			<-releaseL1
			return creativecanvas.LockProjectForWorkInTx(t.Context(), tx, f.canvasID)
		})
	}()

	<-l1Held
	txBDone := make(chan error, 1)
	go func() {
		_, err := f.service.WakeDueToolTasks(t.Context(), f.st, 10)
		txBDone <- err
	}()

	storetest.WaitForAdvisoryWaiter(t, f.db)
	release()

	if err := <-txADone; err != nil {
		t.Fatalf("L1->L3 project transaction failed: %v", err)
	}
	if err := <-txBDone; err != nil {
		t.Fatalf("WakeDueToolTasks failed: %v", err)
	}
	woken := f.newestRun(run.ConversationID)
	if woken.ID == run.ID {
		t.Fatal("expected wakeToolTask to open a new automatic run")
	}
	if dl := f.dbDeadlocks() - deadlocksBefore; dl != 0 {
		t.Fatalf("deadlocks incremented by %d", dl)
	}

	// Disabled account must record skipUnavailable instead of returning a recurring error.
	f2 := setup(t)
	_, disabledHandle := finishedInBackground(t, f2)
	f2.dueNow(disabledHandle)
	if _, err := f2.db.Exec(`UPDATE accounts SET status='pending_verification' WHERE id='agent-a'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f2.service.WakeDueToolTasks(t.Context(), f2.st, 10); err != nil {
		t.Fatalf("disabled-account wake returned error instead of skipUnavailable: %v", err)
	}
	if got := f2.skipReason(disabledHandle); got != skipUnavailable {
		t.Fatalf("skipReason=%q, want %q", got, skipUnavailable)
	}
}

// F-05: runCheckpoint.Set must retry a confirmed PostgreSQL 40P01 / 40001
// rollback, increment revision exactly once, and never call the model twice.
func TestCheckpointSetRetriesConfirmedDeadlockOnce(t *testing.T) {
	for _, code := range []string{"40P01", "40001"} {
		t.Run("sqlstate-"+code, func(t *testing.T) {
			f := setup(t)
			if _, err := f.db.Exec(`
				CREATE SEQUENCE test_ckpt_attempt;
				CREATE FUNCTION test_ckpt_fail_once() RETURNS trigger LANGUAGE plpgsql AS $$
				BEGIN
					IF nextval('test_ckpt_attempt') = 1 THEN
						RAISE EXCEPTION 'simulated rollback' USING ERRCODE = '` + code + `';
					END IF;
					RETURN NEW;
				END $$;
				CREATE TRIGGER test_ckpt_fail_once BEFORE INSERT ON creative_agent_checkpoints
				FOR EACH ROW EXECUTE FUNCTION test_ckpt_fail_once();`); err != nil {
				t.Fatal(err)
			}

			run, _, exec := pauseCheckpointRun(t, f, false)
			var attempts int
			if err := f.db.QueryRow(`SELECT last_value FROM test_ckpt_attempt`).Scan(&attempts); err != nil || attempts != 2 {
				t.Fatalf("checkpoint attempts=%d err=%v, want 2", attempts, err)
			}
			var rev int64
			if err := f.db.QueryRow(`SELECT revision FROM creative_agent_checkpoints WHERE run_id=$1`, run.ID).Scan(&rev); err != nil || rev != 1 {
				t.Fatalf("checkpoint revision=%d err=%v, want 1", rev, err)
			}
			if exec.checkpoint.revision != 1 {
				t.Fatalf("in-memory checkpoint revision=%d, want 1", exec.checkpoint.revision)
			}
			if f.vendor.calls() != 1 {
				t.Fatalf("vendor calls=%d, want 1", f.vendor.calls())
			}
		})
	}
}

// P1-1 & P3-1: When runCheckpoint.Set actually commits on PostgreSQL but its
// COMMIT acknowledgement is lost on the wire (ErrCommitOutcomeUnknown), read-back
// verification confirms the persisted revision/digest and updates in-memory
// revision instead of failing the run. Genuine Set errors carry stagedError so
// failureStage classifies checkpoint_save without string-matching upstream prose.
func TestCheckpointSetRecoversAfterLostCommitAckAndTagsStage(t *testing.T) {
	f := setup(t)
	run, _, exec := pauseCheckpointRun(t, f, false)

	proxyURL, arm, dropped := storetest.NewCommitDropProxy(t, f.url)
	proxyDB, err := store.Open(t.Context(), proxyURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(proxyDB.Close)
	exec.runtime.scope = proxyDB.ScopeFor(auth.AccountContext{AccountID: "agent-a"})

	payload := []byte(`{"state":"lost-commit-ack-recovered"}`)
	arm()
	if err := exec.checkpoint.Set(t.Context(), run.ID, payload); err != nil {
		t.Fatalf("checkpoint Set failed after committed lost ack: %v", err)
	}
	if !dropped.Load() {
		t.Fatal("proxy did not drop checkpoint COMMIT acknowledgement")
	}
	if exec.checkpoint.revision != 2 {
		t.Fatalf("in-memory checkpoint revision=%d, want 2", exec.checkpoint.revision)
	}
	var rev int64
	var digest string
	if err := f.db.QueryRow(`SELECT revision, payload_digest FROM creative_agent_checkpoints WHERE run_id=$1`, run.ID).Scan(&rev, &digest); err != nil {
		t.Fatal(err)
	}
	if rev != 2 || digest != digestBytes(payload) {
		t.Fatalf("DB checkpoint rev=%d digest=%q, want 2 / %q", rev, digest, digestBytes(payload))
	}

	// Typed stagedError classification without relying on Eino English wording.
	err = exec.checkpoint.Set(t.Context(), run.ID, nil)
	if !errors.Is(err, ErrLimit) {
		t.Fatalf("empty checkpoint err=%v, want ErrLimit", err)
	}
	if got := failureStage(err); got != "checkpoint_save" {
		t.Fatalf("failureStage(staged)=%q, want checkpoint_save", got)
	}
}

// F-04: verify closeRunInTx runs AbandonCallerGroupResultsInTx before the
// guarded UPDATE creative_agent_runs, rolls back consumer abandonment via
// savepoint when the guarded UPDATE matches 0 rows (stale epoch while slot is
// still owned by the live run), and abandons pending consumers once the valid
// guard succeeds.
func TestCloseRunInTxAbandonsConsumersBeforeRunUpdateAndRollsBackOnGuardMiss(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := f.consent(f.alice, c.ID)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "检查关闭顺序"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}

	// Produce a real succeeded llm_request with a pending llm_result_consumer
	// belonging to this run's caller group (creative_agent / run.ID).
	session := llmgateway.CallSession{
		Scope:         f.alice,
		Limits:        func(tx store.TxAccountScope) llmgateway.LimitView { return tx.LLMLimitView() },
		CallerService: "creative_agent",
		CallerGroupID: run.ID,
		GroupDeadline: held.Deadline,
		ModelKey:      held.Model.ModelKey,
		OutputLimit:   128,
		Deadline:      held.Deadline,
		Prelock:       func(ctx context.Context, tx store.TxAccountScope) error { return tx.LockCreativeWrite(ctx) },
	}
	keepPending := errors.New("keep pending consumer for closeRunInTx test")
	out, err := f.service.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: run.ID + ":close-probe",
		Chat: llmgateway.ChatRequest{
			ContractVersion: llmgateway.ContractVersion,
			ModelKey:        held.Model.ModelKey,
			Messages:        []llmgateway.Message{{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "probe"}}}},
			OutputLimit:     128,
		},
		Consume: func(store.TxAccountScope, llmgateway.Result) error { return keepPending },
	})
	if !errors.Is(err, keepPending) {
		t.Fatalf("expected keepPending error, got %v", err)
	}
	if n := f.count("llm_result_consumers", "request_id=$1 AND state='pending'", out.RequestID); n != 1 {
		t.Fatalf("expected 1 pending consumer before closeRunInTx, got %d", n)
	}

	// 1) Guard miss with stale Epoch while run is STILL RunRunning (slot held!):
	// closeRunInTx runs AbandonCallerGroupResultsInTx inside its savepoint, hits
	// 0 affected rows on the guarded UPDATE, and MUST roll back consumer abandonment.
	var closed bool
	err = f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		now, err := tx.CreativeNow(t.Context())
		if err != nil {
			return err
		}
		var closeErr error
		closed, closeErr = f.service.closeRunInTx(t.Context(), tx, runCloseGuard{
			RunID: held.RunID, Token: held.Token, Epoch: held.Epoch + 99, State: RunRunning,
		}, RunFailed, "creative_run_failed", "not_started", now)
		return closeErr
	})
	if err != nil || closed {
		t.Fatalf("stale-epoch closeRunInTx closed=%v err=%v, want false, nil", closed, err)
	}
	if n := f.count("llm_result_consumers", "request_id=$1 AND state='pending'", out.RequestID); n != 1 {
		t.Fatalf("guard miss leaked consumer abandonment: pending=%d, want 1", n)
	}

	// 2) Valid guard closes the run AND abandons the pending consumer atomically.
	err = f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		now, err := tx.CreativeNow(t.Context())
		if err != nil {
			return err
		}
		var closeErr error
		closed, closeErr = f.service.closeRunInTx(t.Context(), tx, runCloseGuard{
			RunID: held.RunID, Token: held.Token, Epoch: held.Epoch, State: RunRunning,
		}, RunFailed, "creative_run_failed", "not_started", now)
		return closeErr
	})
	if err != nil || !closed {
		t.Fatalf("valid closeRunInTx closed=%v err=%v", closed, err)
	}
	after, err := f.service.ReadRun(t.Context(), f.alice, run.ID)
	if err != nil || after.State != RunFailed {
		t.Fatalf("after=%+v err=%v", after, err)
	}
	if n := f.count("llm_result_consumers", "request_id=$1 AND state='abandoned'", out.RequestID); n != 1 {
		t.Fatalf("expected 1 abandoned consumer after valid close, got %d", n)
	}
}

// F-05: prepareModelStep must keep stepID local inside the transaction closure
// so a confirmed 40001 rollback does not pollute the next attempt into taking
// the replay branch, and must not swallow DB errors into errCheckpointJournal.
func TestPrepareModelStepRetriesRollbackWithoutStepIDPollution(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := f.consent(f.alice, c.ID)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "重试步骤准备"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`
		CREATE SEQUENCE test_step_prepare_attempt;
		CREATE FUNCTION test_step_prepare_fail_once() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.kind = 'model' AND nextval('test_step_prepare_attempt') = 1 THEN
				RAISE EXCEPTION 'simulated step insert rollback' USING ERRCODE = '40001';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_step_prepare_fail_once BEFORE INSERT ON creative_agent_steps
		FOR EACH ROW EXECUTE FUNCTION test_step_prepare_fail_once();`); err != nil {
		t.Fatal(err)
	}

	chat := llmgateway.ChatRequest{
		ContractVersion: llmgateway.ContractVersion,
		ModelKey:        held.Model.ModelKey,
		Messages:        []llmgateway.Message{{Role: llmgateway.RoleUser, Blocks: []llmgateway.Block{{Kind: llmgateway.BlockText, Text: "重试步骤准备"}}}},
		OutputLimit:     100,
	}
	stepID, bindingKey, err := f.service.prepareModelStep(t.Context(), f.alice, held, "", chat, contextComposition{Bytes: map[string]int{}}, nil)
	if err != nil || stepID == "" || bindingKey == "" {
		t.Fatalf("prepareModelStep after 40001: stepID=%q binding=%q err=%v", stepID, bindingKey, err)
	}
	var attempts int
	if err := f.db.QueryRow(`SELECT last_value FROM test_step_prepare_attempt`).Scan(&attempts); err != nil || attempts != 2 {
		t.Fatalf("prepare attempts=%d err=%v, want 2", attempts, err)
	}
	if n := f.count("creative_agent_steps", "id=$1 AND run_id=$2", stepID, run.ID); n != 1 {
		t.Fatalf("expected persisted step %s, count=%d", stepID, n)
	}
}

// F-11: abandonTitleInTx must lock caller_group before budget/request rows,
// matching redispatch's group -> budget -> request order without deadlocking.
// Uses pg_locks WaitForLockWaiter(transactionid) to prove abandonTitleInTx
// actually blocks on llm_call_groups before txA locks llm_budgets.
func TestAbandonTitleInTxFollowsGroupBeforeBudgetOrder(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := f.consent(f.alice, c.ID)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "标题放弃锁序测试"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(time.Minute)
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, err := f.service.gateway.ReserveInTx(t.Context(), tx, llmgateway.ReserveInput{
			CallerService:        titleCallerService,
			CallerOperationID:    uuid.NewString(),
			CallerGroupID:        run.ID,
			GroupDeadline:        deadline,
			ModelKey:             run.ModelKey,
			InputTokenUpperBound: 64,
			OutputLimit:          32,
			ExpiresAt:            deadline,
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}
	var budgetCurrency string
	if err := f.db.QueryRow(`SELECT currency FROM llm_usage_reservations WHERE caller_service=$1 AND caller_group_id=$2 LIMIT 1`, titleCallerService, run.ID).Scan(&budgetCurrency); err != nil {
		t.Fatal(err)
	}
	deadlocksBefore := f.dbDeadlocks()

	groupHeld := make(chan struct{})
	releaseGroup := make(chan struct{})
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(releaseGroup) }) }
	defer release()
	txADone := make(chan error, 1)
	go func() {
		txADone <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			var id string
			if err := tx.QueryRowForUpdate(t.Context(), "llm_call_groups", "caller_group_id",
				"caller_service=$2 AND caller_group_id=$3", titleCallerService, run.ID).Scan(&id); err != nil {
				return err
			}
			close(groupHeld)
			<-releaseGroup
			var currency string
			return tx.QueryRowForUpdate(t.Context(), "llm_budgets", "currency", "currency=$2", budgetCurrency).Scan(&currency)
		})
	}()

	<-groupHeld
	txBDone := make(chan error, 1)
	go func() {
		txBDone <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			return f.service.abandonTitleInTx(t.Context(), tx, run.ID)
		})
	}()

	storetest.WaitForLockWaiter(t, f.db, "transactionid", "")
	release()

	if err := <-txADone; err != nil {
		t.Fatalf("group->budget transaction failed: %v", err)
	}
	if err := <-txBDone; err != nil {
		t.Fatalf("abandonTitleInTx failed: %v", err)
	}
	if dl := f.dbDeadlocks() - deadlocksBefore; dl != 0 {
		t.Fatalf("deadlocks incremented by %d", dl)
	}
}

// P2-3: When title naming fails and in-place cleanup exhausts retries, workTitle
// must persist a durable AbandonOnly cleanup job rather than swallowing the leak,
// and retrying that job releases the gateway group WITHOUT re-calling the LLM.
func TestTitleCleanupFailurePersistsAbandonOnlyJobWithoutResendingLLM(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := f.consent(f.alice, c.ID)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "标题清理持久化测试"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	task := f.titleTask()

	// Make title naming fail after reaching the gateway (so a group/consumer exists)
	// and block abandonment with 40P01 on llm_result_consumers so all 3 in-place
	// retries fail.
	f.vendor.fail = &llmgateway.ProviderError{Outcome: llmgateway.OutcomeRejected, Class: "invalid_request", StatusCode: 400}
	if _, err := f.db.Exec(`
		CREATE FUNCTION test_title_abandon_fail() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.caller_service = 'creative_agent_title' AND NEW.state = 'abandoned' THEN
				RAISE EXCEPTION 'simulated title abandon deadlock' USING ERRCODE = '40P01';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_title_abandon_fail BEFORE UPDATE ON llm_result_consumers
		FOR EACH ROW EXECUTE FUNCTION test_title_abandon_fail();`); err != nil {
		t.Fatal(err)
	}
	callsBefore := f.vendor.calls()
	if err := f.service.workTitle(t.Context(), f.alice, f.titleRequest(task)); err != nil {
		t.Fatalf("expected workTitle to hand off to durable AbandonOnly job, got %v", err)
	}
	callsAfterNaming := f.vendor.calls()
	if callsAfterNaming != callsBefore+1 {
		t.Fatalf("expected 1 naming call, got %d -> %d", callsBefore, callsAfterNaming)
	}

	// Verify durable AbandonOnly follow-up job was persisted in River.
	var raw []byte
	if err := f.db.QueryRow(`
		SELECT args->'request'->'payload'
		FROM creative_jobs.river_job
		WHERE args->'request'->>'kind'=$1
		  AND (args->'request'->'payload'->>'abandon_only')::boolean = true`, jobTitleKind).Scan(&raw); err != nil {
		t.Fatalf("expected persisted AbandonOnly title job: %v", err)
	}
	var abandonTask titleTask
	if err := json.Unmarshal(raw, &abandonTask); err != nil || !abandonTask.AbandonOnly || abandonTask.RunID != task.RunID {
		t.Fatalf("invalid abandon task: %+v err=%v", abandonTask, err)
	}

	// While trigger is still active, AbandonOnly returns an error (not nil) so River keeps retrying.
	if err := f.service.workTitle(t.Context(), f.alice, f.titleRequest(abandonTask)); err == nil {
		t.Fatal("AbandonOnly must return error when cleanup still fails")
	}
	if f.vendor.calls() != callsAfterNaming {
		t.Fatalf("AbandonOnly re-called LLM: %d -> %d", callsAfterNaming, f.vendor.calls())
	}

	// Drop trigger and deliver AbandonOnly: cleanup succeeds without calling LLM again.
	if _, err := f.db.Exec(`DROP TRIGGER test_title_abandon_fail ON llm_result_consumers`); err != nil {
		t.Fatal(err)
	}
	if err := f.service.workTitle(t.Context(), f.alice, f.titleRequest(abandonTask)); err != nil {
		t.Fatalf("AbandonOnly retry failed after trigger removed: %v", err)
	}
	if f.vendor.calls() != callsAfterNaming {
		t.Fatalf("AbandonOnly called LLM: %d -> %d", callsAfterNaming, f.vendor.calls())
	}
	f.titleReleased()
}

// P1-6: A full page of overdue non-terminal scene jobs must have next_check_at
// clamped into the future instead of spinning the finisher loop and starving
// healthy accounts behind them. Concurrent already-handled tasks report 0 progress.
func TestFinishDueToolTasksClampsOverdueSceneDeadlinesAndNeverStarvesLaterAccounts(t *testing.T) {
	f := setup(t)
	runA := parkOnClient(t, f)
	// Create a real scene document for alice so overdue non-terminal scene jobs exist.
	typ, ok := creativedocument.Lookup(creativescene.TypeKey)
	if !ok {
		t.Fatal("scene type not registered")
	}
	var docID string
	if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		doc, err := creativedocument.CreateInTx(t.Context(), tx, typ, "场景", nil, creativedocument.Photographer)
		if err != nil {
			return err
		}
		docID = doc.ID
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	const pageSize = 5
	overdueTasks := make([]string, 0, pageSize)
	for i := range pageSize {
		var jobID string
		if err := f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			job, err := creativescene.CreateJob(t.Context(), tx, creativescene.NewJob{
				DocumentID: docID, Kind: creativescene.KindBakeModel,
				RunID: runA.ID, ToolCallID: fmt.Sprintf("overdue-%d", i),
				Request: map[string]any{"preset": "overview"},
			})
			if err != nil {
				return err
			}
			jobID = job.ID
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		// Force the queued scene job's deadline into the past while still non-terminal.
		if _, err := f.db.Exec(`UPDATE creative_scene_jobs SET deadline = now() - interval '2 minutes' WHERE id=$1`, jobID); err != nil {
			t.Fatal(err)
		}
		tid := "cctask_" + uuid.NewString()
		if _, err := f.db.Exec(`
			INSERT INTO creative_agent_tool_tasks
				(id,account_id,canvas_id,conversation_id,source_run_id,tool_step_id,tool_key,mode,source_id,model_key,state,next_check_at,created_at,updated_at)
			VALUES ($1,'agent-a',$2,$3,$4,$5,'write_model','background',$6,$7,'running',now()-interval '1 minute',now(),now())`,
			tid, f.canvasID, runA.ConversationID, runA.ID, "ccst_"+uuid.NewString(), jobID, runA.ModelKey); err != nil {
			t.Fatal(err)
		}
		overdueTasks = append(overdueTasks, tid)
	}

	// Add a 6th healthy task on a second account (agent-b) with slightly later
	// next_check_at so it sits behind the full page of overdue alice tasks.
	cB := f.conversation(f.bob, "cccv_b")
	consentB := f.consent(f.bob, cB.ID)
	runB, err := f.startRun(f.bob, cB.ID, consentB.ID, InstructionSegment{Type: "text", Text: "健康账号任务"})
	if err != nil {
		t.Fatal(err)
	}
	healthySource := &fakeToolSource{outcome: doneWith(`{"ok":true}`)}
	f.service.toolSources["generate_node"] = healthySource
	healthyID := "cctask_" + uuid.NewString()
	if _, err := f.db.Exec(`
		INSERT INTO creative_agent_tool_tasks
			(id,account_id,canvas_id,conversation_id,source_run_id,tool_step_id,tool_key,mode,source_id,model_key,state,next_check_at,created_at,updated_at)
		VALUES ($1,'agent-b','cccv_b',$2,$3,$4,'generate_node','background',$5,$6,'running',now()-interval '10 seconds',now(),now())`,
		healthyID, cB.ID, runB.ID, "ccst_"+uuid.NewString(), "src_"+uuid.NewString(), runB.ModelKey); err != nil {
		t.Fatal(err)
	}

	// Pass 1 processes the 5 overdue tasks and MUST clamp their next_check_at strictly into the future.
	nowBefore := time.Now()
	n1, err := f.service.FinishDueToolTasks(t.Context(), f.st, pageSize)
	if err != nil || n1 != pageSize {
		t.Fatalf("pass 1: advanced=%d err=%v, want %d, nil", n1, err, pageSize)
	}
	for _, tid := range overdueTasks {
		var nextCheck time.Time
		if err := f.db.QueryRow(`SELECT next_check_at FROM creative_agent_tool_tasks WHERE id=$1`, tid).Scan(&nextCheck); err != nil {
			t.Fatal(err)
		}
		if !nextCheck.After(nowBefore.Add(5 * time.Second)) {
			t.Fatalf("overdue task %s was not clamped into the future: next_check_at=%v", tid, nextCheck)
		}
	}

	// Pass 2 immediately advances past the deferred overdue page and settles bob's healthy task!
	n2, err := f.service.FinishDueToolTasks(t.Context(), f.st, pageSize)
	if err != nil || n2 != 1 {
		t.Fatalf("pass 2: advanced=%d err=%v, want 1, nil", n2, err)
	}
	var healthyState string
	if err := f.db.QueryRow(`SELECT state FROM creative_agent_tool_tasks WHERE id=$1`, healthyID).Scan(&healthyState); err != nil || healthyState != taskSucceeded {
		t.Fatalf("healthy account task state=%q err=%v, want succeeded", healthyState, err)
	}

	// Calling finishToolTask on an already-settled task reports advanced=false (not a false increment).
	didAdvance, err := f.service.finishToolTask(t.Context(), f.bob, healthyID, nil)
	if err != nil || didAdvance {
		t.Fatalf("re-finishing settled task: advanced=%v err=%v, want false, nil", didAdvance, err)
	}
}

// F-13: A failing wake task must be backed off (wake_after pushed forward) and
// counted as 0 progress so the outer batch loop does not spin or starve later accounts.
func TestWakeDueToolTasksDefersFailingTaskAndReportsProgress(t *testing.T) {
	f := setup(t)
	_, handle := finishedInBackground(t, f)
	f.dueNow(handle)

	if _, err := f.db.Exec(`
		CREATE FUNCTION test_wake_fail() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.trigger_kind = 'background_tool' THEN
				RAISE EXCEPTION 'simulated transient wake failure';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_wake_fail BEFORE INSERT ON creative_agent_runs
		FOR EACH ROW EXECUTE FUNCTION test_wake_fail();`); err != nil {
		t.Fatal(err)
	}

	before := time.Now()
	advanced, err := f.service.WakeDueToolTasks(t.Context(), f.st, 10)
	if err == nil || advanced != 0 {
		t.Fatalf("expected error with 0 progress, got advanced=%d err=%v", advanced, err)
	}
	if next := f.wakeAt(handle); !next.After(before.Add(5 * time.Second)) {
		t.Fatalf("failing wake task was not deferred: wake_after=%v (before=%v)", next, before)
	}
	// Immediate second pass must find 0 due tasks instead of tight-spinning.
	if n, err := f.service.WakeDueToolTasks(t.Context(), f.st, 10); err != nil || n != 0 {
		t.Fatalf("second pass after defer: n=%d err=%v, want 0, nil", n, err)
	}
}

// F-07 & P2-1: Display read queries and Skill Catalog/ListSkills/SkillVersion
// run on single REPEATABLE READ snapshots without blocking on L1, see consistent
// pre-commit snapshots even while an uncommitted concurrent write is active
// under held L1, and enforce cross-account isolation and inactive-account refusal.
func TestReadSnapshotsUnblockedByWriteBarrierAndEnforceSemantics(t *testing.T) {
	f := setup(t)
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := f.consent(f.alice, c.ID)
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "只读快照校验"})
	if err != nil {
		t.Fatal(err)
	}
	if err := f.work(f.alice, run.ID); err != nil {
		t.Fatal(err)
	}
	published := f.publishSkill("snapshot-skill", "快照测试技能")

	// Hold exclusive L1 on alice AND perform an uncommitted write inside that
	// transaction so snapshot reads prove BOTH non-blocking and pre-commit MVCC isolation.
	l1Held := make(chan struct{})
	releaseL1 := make(chan struct{})
	l1Done := make(chan error, 1)
	go func() {
		l1Done <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			if _, err := tx.Update(t.Context(), "creative_agent_conversations", "title='未提交并发标题'", "id=$2", c.ID); err != nil {
				return err
			}
			close(l1Held)
			<-releaseL1
			return nil
		})
	}()
	<-l1Held
	committedAfterRead := false
	releaseOnce := func() {
		if !committedAfterRead {
			committedAfterRead = true
			close(releaseL1)
			if err := <-l1Done; err != nil {
				t.Errorf("L1 holder failed: %v", err)
			}
		}
	}
	defer releaseOnce()

	readCtx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()

	gotRun, err := f.service.ReadRun(readCtx, f.alice, run.ID)
	if err != nil || gotRun.State != RunSucceeded {
		t.Fatalf("ReadRun under held L1: run=%+v err=%v", gotRun, err)
	}
	runs, err := f.service.ListRuns(readCtx, f.alice, c.ID)
	if err != nil || len(runs.Items) != 1 {
		t.Fatalf("ListRuns under held L1: %+v err=%v", runs, err)
	}
	steps, err := f.service.ReadSteps(readCtx, f.alice, run.ID)
	if err != nil || len(steps) == 0 {
		t.Fatalf("ReadSteps under held L1: %+v err=%v", steps, err)
	}
	convs, err := f.service.ListConversations(readCtx, f.alice, f.canvasID, false, 10, "")
	if err != nil || len(convs.Items) != 1 || convs.Items[0].Title == "未提交并发标题" {
		t.Fatalf("ListConversations must read committed snapshot without seeing uncommitted write: %+v err=%v", convs, err)
	}
	msgs, err := f.service.ListMessages(readCtx, f.alice, c.ID, "", 20)
	if err != nil || len(msgs.Items) < 2 {
		t.Fatalf("ListMessages under held L1: items=%d err=%v", len(msgs.Items), err)
	}
	cs, err := f.service.ReadAccountConsent(readCtx, f.alice)
	if err != nil || !cs.Effective {
		t.Fatalf("ReadAccountConsent under held L1: %+v err=%v", cs, err)
	}
	if err := creativecanvas.CheckReadAccess(readCtx, f.alice, f.canvasID); err != nil {
		t.Fatalf("CheckReadAccess under held L1: %v", err)
	}
	// P2-1: Catalog, ListSkills, SkillVersion execute auth + platform/account read in one snapshot.
	cat, err := f.service.Catalog(readCtx, f.alice)
	if err != nil || len(cat.Skills) == 0 {
		t.Fatalf("Catalog under held L1: skills=%d err=%v", len(cat.Skills), err)
	}
	skillPage, err := f.service.ListSkills(readCtx, f.alice, "snapshot-skill", "", 10)
	if err != nil || len(skillPage.Items) != 1 {
		t.Fatalf("ListSkills under held L1: %+v err=%v", skillPage, err)
	}
	sv, err := f.service.SkillVersion(readCtx, f.alice, published.SkillID, published.ID)
	if err != nil || sv.VersionID != published.ID {
		t.Fatalf("SkillVersion under held L1: %+v err=%v", sv, err)
	}

	// Commit the concurrent write and verify read-your-writes sees the new title immediately.
	releaseOnce()
	convsAfter, err := f.service.ListConversations(readCtx, f.alice, f.canvasID, false, 10, "")
	if err != nil || len(convsAfter.Items) != 1 || convsAfter.Items[0].Title != "未提交并发标题" {
		t.Fatalf("read-your-writes after commit: %+v err=%v", convsAfter, err)
	}

	// Cross-account isolation on read snapshots.
	if _, err := f.service.ReadRun(readCtx, f.bob, run.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-account ReadRun err=%v, want ErrNotFound", err)
	}
	if err := creativecanvas.CheckReadAccess(readCtx, f.bob, f.canvasID); !errors.Is(err, creativecanvas.ErrNotFound) {
		t.Fatalf("cross-account CheckReadAccess err=%v, want ErrNotFound", err)
	}

	// Inactive account must still be refused by RequireCreativeRead (including Catalog/Skills).
	if _, err := f.db.Exec(`UPDATE accounts SET status='pending_verification' WHERE id='agent-a'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.ReadRun(readCtx, f.alice, run.ID); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatalf("inactive ReadRun err=%v, want ErrCreativeAccessDenied", err)
	}
	if _, err := f.service.Catalog(readCtx, f.alice); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatalf("inactive Catalog err=%v, want ErrCreativeAccessDenied", err)
	}
	if _, err := f.service.SkillVersion(readCtx, f.alice, published.SkillID, published.ID); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatalf("inactive SkillVersion err=%v, want ErrCreativeAccessDenied", err)
	}
	if err := creativecanvas.CheckReadAccess(readCtx, f.alice, f.canvasID); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatalf("inactive CheckReadAccess err=%v, want ErrCreativeAccessDenied", err)
	}
}
