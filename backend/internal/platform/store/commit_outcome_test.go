package store_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
)

// A PostgreSQL ErrorResponse returned during COMMIT (for example a deferred
// constraint violation) proves the server rolled the transaction back, so it
// must NOT be classified as ErrCommitOutcomeUnknown.
func TestCommitPgErrorNotMarkedOutcomeUnknown(t *testing.T) {
	url := storetest.NewURL(t)
	db, err := store.Open(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)

	admin, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)

	if _, err := admin.Exec(t.Context(), `
		CREATE TABLE IF NOT EXISTS test_deferred_commit_probe (
			id text PRIMARY KEY,
			account_id text NOT NULL,
			val int NOT NULL,
			CONSTRAINT test_deferred_commit_uniq UNIQUE (val) DEFERRABLE INITIALLY DEFERRED
		)`); err != nil {
		t.Fatal(err)
	}

	scope := db.ScopeFor(auth.AccountContext{AccountID: "acct-commit-probe"})
	err = scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		if err := tx.Insert(t.Context(), "test_deferred_commit_probe", []string{"id", "val"}, "row-1", 42); err != nil {
			return err
		}
		return tx.Insert(t.Context(), "test_deferred_commit_probe", []string{"id", "val"}, "row-2", 42)
	})
	if err == nil {
		t.Fatal("expected deferred unique violation at COMMIT")
	}
	if errors.Is(err, store.ErrCommitOutcomeUnknown) {
		t.Fatalf("authoritative PgError at COMMIT was misclassified as ErrCommitOutcomeUnknown: %v", err)
	}
	if got := store.SQLState(err); got != "23505" {
		t.Fatalf("SQLState=%q, want 23505 (err=%v)", got, err)
	}
}

// When the server explicitly answers ROLLBACK to COMMIT (pgx.ErrTxCommitRollback),
// the rollback is confirmed and must NOT be classified as ErrCommitOutcomeUnknown.
func TestCommitTxRollbackNotMarkedOutcomeUnknown(t *testing.T) {
	url := storetest.NewURL(t)
	db, err := store.Open(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)

	scope := db.ScopeFor(auth.AccountContext{AccountID: "acct-commit-rollback"})
	err = scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		// Force the transaction block into PostgreSQL aborted state (SQLSTATE
		// 22012 division_by_zero), then return nil so WithTxScope issues COMMIT
		// and PostgreSQL explicitly answers ROLLBACK -> pgx.ErrTxCommitRollback.
		var id string
		_ = tx.QueryRow(t.Context(), "creative_projects", "id", "1/0 = 1").Scan(&id)
		return nil
	})
	if !errors.Is(err, pgx.ErrTxCommitRollback) {
		t.Fatalf("expected pgx.ErrTxCommitRollback, got %v", err)
	}
	if errors.Is(err, store.ErrCommitOutcomeUnknown) {
		t.Fatalf("explicit server ROLLBACK was misclassified as ErrCommitOutcomeUnknown: %v", err)
	}
	if store.IsSerializationFailure(err) {
		t.Fatalf("pgx.ErrTxCommitRollback must not satisfy IsSerializationFailure: %v", err)
	}
}

func TestIsSerializationFailureExcludesCommitOutcomeUnknown(t *testing.T) {
	confirmed40001 := &pgconn.PgError{Code: "40001"}
	confirmed40P01 := &pgconn.PgError{Code: "40P01"}
	resolutionUnknown08007 := &pgconn.PgError{Code: "08007"}
	if !store.IsSerializationFailure(confirmed40001) {
		t.Fatal("expected 40001 to be retryable")
	}
	if !store.IsSerializationFailure(confirmed40P01) {
		t.Fatal("expected 40P01 to be retryable")
	}
	if store.IsSerializationFailure(resolutionUnknown08007) {
		t.Fatal("08007 must never satisfy IsSerializationFailure")
	}
	if store.SQLState(confirmed40P01) != "40P01" {
		t.Fatalf("SQLState=%q, want 40P01", store.SQLState(confirmed40P01))
	}

	ambiguous := fmt.Errorf("commit scoped tx: %w: %w", store.ErrCommitOutcomeUnknown, confirmed40001)
	if store.IsSerializationFailure(ambiguous) {
		t.Fatal("ErrCommitOutcomeUnknown must never satisfy IsSerializationFailure")
	}
	if store.IsSerializationFailure(store.ErrCommitOutcomeUnknown) {
		t.Fatal("bare ErrCommitOutcomeUnknown must not satisfy IsSerializationFailure")
	}
}

