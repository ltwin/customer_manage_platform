package store_test

import (
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// rollbackCharacterUndoHold undoes 0088, 0087 and then 0086.
func rollbackCharacterUndoHold(t *testing.T, url string) {
	t.Helper()
	rollbackPoseAssets(t, url)
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-character-undo-hold", err)
	}
}

func TestCreativeCharacterUndoHoldMigration(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackCharacterUndoHold(t, url)

	const insertUndoHold = `INSERT INTO creative_revision_holds(id,account_id,content_revision_id,reason,expires_at)
VALUES('cchd_test_undo','acct','ccrv_test_undo','undo',clock_timestamp()+interval '30 days')`
	if _, err := db.Exec(insertUndoHold); err == nil {
		t.Fatal("undo revision hold accepted before the migration")
	}
	if err := store.MigrateUp(url); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(insertUndoHold); err != nil {
		t.Fatal(err)
	}
	rollbackPoseAssets(t, url)
	if err := store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "character undo revision holds exist") {
		t.Fatalf("lossy rollback accepted: %v", err)
	}
}
