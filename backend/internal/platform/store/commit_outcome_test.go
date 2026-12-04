package store_test

import (
	"context"
	"errors"
	"fmt"
	"testing"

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

func TestIsSerializationFailureExcludesCommitOutcomeUnknown(t *testing.T) {
	confirmed40001 := &pgconn.PgError{Code: "40001"}
	confirmed40P01 := &pgconn.PgError{Code: "40P01"}
	if !store.IsSerializationFailure(confirmed40001) {
		t.Fatal("expected 40001 to be retryable")
	}
	if !store.IsSerializationFailure(confirmed40P01) {
		t.Fatal("expected 40P01 to be retryable")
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
