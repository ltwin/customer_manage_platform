package llmgateway_test

import (
	"context"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
)

// Prelock runs before gateway row locks in both dispatch and deliver, and Admit
// runs after BeginDispatchInTx so gateway rows are locked before caller run rows
// while any Admit refusal rolls back the dispatch intent atomically.
func TestCallSessionPrelockAndAdmitOrder(t *testing.T) {
	f := setupGateway(t, defaultBudget())

	var dispatchPrelocks, deliverPrelocks int
	var stateInAdmit string
	var inDeliver bool

	session := f.callSession(f.a, "run-prelock-order")
	session.Prelock = func(ctx context.Context, tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		if inDeliver {
			deliverPrelocks++
		} else {
			dispatchPrelocks++
		}
		return nil
	}
	admitRefused := errors.New("caller refused dispatch")
	refuse := true
	session.Admit = func(tx store.TxAccountScope) error {
		if err := tx.QueryRow(t.Context(), "llm_requests", "state", "caller_group_id=$2", "run-prelock-order").Scan(&stateInAdmit); err != nil {
			return err
		}
		if refuse {
			return admitRefused
		}
		return nil
	}

	in := llmgateway.CallInput{
		BindingKey: "run-prelock-order:step-1",
		Chat:       textRequest("chat"),
		Consume: func(tx store.TxAccountScope, _ llmgateway.Result) error {
			return tx.LockCreativeWrite(t.Context())
		},
	}

	out, err := f.gateway.Call(t.Context(), session, in)
	if !errors.Is(err, admitRefused) {
		t.Fatalf("expected admit refusal, got %v", err)
	}
	if stateInAdmit != string(llmgateway.StateDispatching) {
		t.Fatalf("expected gateway request locked & dispatching before Admit, got %q", stateInAdmit)
	}
	if dispatchPrelocks != 1 {
		t.Fatalf("dispatch prelocks=%d, want 1", dispatchPrelocks)
	}
	// Rollback must leave the request prepared with zero attempts and zero provider calls.
	state, attempts := f.requestState(t, out.RequestID)
	if state != string(llmgateway.StatePrepared) || attempts != 0 || f.provider.attempts() != 0 {
		t.Fatalf("admit refusal leaked dispatch state=%s attempts=%d provider=%d", state, attempts, f.provider.attempts())
	}

	// Now allow Admit and verify Prelock runs on both dispatch and deliver.
	refuse = false
	var sawDeliver bool
	session.Prelock = func(ctx context.Context, tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		var st string
		if err := tx.QueryRow(ctx, "llm_requests", "state", "caller_group_id=$2", "run-prelock-order").Scan(&st); err == nil && st == string(llmgateway.StateSucceeded) {
			sawDeliver = true
			deliverPrelocks++
		} else {
			dispatchPrelocks++
		}
		return nil
	}
	out, err = f.gateway.Call(t.Context(), session, in)
	if err != nil {
		t.Fatalf("second call failed: %v", err)
	}
	if !sawDeliver || deliverPrelocks != 1 || f.provider.attempts() != 1 {
		t.Fatalf("deliverPrelocks=%d sawDeliver=%v provider=%d", deliverPrelocks, sawDeliver, f.provider.attempts())
	}
	if got := f.consumerState(t, out.RequestID); got != "consumed" {
		t.Fatalf("consumer state=%q, want consumed", got)
	}
}

