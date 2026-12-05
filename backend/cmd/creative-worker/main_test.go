package main

import (
	"bytes"
	"context"
	"slices"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativeagent"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

type noopSkillDir struct{}

func (noopSkillDir) ReadResource(context.Context, store.AccountScope, string, string, string) ([]byte, error) {
	return nil, nil
}
func (noopSkillDir) ListAccessibleSkills(context.Context, store.AccountScope, string, string, int) (creativeskill.CatalogPage, error) {
	return creativeskill.CatalogPage{}, nil
}
func (noopSkillDir) ListAccessibleSkillsInSnapshot(context.Context, store.ReadTxAccountScope, string, string, int) (creativeskill.CatalogPage, error) {
	return creativeskill.CatalogPage{}, nil
}
func (noopSkillDir) ResolveVersion(context.Context, store.AccountScope, string, string) (creativeskill.Snapshot, error) {
	return creativeskill.Snapshot{}, nil
}
func (noopSkillDir) ResolveVersionInSnapshot(context.Context, store.ReadTxAccountScope, string, string) (creativeskill.Snapshot, error) {
	return creativeskill.Snapshot{}, nil
}
func (noopSkillDir) RequireRunnableInTx(context.Context, store.TxAccountScope, string, string) error {
	return nil
}

func newTestWorkerAgentAndMedia(t *testing.T) (*creativeagent.Service, *creativemedia.Service) {
	t.Helper()
	models, err := llmgateway.DefaultCatalog(func(string) (string, bool) { return "", false })
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := llmgateway.New(llmgateway.Config{
		Catalog:       models,
		DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 1_000_000, MonthlyTokenLimit: 100_000},
	})
	if err != nil {
		t.Fatal(err)
	}
	agent, err := creativeagent.NewService(gateway, models, noopSkillDir{})
	if err != nil {
		t.Fatal(err)
	}
	key := bytes.Repeat([]byte{8}, 32)
	signer, err := creativemedia.NewPartSigner(key, "http://localhost/part")
	if err != nil {
		t.Fatal(err)
	}
	objects, err := versionedfs.NewLocal(t.TempDir(), signer)
	if err != nil {
		t.Fatal(err)
	}
	cfg := creativemedia.DefaultConfig()
	media, err := creativemedia.NewService(cfg, objects, creativemedia.NewVerifier(cfg), key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	return agent, media
}

func deployedWorkerToolKeys(svc *creativeagent.Service) []string {
	entries := svc.DeployedTools()
	keys := make([]string, len(entries))
	for i, e := range entries {
		keys[i] = e.Key
	}
	return keys
}

func TestCreativeWorkerWebCapabilitiesWiringMatrix(t *testing.T) {
	t.Run("without_firecrawl_key_disables_web_and_web_image_tools", func(t *testing.T) {
		agent, media := newTestWorkerAgentAndMedia(t)
		if err := wireCreativeWebCapabilities(agent, media, func(string) string { return "" }, false); err != nil {
			t.Fatalf("wire without key: %v", err)
		}
		keys := deployedWorkerToolKeys(agent)
		for _, absent := range []string{"search_web", "read_webpage", "search_images", "import_web_images"} {
			if slices.Contains(keys, absent) {
				t.Errorf("worker tool %s unexpectedly deployed without FIRECRAWL_API_KEY", absent)
			}
		}
	})

	t.Run("with_firecrawl_key_enables_web_and_web_image_tools", func(t *testing.T) {
		for _, allowFakeIP := range []bool{false, true} {
			agent, media := newTestWorkerAgentAndMedia(t)
			env := map[string]string{"FIRECRAWL_API_KEY": "fc-test-key"}
			if err := wireCreativeWebCapabilities(agent, media, func(k string) string { return env[k] }, allowFakeIP); err != nil {
				t.Fatalf("wire with key (allowFakeIP=%t): %v", allowFakeIP, err)
			}
			keys := deployedWorkerToolKeys(agent)
			for _, required := range []string{"search_web", "read_webpage", "search_images", "import_web_images"} {
				if !slices.Contains(keys, required) {
					t.Errorf("worker tool %s missing when FIRECRAWL_API_KEY and media are wired (allowFakeIP=%t): %v", required, allowFakeIP, keys)
				}
			}
		}
	})

	t.Run("invalid_firecrawl_base_url_fails_closed", func(t *testing.T) {
		agent, media := newTestWorkerAgentAndMedia(t)
		env := map[string]string{
			"FIRECRAWL_API_KEY":  "fc-test-key",
			"FIRECRAWL_BASE_URL": "http://127.0.0.1:9000",
		}
		if err := wireCreativeWebCapabilities(agent, media, func(k string) string { return env[k] }, false); err == nil {
			t.Fatal("expected error for non-HTTPS FIRECRAWL_BASE_URL")
		}
	})
}
