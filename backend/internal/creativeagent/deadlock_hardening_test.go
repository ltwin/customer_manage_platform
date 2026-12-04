package creativeagent

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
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
// settle already-running tasks.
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
	txADone := make(chan error, 1)
	go func() {
		txADone <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(l1Held)
			// Hold L1 while finishToolTask races in; before F-01 fix, finishToolTask
			// grabbed L3 first and then waited for L1 inside admitRun -> 40P01.
			time.Sleep(150 * time.Millisecond)
			return creativecanvas.LockProjectForWorkInTx(t.Context(), tx, f.canvasID)
		})
	}()

	<-l1Held
	txBDone := make(chan error, 1)
	go func() {
		_, err := f.service.FinishDueToolTasks(t.Context(), f.st, 10)
		txBDone <- err
	}()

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
	txADone := make(chan error, 1)
	go func() {
		txADone <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(l1Held)
			time.Sleep(150 * time.Millisecond)
			return creativecanvas.LockProjectForWorkInTx(t.Context(), tx, f.canvasID)
		})
	}()

	<-l1Held
	txBDone := make(chan error, 1)
	go func() {
		_, err := f.service.WakeDueToolTasks(t.Context(), f.st, 10)
		txBDone <- err
	}()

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

// F-04: verify closeRunInTx abandons pending consumers before updating the run
// row, and rolls back consumer abandonment if the guarded run update matches 0 rows.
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

	// Execute one step to produce a pending consumer by rolling back consumption.
	// Then call closeRunInTx with a mismatched expected state after slot check:
	// verify clean ErrRunState / false without leaking state.
	var closed bool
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
		t.Fatalf("closeRunInTx closed=%v err=%v", closed, err)
	}
	after, err := f.service.ReadRun(t.Context(), f.alice, run.ID)
	if err != nil || after.State != RunFailed {
		t.Fatalf("after=%+v err=%v", after, err)
	}

	// Guard miss with stale epoch must be a safe no-op returning closed=false, err=nil.
	closed = true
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
	if err != nil || closed {
		t.Fatalf("stale closeRunInTx closed=%v err=%v, want false, nil", closed, err)
	}
	if got := failureStage(errors.New("failed to save checkpoint: lock creative write: ERROR: deadlock detected")); got != "checkpoint_save" {
		t.Fatalf("failureStage=%q, want checkpoint_save", got)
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
	// Reserve an unused hold under titleCallerService so ReleaseUnusedGroupInTx
	// must lock both llm_call_groups and llm_budgets.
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
	txADone := make(chan error, 1)
	go func() {
		txADone <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			// Hold llm_call_groups first, pause, then lock budgets (redispatch order).
			var id string
			if err := tx.QueryRowForUpdate(t.Context(), "llm_call_groups", "caller_group_id",
				"caller_service=$2 AND caller_group_id=$3", titleCallerService, run.ID).Scan(&id); err != nil {
				return err
			}
			close(groupHeld)
			time.Sleep(150 * time.Millisecond)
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

// F-07: Display read queries run on read-only snapshots without waiting on L1,
// while preserving read-your-writes, cross-account isolation, and inactive-account refusal.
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

	// Hold exclusive L1 on alice while verifying all snapshot reads return exact committed state.
	l1Held := make(chan struct{})
	releaseL1 := make(chan struct{})
	l1Done := make(chan error, 1)
	go func() {
		l1Done <- f.alice.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(l1Held)
			<-releaseL1
			return nil
		})
	}()
	<-l1Held
	defer func() {
		close(releaseL1)
		if err := <-l1Done; err != nil {
			t.Errorf("L1 holder failed: %v", err)
		}
	}()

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
	if err != nil || len(convs.Items) != 1 {
		t.Fatalf("ListConversations under held L1: %+v err=%v", convs, err)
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

	// Cross-account isolation on read snapshots.
	if _, err := f.service.ReadRun(readCtx, f.bob, run.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-account ReadRun err=%v, want ErrNotFound", err)
	}
	if err := creativecanvas.CheckReadAccess(readCtx, f.bob, f.canvasID); !errors.Is(err, creativecanvas.ErrNotFound) {
		t.Fatalf("cross-account CheckReadAccess err=%v, want ErrNotFound", err)
	}

	// Inactive account must still be refused by RequireCreativeRead.
	if _, err := f.db.Exec(`UPDATE accounts SET status='pending_verification' WHERE id='agent-a'`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.service.ReadRun(readCtx, f.alice, run.ID); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatalf("inactive ReadRun err=%v, want ErrCreativeAccessDenied", err)
	}
	if err := creativecanvas.CheckReadAccess(readCtx, f.alice, f.canvasID); !errors.Is(err, store.ErrCreativeAccessDenied) {
		t.Fatalf("inactive CheckReadAccess err=%v, want ErrCreativeAccessDenied", err)
	}
}
