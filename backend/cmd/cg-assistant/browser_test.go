//go:build cgprototype

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/signal"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	gw "github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store/storetest"
)

// Only compiled into the test executable. Playwright drives this boundary over
// stdio. The actual catalog, consent, gateway, agent, skill store, queue,
// message/event API and editor are all used. No network model is registered.
type testModelIO struct {
	mu    sync.Mutex
	input *json.Decoder
}

type localProvider struct {
	key gw.ProviderKey
	*testModelIO
}

func (p *localProvider) Key() gw.ProviderKey { return p.key }
func (p *localProvider) Invoke(ctx context.Context, r gw.ProviderRequest) (gw.Result, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	var messages []string
	images := 0
	for _, m := range r.Chat.Messages {
		for _, b := range m.Blocks {
			if b.Image != nil {
				reader, err := b.Image.Open(ctx)
				if err != nil {
					return gw.Result{}, err
				}
				n, err := io.Copy(io.Discard, reader)
				if closeErr := reader.Close(); closeErr != nil {
					return gw.Result{}, closeErr
				}
				if err != nil || n != b.Image.ByteSize {
					return gw.Result{}, fmt.Errorf("incomplete test image")
				}
				images++
			}
			if b.Text != "" {
				messages = append(messages, b.Text)
			}
		}
	}
	var tools []string
	var previewSchema json.RawMessage
	for _, tool := range r.Chat.Tools {
		tools = append(tools, tool.Name)
		if tool.Name == "view_artwork" {
			previewSchema = tool.InputSchema
		}
	}
	buf, err := json.Marshal(map[string]any{"tools": tools, "previewSchema": previewSchema, "messages": messages, "images": images,
		"model": r.Model.ModelKey, "vendor": r.Model.VendorKey, "protocol": p.Key(), "effort": r.Chat.ReasoningEffort})
	if err != nil {
		return gw.Result{}, err
	}
	fmt.Println("CG_TEST_REQUEST " + string(buf))
	var out struct {
		Calls []struct {
			Name string          `json:"name"`
			Args json.RawMessage `json:"args"`
		} `json:"calls"`
		Text    string `json:"text"`
		Unknown bool   `json:"unknown"`
		Deny    bool   `json:"deny"`
	}
	if err := p.input.Decode(&out); err != nil {
		return gw.Result{}, err
	}
	if out.Unknown {
		return gw.Result{}, &gw.ProviderError{Outcome: gw.OutcomeUnknown, Class: "transport", Detail: "test response unavailable"}
	}
	if out.Deny {
		return gw.Result{}, &gw.ProviderError{Outcome: gw.OutcomeRejected, StatusCode: 401, Class: "unauthorized"}
	}
	in, cached, output := int64(120), int64(0), int64(40)
	res := gw.Result{Text: out.Text, Model: r.Snapshot.RequestModelID, ProviderRequestID: uuid.NewString(), FinishReason: gw.FinishStop,
		Usage: gw.UsageEvidence{InputTotalTokens: &in, InputCachedTokens: &cached, OutputTokens: &output}}
	for i, c := range out.Calls {
		res.FinishReason = gw.FinishToolCalls
		res.ToolCalls = append(res.ToolCalls, gw.ToolCall{ID: uuid.NewString(), Name: c.Name, Arguments: c.Args, Index: i})
	}
	return res, nil
}

func TestMain(m *testing.M) { storetest.Main(m, store.MigrateUp) }

func browserGateway(t *testing.T) (*gw.Service, *gw.Catalog) {
	t.Helper()
	// Never resolve a real provider key, even on a configured workstation.
	resolve := func(string) (string, bool) { return "local-test", true }
	catalog, err := gw.DefaultCatalog(resolve)
	if err != nil {
		t.Fatal(err)
	}
	io := &testModelIO{input: json.NewDecoder(os.Stdin)}
	providers := make(map[gw.ProviderKey]gw.Provider)
	for _, key := range []gw.ProviderKey{gw.ProviderOpenAICompatible, gw.ProviderOpenAIResponses, gw.ProviderAnthropicMessage, gw.ProviderGoogleGemini} {
		providers[key] = &localProvider{key, io}
	}
	llm, err := gw.New(gw.Config{
		Catalog: catalog, Providers: providers, Credential: resolve,
		// Single-attempt editor tests need to expose an unknown outcome.
		// The routing suite exercises coordinated failover without wall-clock delays.
		ChatRetry:     os.Getenv("CG_TEST_ROUTING") == "1",
		RetryWait:     func(ctx context.Context, _ time.Duration) error { return ctx.Err() },
		DefaultBudget: gw.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 5_000_000},
	})
	if err != nil {
		t.Fatal(err)
	}
	return llm, catalog
}

func TestEditorForBrowser(t *testing.T) {
	socket := os.Getenv("CG_TEST_SOCKET")
	if socket == "" {
		t.Skip("started only by the isolated editor E2E")
	}
	ctx, cancel := signal.NotifyContext(t.Context(), os.Interrupt)
	defer cancel()
	llm, models := browserGateway(t)
	if err := serve(ctx, socket, storetest.NewURL(t), llm, models); err != nil {
		t.Fatal(err)
	}
}
