//go:build shootdemo

package llmgateway

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// ConfigureShootV10 is only called by the isolated demo launcher. Retain the
// configured routes, pricing, disabled states and model-specific capabilities.
func ConfigureShootV10(ctx context.Context, scope store.AccountScope, opts *Options) error {
	return configureShootCatalog(ctx, scope, opts, []string{"deepseek-flash-thinking", gpt63AstraKey})
}

func ConfigureShootV22(ctx context.Context, scope store.AccountScope, opts *Options) error {
	return configureShootCatalog(ctx, scope, opts, []string{"deepseek-flash-thinking", gpt63AstraKey, "gpt-6.2-sol"})
}

func configureShootCatalog(ctx context.Context, scope store.AccountScope, opts *Options, keys []string) error {
	base := opts.Catalog
	var models []Model
	var deployments []Deployment
	for _, key := range keys {
		model, ok := base.models[key]
		if !ok {
			return fmt.Errorf("missing V10 model %q", key)
		}
		models = append(models, model)
		for _, id := range model.Deployments {
			deployments = append(deployments, base.deployments[id])
		}
	}
	catalog, err := NewRoutedCatalog(base.Version()+"-shoot-v10", base.Currency(), models, deployments)
	if err != nil {
		return err
	}

	// Zero means "use the defaults" to Build. Use the full ledger range
	// for this sandbox without changing the gateway's accounting semantics.
	// Admission reuses a persisted month's ceilings, so update that row too.
	// Never reset spend, reservations or older periods on restart.
	period := monthStart(time.Now().UTC())
	_, err = scope.Update(ctx, "llm_budgets",
		"limit_micros=$4,token_limit=$4,revision=revision+1,updated_at=clock_timestamp()",
		"period_start=$2 AND currency=$3 AND (limit_micros<>$4 OR token_limit<>$4)",
		period, catalog.Currency(), int64(math.MaxInt64))
	if err != nil {
		return fmt.Errorf("update V10 demo budget: %w", err)
	}
	opts.Catalog = catalog
	opts.MonthlyLimitMicros = math.MaxInt64
	opts.MonthlyTokenLimit = math.MaxInt64
	return nil
}
