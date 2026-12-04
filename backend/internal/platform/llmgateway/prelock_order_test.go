package llmgateway_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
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
// order and must never deadlock.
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
	outerDone := make(chan error, 1)
	go func() {
		outerDone <- f.a.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(t.Context()); err != nil {
				return err
			}
			close(outerHeld)
			// Hold L1 long enough for replay deliver to enter the lock queue.
			time.Sleep(120 * time.Millisecond)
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
