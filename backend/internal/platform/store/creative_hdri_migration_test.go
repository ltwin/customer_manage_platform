package store_test

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// rollbackCreativeHDRI undoes 0091; helpers for older migrations
// call it first.
func rollbackCreativeHDRI(t *testing.T, url string) {
	t.Helper()
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-hdri", err)
	}
}

var hdriKindChecks = []struct{ table, constraint string }{
	{"creative_contents", "creative_contents_kind_check"},
	{"creative_assets", "creative_assets_kind_check"},
	{"creative_uploads", "creative_uploads_declared_kind_check"},
	{"creative_upload_candidates", "creative_upload_candidates_declared_kind_check"},
}

// allowsHDRI reports, for each of the four kind checks, whether it lists
// 'hdri', and whether uploads carry declared_input_space.
func hdriSchema(t *testing.T, db *sql.DB) (checks map[string]bool, column bool) {
	t.Helper()
	checks = map[string]bool{}
	for _, c := range hdriKindChecks {
		var def string
		if err := db.QueryRow(`SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname=$1 AND conrelid=$2::regclass`, c.constraint, c.table).Scan(&def); err != nil {
			t.Fatal(c.constraint, err)
		}
		checks[c.constraint] = strings.Contains(def, "'hdri'")
	}
	if err := db.QueryRow(`SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='creative_uploads' AND column_name='declared_input_space')`).Scan(&column); err != nil {
		t.Fatal(err)
	}
	return checks, column
}

func TestCreativeHDRIMigration(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackImageCollaboration(t, url)
	checks, column := hdriSchema(t, db)
	for name, ok := range checks {
		if !ok {
			t.Fatalf("%s does not allow hdri after 0091", name)
		}
	}
	if !column {
		t.Fatal("creative_uploads lacks declared_input_space after 0091")
	}
	for _, table := range []string{"creative_contents", "creative_assets"} {
		if err := insertPoseMigrationKind(db, table, "hdri", "up"); err != nil {
			t.Fatalf("%s rejected hdri: %v", table, err)
		}
	}
	if err := store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "hdri content, assets or uploads exist") {
		t.Fatalf("lossy rollback accepted: %v", err)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM creative_contents WHERE kind='hdri'").Scan(&count); err != nil || count != 1 {
		t.Fatalf("failed rollback changed hdri data: %d, %v", count, err)
	}
	// The PostgreSQL migration rolled back atomically. A migration tool
	// would force the verified version before retrying a dirty database.
	if _, err := db.Exec("UPDATE schema_migrations SET version=91,dirty=false"); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"creative_assets", "creative_contents"} {
		if _, err := db.Exec("DELETE FROM " + table + " WHERE kind='hdri'"); err != nil {
			t.Fatal(err)
		}
	}
	rollbackCreativeHDRI(t, url)
	checks, column = hdriSchema(t, db)
	for name, ok := range checks {
		if ok {
			t.Fatalf("%s still allows hdri after rollback", name)
		}
	}
	if column {
		t.Fatal("declared_input_space survived the rollback")
	}
	for _, table := range []string{"creative_contents", "creative_assets"} {
		if err := insertPoseMigrationKind(db, table, "hdri", "after"); err == nil || !strings.Contains(err.Error(), table+"_kind_check") {
			t.Fatalf("%s still allows hdri after rollback: %v", table, err)
		}
	}
	if err := store.MigrateUp(url); err != nil {
		t.Fatal("re-up creative-hdri", err)
	}
}
