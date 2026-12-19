//go:build cgprototype

package store

import (
	"context"
	"crypto/rand"
)

// CreateEditorAccount seeds a new account with no sign-in credentials in the
// prototype's disposable store. The caller cannot change an existing account.
func (s *Store) CreateEditorAccount(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, "INSERT INTO accounts (id,password_hash,status) VALUES ($1,$2,'active')", id, rand.Text())
	return err
}
