//go:build cgprototype

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func clearModelEnvironment(t *testing.T) []string {
	t.Helper()
	for _, key := range []string{"CREATIVE_LLM_CATALOG", "CREATIVE_LLM_MONTHLY_LIMIT_MICROS", "CREATIVE_LLM_MONTHLY_TOKEN_LIMIT"} {
		t.Setenv(key, "")
	}
	keys, err := credentialNames()
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range keys {
		t.Setenv(key, "")
	}
	return keys
}

// Check the same production construction as the CLI without ever dispatching.
func TestCGGatewayMatchesMainline(t *testing.T) {
	keys := clearModelEnvironment(t)
	for _, key := range []string{"AICODEWITH_API_KEY", "DEEPSEEK_API_KEY", "FOUR_ROUTER_API_KEY", "KRILL_AI_API_KEY"} {
		if !slices.Contains(keys, key) {
			t.Fatalf("missing credential name %q", key)
		}
	}
	for _, tt := range []struct {
		name    string
		present []string
		enabled int
	}{
		{"all", keys, 9},
		{"none", nil, 0},
		{"only-deepseek", []string{"DEEPSEEK_API_KEY"}, 1},
		{"only-krill", []string{"KRILL_AI_API_KEY"}, 4},
		{"only-4router", []string{"FOUR_ROUTER_API_KEY"}, 2},
		{"only-aicodewith", []string{"AICODEWITH_API_KEY"}, 8},
	} {
		t.Run(tt.name, func(t *testing.T) {
			for _, k := range tt.present {
				t.Setenv(k, "synthetic-credential-value")
			}
			service, models, err := gateway()
			if err != nil {
				t.Fatal(err)
			}
			want, err := gw.DefaultCatalog(nil)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(service.Models(), want.List()) || !reflect.DeepEqual(models.Vendors(), want.Vendors()) {
				t.Fatal("prototype catalog differs from mainline")
			}
			enabled := 0
			for _, entry := range models.List() {
				if !entry.Available {
					if entry.UnavailableWhy == "" {
						t.Errorf("%s missing disabled reason", entry.ModelKey)
					}
					continue
				}
				enabled++
				route, err := models.Model(entry.ModelKey)
				if err != nil {
					t.Fatal(err)
				}
				main, err := want.Model(entry.ModelKey)
				if err != nil || !reflect.DeepEqual(route, main) {
					t.Errorf("%s deployment changed", entry.ModelKey)
				}
			}
			if enabled != tt.enabled {
				t.Fatalf("got %d available models, want %d", enabled, tt.enabled)
			}
			data, err := json.Marshal(service.Models())
			if err != nil || strings.Contains(string(data), "synthetic-credential-value") {
				t.Fatal("unsafe model metadata")
			}
		})
	}
}

func TestCGGatewayCustomCatalog(t *testing.T) {
	clearModelEnvironment(t)
	builtin, err := gw.DefaultCatalog(func(string) (string, bool) { return "test", true })
	if err != nil {
		t.Fatal(err)
	}
	m, err := builtin.Model("deepseek-flash-thinking")
	if err != nil {
		t.Fatal(err)
	}
	d := m.Deployment
	d.CredentialEnv = "LOCAL_WORKSPACE_MODEL_KEY"
	file := filepath.Join(t.TempDir(), "studio.json")
	raw, err := json.Marshal(map[string]any{
		"version": "studio-v1", "currency": "USD", "models": []gw.Model{{
			ModelKey: "studio-flash", DisplayName: "Studio Flash", Capability: m.Capability, Deployments: []string{d.DeploymentKey},
		}}, "deployments": []gw.Deployment{d},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(file, raw, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CREATIVE_LLM_CATALOG", file)
	t.Setenv(d.CredentialEnv, "dummy")
	keys, err := credentialNames()
	if err != nil || !slices.Equal(keys, []string{d.CredentialEnv}) {
		t.Fatalf("credential names %v, err %v", keys, err)
	}
	service, models, err := gateway()
	if err != nil {
		t.Fatal(err)
	}
	list := service.Models()
	if models.Version() != "studio-v1" || len(list) != 1 || list[0].ModelKey != "studio-flash" || !list[0].Available {
		t.Fatal("custom catalog ignored")
	}
	t.Setenv("CREATIVE_LLM_MONTHLY_TOKEN_LIMIT", "invalid")
	if _, _, err := gateway(); err == nil {
		t.Fatal("must honor gateway budget configuration")
	}
}