// Concurrent deliver (Prelock(L1) -> ConsumeInTx(L5) -> consume(L1)) and an
// outer-barrier caller (L1 -> LockCallerGroupInTx(L5)) share the same L1 -> L5
// order. Using pg_locks WaitForAdvisoryWaiter proves replay deliver actually
// blocks on L1 before outer acquires L5, rather than relying on sleeps.
func TestDeliverPrelockDoesNotDeadlockWithOuterThenGatewayOrder(t *testing.T) {
	f := setupGateway(t, defaultBudget())

	session := f.callSession(f.a, "run-deliver-order")
	session.Prelock = func(ctx context.Context, tx store.TxAccountScope) error {
		return tx.LockCreativeWrite(ctx)
	}
	failOnce := errors.New("abort first consume so result stays pending")
	firstOut, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: "run-deliver-order:step-1",
		Chat:       textRequest("chat"),
		Consume: func(store.TxAccountScope, llmgateway.Result) error {
			return failOnce
		},
	})
	if !errors.Is(err, failOnce) {
		t.Fatalf("expected consume rollback, got %v", err)
	}
	if got := f.consumerState(t, firstOut.RequestID); got != "pending" {
		t.Fatalf("consumer state=%q, want pending", got)
	}

	outerHeld := make(chan struct{})
	releaseOuter := make(chan struct{})
	outerDone := make(chan error, 1)
	go func() {
		outerDone <- f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(outerHeld)
			<-releaseOuter
			_, err := f.gateway.LockCallerGroupInTx(t.Context(), tx, "creative_agent", "run-deliver-order")
			return err
		})
	}()

	<-outerHeld
	replayDone := make(chan error, 1)
	go func() {
		_, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
			BindingKey: "run-deliver-order:step-1",
			Chat:       textRequest("chat"),
			Consume: func(tx store.TxAccountScope, _ llmgateway.Result) error {
				return tx.LockCreativeWrite(t.Context())
			},
		})
		replayDone <- err
	}()

	// Prove via pg_locks that replay deliver is genuinely waiting on L1 before
	// outer proceeds to lock the gateway caller group (L5).
	storetest.WaitForAdvisoryWaiter(t, f.db)
	close(releaseOuter)

	if err := <-outerDone; err != nil {
		t.Fatalf("outer L1->L5 transaction failed: %v", err)
	}
	if err := <-replayDone; err != nil {
		t.Fatalf("deliver replay failed: %v", err)
	}
	if f.provider.attempts() != 1 {
		t.Fatalf("provider attempts=%d, want 1", f.provider.attempts())
	}
	if got := f.consumerState(t, firstOut.RequestID); got != "consumed" {
		t.Fatalf("consumer state=%q, want consumed", got)
	}
}

// Same-run redispatch (Prelock(L1) -> RedispatchInTx(L5) -> Admit) racing an
// L1->LockCallerGroupInTx controller must serialize cleanly on L1 with zero deadlocks.
func TestRedispatchPrelockDoesNotDeadlockWithController(t *testing.T) {
	f := setupGateway(t, defaultBudget())

	session := f.callSession(f.a, "run-redispatch-order")
	session.Admit = func(store.TxAccountScope) error { return nil }
	session.Prelock = func(ctx context.Context, tx store.TxAccountScope) error {
		return tx.LockCreativeWrite(ctx)
	}
	// Run exactly one single attempt with OutcomeUnaccepted via PrepareCall +
	// AdvanceCall so the request lands in StatePrepared + RetryEligible=true,
	// forcing the next call through redispatch.
	f.provider.err = &llmgateway.ProviderError{Outcome: llmgateway.OutcomeUnaccepted, Class: "rate_limited", StatusCode: 429}
	in := llmgateway.CallInput{BindingKey: "run-redispatch-order:step-1", Chat: textRequest("chat")}
	var prepared llmgateway.RequestView
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		prepared, err = f.gateway.PrepareCallInTx(t.Context(), tx, session, in.BindingKey, in.Chat)
		return err
	}); err != nil {
		t.Fatalf("PrepareCallInTx: %v", err)
	}
	out, err := f.gateway.AdvanceCall(t.Context(), session, in.BindingKey, in.Chat, false)
	if err != nil {
		t.Fatalf("first AdvanceCall: %v", err)
	}
	if state, _ := f.requestState(t, prepared.ID); state != string(llmgateway.StatePrepared) || !out.Request.RetryEligible {
		t.Fatalf("state=%q retryEligible=%v, want prepared/true", state, out.Request.RetryEligible)
	}
	f.provider.err = nil

	outerHeld := make(chan struct{})
	releaseOuter := make(chan struct{})
	outerDone := make(chan error, 1)
	go func() {
		outerDone <- f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(outerHeld)
			<-releaseOuter
			_, err := f.gateway.LockCallerGroupInTx(t.Context(), tx, "creative_agent", "run-redispatch-order")
			return err
		})
	}()

	<-outerHeld
	redispatchDone := make(chan error, 1)
	go func() {
		_, err := f.gateway.Call(t.Context(), session, in)
		redispatchDone <- err
	}()

	storetest.WaitForAdvisoryWaiter(t, f.db)
	close(releaseOuter)

	if err := <-outerDone; err != nil {
		t.Fatalf("controller L1->L5 failed: %v", err)
	}
	if err := <-redispatchDone; err != nil {
		t.Fatalf("redispatch Call failed: %v", err)
	}
	if state, attempts := f.requestState(t, prepared.ID); state != string(llmgateway.StateSucceeded) || attempts != 2 {
		t.Fatalf("state=%q attempts=%d, want succeeded/2", state, attempts)
	}
}

