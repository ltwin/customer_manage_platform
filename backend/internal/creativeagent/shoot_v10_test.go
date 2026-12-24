//go:build shootdemo

package creativeagent

import (
	"math"
	"testing"
	"time"

	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

// Recreate the month that refused a new run before the first model call.
// Queue real runs in disposable databases but never start the dispatch workers.
func TestShootDemoV10RunAdmission(t *testing.T) {
	for _, key := range []string{testModelKey, "gpt-6.3-astra"} {
		t.Run(key, func(t *testing.T) {
			f := setup(t)
			ctx := t.Context()
			period := time.Now().UTC()
			period = time.Date(period.Year(), period.Month(), 1, 0, 0, 0, 0, time.UTC)
			_, err := f.db.Exec(`INSERT INTO llm_budgets
				(account_id,period_start,currency,limit_micros,token_limit,spent_micros,used_tokens,reserved_micros,reserved_tokens)
				VALUES ('agent-a',$1,'USD',500000,5000000,190465,4434629,11,17),
				       ('agent-b',$1,'USD',500000,5000000,0,0,0,0)`, period)
			if err != nil {
				t.Fatal(err)
			}
			cred := func(k string) (string, bool) { return "test", k == "DEEPSEEK_API_KEY" || k == "AICODEWITH_API_KEY" }
			base, err := llmgateway.DefaultCatalog(cred)
			if err != nil {
				t.Fatal(err)
			}
			opts := llmgateway.Options{Catalog: base, Credential: cred}
			for range 2 {
				opts.Catalog = base
				if err = llmgateway.ConfigureShootV10(ctx, f.alice, &opts); err != nil {
					t.Fatal(err)
				}
			}
			var cost, tokens, spent, used, hold, heldTokens, revision int64
			err = f.alice.QueryRow(ctx, "llm_budgets", "limit_micros,token_limit,spent_micros,used_tokens,reserved_micros,reserved_tokens,revision", "period_start=$2", period).Scan(&cost, &tokens, &spent, &used, &hold, &heldTokens, &revision)
			if err != nil {
				t.Fatal(err)
			}
			if cost != math.MaxInt64 || tokens != math.MaxInt64 || spent != 190465 || used != 4434629 || hold != 11 || heldTokens != 17 || revision != 2 {
				t.Fatal("expected only the two demo ceilings to change once")
			}
			err = f.bob.QueryRow(ctx, "llm_budgets", "limit_micros,token_limit", "period_start=$2", period).Scan(&cost, &tokens)
			if err != nil || cost != 500000 || tokens != 5000000 {
				t.Fatal("changed another account", err)
			}
			model, err := opts.Catalog.Model(key)
			if err != nil || !model.Capability.ToolCalling || !model.Capability.ImageInput || len(opts.Catalog.List()) != 2 {
				t.Fatal("missing model capabilities", err)
			}
			if key == "gpt-6.3-astra" && (model.VendorKey != "aicodewith" || model.RequestModelID != key || model.ReasoningEffort != "medium") {
				t.Fatal("incorrect Astra deployment")
			}
			gateway, err := llmgateway.Build(opts)
			if err != nil {
				t.Fatal(err)
			}
			f.service, err = NewService(gateway, opts.Catalog, f.skills)
			if err != nil {
				t.Fatal(err)
			}
			f.queue()
			c := f.conversation(f.alice, f.canvasID)
			f.consent(f.alice, c.ID)
			_, err = f.service.CreateRun(ctx, f.alice, command(t, map[string]any{
				"conversation_id": c.ID, "model_key": key,
				"instruction": map[string]any{"schema_version": instructionSchemaVersion, "instruction_segments": []InstructionSegment{{Type: "text", Text: "讨论光影"}}},
			}))
			if err != nil {
				t.Fatal(err)
			}
			if count, tokens := f.holds(); count != 1 || tokens < 1 {
				t.Fatalf("expected one real reservation, got %d holding %d tokens", count, tokens)
			}
		})
	}
}
