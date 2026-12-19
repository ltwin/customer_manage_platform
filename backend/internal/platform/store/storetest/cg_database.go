//go:build cgprototype

package storetest

import (
	"context"
	"crypto/rand"
	"fmt"

	"github.com/testcontainers/testcontainers-go"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"
)

// TemporaryPostgres is exclusive to the local CG workbench. It never reads a
// configured database URL or reuses a volume. Termination is owned by the host.
func TemporaryPostgres(ctx context.Context) (string, func() error, error) {
	ctr, err := tcpostgres.Run(ctx, "postgres:17-alpine",
		tcpostgres.WithDatabase("cg_workbench"),
		tcpostgres.WithUsername("cg_local"),
		tcpostgres.WithPassword(rand.Text()),
		testcontainers.WithWaitStrategy(waitReady()),
	)
	if err != nil {
		return "", nil, fmt.Errorf("temporary postgres: %w", err)
	}
	stop := func() error { return testcontainers.TerminateContainer(ctr) }
	url, err := ctr.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		return "", nil, fmt.Errorf("postgres address: %w (cleanup: %v)", err, stop())
	}
	return url, stop, nil
}