func TestRetryConfirmedRollbackSemanticsAndCancellation(t *testing.T) {
	// 1) Never retries ErrCommitOutcomeUnknown even if wrapped with 40001.
	calls := 0
	ambiguous := fmt.Errorf("commit: %w: %w", store.ErrCommitOutcomeUnknown, &pgconn.PgError{Code: "40001"})
	err := store.RetryConfirmedRollback(t.Context(), 4, func() error {
		calls++
		return ambiguous
	})
	if !errors.Is(err, store.ErrCommitOutcomeUnknown) || calls != 1 {
		t.Fatalf("ambiguous retry: calls=%d err=%v, want 1 and ErrCommitOutcomeUnknown", calls, err)
	}

	// 2) Already-cancelled context must NOT invoke fn even once.
	cancelledCtx, cancel := context.WithCancel(t.Context())
	cancel()
	calls = 0
	err = store.RetryConfirmedRollback(cancelledCtx, 4, func() error {
		calls++
		return nil
	})
	if !errors.Is(err, context.Canceled) || calls != 0 {
		t.Fatalf("pre-cancelled ctx: calls=%d err=%v, want 0 and context.Canceled", calls, err)
	}

	// 3) Context cancelled after first confirmed 40001 returns context.Canceled without retrying.
	ctx2, cancel2 := context.WithCancel(t.Context())
	calls = 0
	err = store.RetryConfirmedRollback(ctx2, 4, func() error {
		calls++
		cancel2()
		return &pgconn.PgError{Code: "40001"}
	})
	if !errors.Is(err, context.Canceled) || calls != 1 {
		t.Fatalf("cancel after attempt 1: calls=%d err=%v, want 1 and context.Canceled", calls, err)
	}

	// 4) Exhausting all attempts on confirmed 40P01 returns the final DB rollback error.
	calls = 0
	err = store.RetryConfirmedRollback(t.Context(), 3, func() error {
		calls++
		return &pgconn.PgError{Code: "40P01"}
	})
	if store.SQLState(err) != "40P01" || calls != 3 {
		t.Fatalf("exhausted 40P01: calls=%d err=%v, want 3 and 40P01", calls, err)
	}
}

func TestTxAfterCommitRespectsSavepointRollbackAndUnknownCommit(t *testing.T) {
	url := storetest.NewURL(t)
	proxyURL, arm, dropped := storetest.NewCommitDropProxy(t, url)
	db, err := store.Open(t.Context(), proxyURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	scope := db.ScopeFor(auth.AccountContext{AccountID: "acct-after-commit"})

	// 1) Confirmed COMMIT runs outer hooks in order and skips rolled-back savepoint hooks.
	var fired []string
	err = scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		tx.AfterCommit(func() { fired = append(fired, "outer-1") })
		_ = tx.Savepoint(t.Context(), "sp_abort", func() error {
			tx.AfterCommit(func() { fired = append(fired, "sp-rolled-back") })
			return errors.New("abort savepoint")
		})
		tx.AfterCommit(func() { fired = append(fired, "outer-2") })
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(fired) != 2 || fired[0] != "outer-1" || fired[1] != "outer-2" {
		t.Fatalf("fired=%v, want [outer-1 outer-2]", fired)
	}

	// 2) Transaction rollback runs zero hooks.
	fired = nil
	_ = scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		tx.AfterCommit(func() { fired = append(fired, "rolled-back") })
		return errors.New("rollback tx")
	})
	if len(fired) != 0 {
		t.Fatalf("rolled-back tx fired hooks: %v", fired)
	}

	// 3) Lost COMMIT acknowledgement (ErrCommitOutcomeUnknown) runs zero hooks.
	fired = nil
	arm()
	err = scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		tx.AfterCommit(func() { fired = append(fired, "unknown-commit") })
		return nil
	})
	if !dropped.Load() || !errors.Is(err, store.ErrCommitOutcomeUnknown) {
		t.Fatalf("expected ErrCommitOutcomeUnknown (dropped=%v), got %v", dropped.Load(), err)
	}
	if len(fired) != 0 {
		t.Fatalf("unknown commit fired hooks: %v", fired)
	}
}
