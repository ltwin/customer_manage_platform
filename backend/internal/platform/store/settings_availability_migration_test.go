package store_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestSettingsAvailabilityMigrationBackfillsExistingRowsAndRollsBack(t *testing.T) {
	url := startPostgres(t)
	if err := store.MigrateStepsForTest(url, 13); err != nil {
		t.Fatalf("migrate pre-availability schema: %v", err)
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatalf("open pre-availability database: %v", err)
	}
	ctx := context.Background()
	if _, err := db.ExecContext(ctx, `INSERT INTO accounts (id, password_hash) VALUES ('availability-legacy', 'hash')`); err != nil {
		t.Fatalf("insert legacy account: %v", err)
	}
	if _, err := db.ExecContext(ctx, `INSERT INTO settings (account_id, timezone) VALUES ('availability-legacy', 'Asia/Tokyo')`); err != nil {
		t.Fatalf("insert legacy settings: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close pre-availability database: %v", err)
	}

	if err := store.MigrateUp(url); err != nil {
		t.Fatalf("migrate availability schema: %v", err)
	}
	db, err = sql.Open("pgx", url)
	if err != nil {
		t.Fatalf("reopen migrated database: %v", err)
	}
	var raw []byte
	if err := db.QueryRowContext(ctx, `SELECT availability FROM settings WHERE account_id = 'availability-legacy'`).Scan(&raw); err != nil {
		t.Fatalf("read backfilled availability: %v", err)
	}
	var value struct {
		Weekly            map[string]any `json:"weekly"`
		MinOpeningMinutes int            `json:"min_opening_minutes"`
		TurnaroundMinutes int            `json:"turnaround_minutes"`
	}
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatalf("decode backfilled availability: %v", err)
	}
	if len(value.Weekly) != 7 || value.MinOpeningMinutes != 120 || value.TurnaroundMinutes != 60 {
		t.Fatalf("backfilled availability = %s", raw)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close before down migration: %v", err)
	}
	for index, label := range []string{
		"scene-shots", "creative-assembly-assets", "creative-image-paint-trials", "layered-library", "creative-image-materials", "creative-image-selection", "creative-image-action-effects", "creative-image-event-delivery", "creative-image-preview-requests", "creative-image-paint-sources", "creative-image-jobs", "creative-image-agent-reads", "creative-image-resolutions", "creative-image-action-dependencies", "creative-image-run-decisions", "creative-image-evidence", "creative-image-actions", "creative-image-edit-inputs",
		"creative-hdri", "creative-image-document", "creative-scene-jobs-tool-task-terminal-trigger", "creative-scene-solve-pose-job", "creative-pose-assets", "creative-character-undo-hold", "creative-agent-tool-tasks", "creative-graph-identity-created-at", "creative-egress-account-consent", "creative-character-cards", "creative-material-textures", "external-agent-oauth", "creative-asset-model", "agent-conversation-slots", "creative-scene-threejs-fields", "creative-checkpoint-payload-cap", "creative-scene-jobs", "creative-model-content", "creative-scene-document", "creative-document-foundation", "retire-provider-limits", "generation-billing-optional", "generation-routes", "agent-skill-runtime", "creative-platform-skill-owner", "agent-context-compaction", "asset-digest-lookup", "agent-library-organize", "creative-image-edit", "creative-media-gc", "creative-asset-library", "creative-project-home", "agent-conversation-manage", "chat-failover", "creative-agent-reasoning", "creative-agent-blocks", "creative-staged-uploads", "generation-handoff", "generation-lifecycle", "generation-admission", "generation-media-facts", "execution-continuations", "agent-controls", "agent-checkpoints", "agent-context", "agent-runs", "skill-foundation", "agent-conversations", "llm-gateway",
		"creative-canvas-events",
		"creative-media",
		"creative-canvas-commands",
		"creative-library-organization",
		"creative-text-canvas",
		"creative-foundation",
		"creative-workspace",
		"settings-health-tiers",
		"orders-attribution-snapshot",
		"orders-payment-facts",
		"orders-delivery-due",
		"media-gallery-rights-bindings",
		"plan-list-enrichment",
		"plan-business-feedback",
		"plan-assignment-reminder-digest-intent", "plan-assignment-reminder-temporal", "plan-assignment-reminder-ingestion", "plan-assignment-reminders",
		"share assignments", "share feedbacks", "share anonymous projection", "share generations",
		"security attempt budget", "plan crm", "plan ingestion", "planning media", "shoot planning",
		"account profiles", "settings availability",
	} {
		if err := store.MigrateDownOneForTest(url); err != nil {
			t.Fatalf("%s down migration (step %d): %v", label, index+1, err)
		}
	}
	db, err = sql.Open("pgx", url)
	if err != nil {
		t.Fatalf("reopen after down: %v", err)
	}
	defer func() { _ = db.Close() }()
	var columnCount int
	if err := db.QueryRowContext(ctx, `
		SELECT count(*) FROM information_schema.columns
		WHERE table_schema = 'public' AND table_name = 'settings' AND column_name = 'availability'`).Scan(&columnCount); err != nil {
		t.Fatalf("inspect down migration: %v", err)
	}
	if columnCount != 0 {
		t.Fatalf("availability column remains after down migration")
	}
}
