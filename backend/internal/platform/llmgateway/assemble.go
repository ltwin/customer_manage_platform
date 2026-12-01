package llmgateway

import (
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"
)

// Options assemble a deployment. Every value is server configuration; no
// caller-supplied field can widen a limit or reach a provider directly.
type Options struct {
	// CatalogPath overrides the built-in directory (CREATIVE_LLM_CATALOG).
	CatalogPath string
	// MonthlyLimitMicros and MonthlyTokenLimit are the server ceilings a
	// photographer's own preference may only lower.
	MonthlyLimitMicros int64
	MonthlyTokenLimit  int64
	Timeout            time.Duration
	Logger             *slog.Logger
	Credential         func(string) (string, bool)
	Clock              func() time.Time
	// Catalog lets the composition root resolve the directory once and hand
	// the same instance to everyone who needs it. An egress consent whitelist
	// built from a second, independently loaded catalog could authorise a
	// vendor this gateway never dispatches to, or miss one it does.
	Catalog *Catalog
}

const (
	defaultMonthlyLimitMicros = 20_000_000 // 20 USD
	defaultMonthlyTokenLimit  = 5_000_000
	// The HTTP client's own bound covers the whole streamed body, so it must
	// not be shorter than the protocol bound it sits under.
	defaultDispatchTimeout = transportLifetime
)

// OptionsFromEnv reads the deployment configuration. Credentials are never read
// here: only the catalog names the environment variable, and the value is
// resolved at dispatch time.
func OptionsFromEnv() (Options, error) {
	opts := Options{
		CatalogPath:        strings.TrimSpace(os.Getenv("CREATIVE_LLM_CATALOG")),
		MonthlyLimitMicros: defaultMonthlyLimitMicros,
		MonthlyTokenLimit:  defaultMonthlyTokenLimit,
		Timeout:            defaultDispatchTimeout,
	}
	for _, field := range []struct {
		env    string
		target *int64
	}{
		{"CREATIVE_LLM_MONTHLY_LIMIT_MICROS", &opts.MonthlyLimitMicros},
		{"CREATIVE_LLM_MONTHLY_TOKEN_LIMIT", &opts.MonthlyTokenLimit},
	} {
		raw := strings.TrimSpace(os.Getenv(field.env))
		if raw == "" {
			continue
		}
		value, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || value <= 0 {
			return Options{}, fmt.Errorf("%w: %s must be a positive integer", ErrValidation, field.env)
		}
		*field.target = value
	}
	return opts, nil
}

// Build assembles the gateway with every wire adapter registered. A deployment
// whose credential is absent stays listed and disabled instead of failing the
// process, so the manual canvas keeps working without any model.
func Build(opts Options) (*Service, error) {
	if opts.Timeout <= 0 {
		opts.Timeout = defaultDispatchTimeout
	}
	if opts.MonthlyLimitMicros <= 0 {
		opts.MonthlyLimitMicros = defaultMonthlyLimitMicros
	}
	if opts.MonthlyTokenLimit <= 0 {
		opts.MonthlyTokenLimit = defaultMonthlyTokenLimit
	}
	credential := opts.Credential
	if credential == nil {
		credential = osCredential
	}

	catalog := opts.Catalog
	if catalog == nil {
		var err error
		if catalog, err = OpenCatalog(opts.CatalogPath, credential); err != nil {
			return nil, err
		}
	}

	client := NewHTTPClient(opts.Timeout)
	return New(Config{
		Catalog:   catalog,
		ChatRetry: true,
		Providers: map[ProviderKey]Provider{
			ProviderOpenAICompatible: NewOpenAICompatible(client),
			ProviderAnthropicMessage: NewAnthropicMessages(client, ""),
			ProviderOpenAIResponses:  NewOpenAIResponses(client),
			ProviderGoogleGemini:     NewGoogleGemini(client),
		},
		Credential: credential,
		Clock:      opts.Clock,
		Logger:     opts.Logger,
		DefaultBudget: BudgetPolicy{
			MonthlyLimitMicros: opts.MonthlyLimitMicros,
			MonthlyTokenLimit:  opts.MonthlyTokenLimit,
		},
	})
}

// OpenCatalog resolves the deployment's model directory from configuration.
// Call it once per process and share the result through Options.Catalog; the
// function itself has no singleton semantics, so two calls with different
// arguments will happily produce two disagreeing directories.
func OpenCatalog(path string, credential func(string) (string, bool)) (*Catalog, error) {
	if path != "" {
		return LoadCatalogFile(path, credential)
	}
	return DefaultCatalog(credential)
}