// ConsumeCallInTx must invoke CallSession.Prelock inside the caller's outer
// transaction before ConsumeInTx locks llm_requests / llm_result_consumers.
func TestConsumeCallInTxRunsPrelockBeforeConsume(t *testing.T) {
	f := setupGateway(t, defaultBudget())
	session := f.callSession(f.a, "run-consume-intx")
	failOnce := errors.New("keep pending")
	firstOut, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: "run-consume-intx:step-1",
		Chat:       textRequest("chat"),
		Consume:    func(store.TxAccountScope, llmgateway.Result) error { return failOnce },
	})
	if !errors.Is(err, failOnce) {
		t.Fatalf("expected failOnce, got %v", err)
	}

	var order []string
	session.Admit = func(store.TxAccountScope) error { return nil }
	session.Prelock = func(ctx context.Context, tx store.TxAccountScope) error {
		order = append(order, "prelock")
		return tx.LockCreativeWrite(ctx)
	}
	if err := f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		_, err := f.gateway.ConsumeCallInTx(t.Context(), tx, session, "run-consume-intx:step-1", func(llmgateway.Result) error {
			order = append(order, "consume")
			return nil
		})
		return err
	}); err != nil {
		t.Fatalf("ConsumeCallInTx: %v", err)
	}
	if len(order) != 2 || order[0] != "prelock" || order[1] != "consume" {
		t.Fatalf("order=%v, want [prelock consume]", order)
	}
	if got := f.consumerState(t, firstOut.RequestID); got != "consumed" {
		t.Fatalf("consumer state=%q, want consumed", got)
	}
}

// F-12: When provider.Invoke already succeeded, a confirmed 40P01 rollback on
// finishSuccess tx1 must retry result persistence in place without reinvoking
// the provider or losing the paid result.
func TestFinishSuccessRetriesConfirmedRollbackWithoutReinvokingProvider(t *testing.T) {
	f := setupGateway(t, defaultBudget())
	if _, err := f.db.Exec(`
		CREATE SEQUENCE test_gw_finish_attempt;
		CREATE FUNCTION test_gw_finish_deadlock_once() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.state = 'succeeded' AND OLD.state <> 'succeeded' THEN
				IF nextval('test_gw_finish_attempt') = 1 THEN
					RAISE EXCEPTION 'simulated finishSuccess deadlock' USING ERRCODE = '40P01';
				END IF;
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_gw_finish_deadlock_once BEFORE UPDATE ON llm_requests
		FOR EACH ROW EXECUTE FUNCTION test_gw_finish_deadlock_once();`); err != nil {
		t.Fatal(err)
	}

	session := f.callSession(f.a, "run-finish-retry")
	out, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: "run-finish-retry:step-1",
		Chat:       textRequest("chat"),
	})
	if err != nil {
		t.Fatalf("Call failed after finishSuccess 40P01: %v", err)
	}
	if f.provider.attempts() != 1 {
		t.Fatalf("provider attempts=%d, want 1 (must not resend paid call)", f.provider.attempts())
	}
	var attempts int
	if err := f.db.QueryRow(`SELECT last_value FROM test_gw_finish_attempt`).Scan(&attempts); err != nil || attempts != 2 {
		t.Fatalf("finishSuccess persist attempts=%d err=%v, want 2", attempts, err)
	}
	if state, _ := f.requestState(t, out.RequestID); state != string(llmgateway.StateSucceeded) {
		t.Fatalf("request state=%q, want succeeded", state)
	}
	if got := f.consumerState(t, out.RequestID); got != "consumed" {
		t.Fatalf("consumer state=%q, want consumed", got)
	}
}

// P1-4: When finishSuccess tx1 actually commits on PostgreSQL but its COMMIT
// acknowledgement is lost on the wire (ErrCommitOutcomeUnknown), read-back
// verification proves the paid result persisted and delivers it to Consume
// without re-calling the provider.
func TestFinishSuccessRecoversPaidResultAfterLostCommitAck(t *testing.T) {
	f := setupGateway(t, defaultBudget())
	proxyURL, arm, dropped := storetest.NewCommitDropProxy(t, f.url)
	proxyDB, err := store.Open(t.Context(), proxyURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(proxyDB.Close)
	proxyScope := proxyDB.ScopeFor(auth.AccountContext{AccountID: "gw-a"})

	// Arm the proxy right inside provider.Invoke so the very next COMMIT is
	// finishSuccess tx1 (persisting state='succeeded' and result_hash).
	f.provider.observe = func(llmgateway.ProviderRequest) { arm() }

	consumed := 0
	session := f.callSession(proxyScope, "run-finish-lost-ack")
	out, err := f.gateway.Call(t.Context(), session, llmgateway.CallInput{
		BindingKey: "run-finish-lost-ack:step-1",
		Chat:       textRequest("chat"),
		Consume: func(store.TxAccountScope, llmgateway.Result) error {
			consumed++
			return nil
		},
	})
	if err != nil {
		t.Fatalf("Call failed after lost finishSuccess COMMIT ack: %v", err)
	}
	if !dropped.Load() {
		t.Fatal("proxy did not drop finishSuccess COMMIT acknowledgement")
	}
	if f.provider.attempts() != 1 || consumed != 1 {
		t.Fatalf("provider=%d consumed=%d, want 1/1", f.provider.attempts(), consumed)
	}
	if state, _ := f.requestState(t, out.RequestID); state != string(llmgateway.StateSucceeded) {
		t.Fatalf("request state=%q, want succeeded", state)
	}
	if got := f.consumerState(t, out.RequestID); got != "consumed" {
		t.Fatalf("consumer state=%q, want consumed", got)
	}
}

// P1-5: GenerationRuntime.AdvanceGeneration must retry RecordGenerationObservationInTx
// on a confirmed 40P01 rollback without re-invoking Submit or losing the provider task ID.
func TestGenerationObservationRetriesConfirmedDeadlockWithoutResubmitting(t *testing.T) {
	f := setupGateway(t, defaultBudget())
	a := &generationAdapter{submit: func(context.Context, llmgateway.GenerationCall) (llmgateway.GenerationEvent, error) {
		return acceptedGeneration(), nil
	}}
	r, p, _ := generationRuntime(t, f, a)
	view := admitRuntime(t, f, r, p)

	if _, err := f.db.Exec(`
		CREATE SEQUENCE test_gen_obs_attempt;
		CREATE FUNCTION test_gen_obs_deadlock_once() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF nextval('test_gen_obs_attempt') = 1 THEN
				RAISE EXCEPTION 'simulated generation observation deadlock' USING ERRCODE = '40P01';
			END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER test_gen_obs_deadlock_once BEFORE INSERT ON llm_generation_observations
		FOR EACH ROW EXECUTE FUNCTION test_gen_obs_deadlock_once();`); err != nil {
		t.Fatal(err)
	}

	progress, err := r.AdvanceGeneration(t.Context(), f.a, view.ID)
	if err != nil {
		t.Fatalf("AdvanceGeneration failed after observation 40P01: %v", err)
	}
	if a.submitCalls != 1 {
		t.Fatalf("Submit calls=%d, want 1", a.submitCalls)
	}
	var attempts int
	if err := f.db.QueryRow(`SELECT last_value FROM test_gen_obs_attempt`).Scan(&attempts); err != nil || attempts != 2 {
		t.Fatalf("observation attempts=%d err=%v, want 2", attempts, err)
	}
	if progress.VerificationRequired {
		t.Fatalf("expected clean accepted state without verification_required, got %+v", progress)
	}
	var taskCipher []byte
	if err := f.db.QueryRow(`SELECT task_cipher FROM llm_generation_tasks WHERE account_id='gw-a' AND request_id=$1`, view.ID).Scan(&taskCipher); err != nil || len(taskCipher) == 0 {
		t.Fatalf("provider task ID was lost: len=%d err=%v", len(taskCipher), err)
	}
}
