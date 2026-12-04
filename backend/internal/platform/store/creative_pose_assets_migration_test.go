package store_test

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// rollbackPoseAssets undoes 0088 and then 0087.
func rollbackPoseAssets(t *testing.T, url string) {
	t.Helper()
	rollbackSceneSolvePose(t, url)
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-pose-assets", err)
	}
}

func TestCreativePoseAssetsMigration(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackPoseAssets(t, url)
	for _, table := range []string{"creative_contents", "creative_assets"} {
		if err := insertPoseMigrationKind(db, table, "pose", "before"); err == nil || !strings.Contains(err.Error(), table+"_kind_check") {
			t.Fatalf("%s accepted pose before 0087: %v", table, err)
		}
	}
	if err := store.MigrateUp(url); err != nil {
		t.Fatal(err)
	}
	for _, heldTable := range []string{"creative_contents", "creative_assets"} {
		t.Run(heldTable, func(t *testing.T) {
			url, db := openMaterialTextures(t)
			for _, table := range []string{"creative_contents", "creative_assets"} {
				for _, kind := range []string{"material", "character"} {
					if err := insertPoseMigrationKind(db, table, kind, "existing"); err != nil {
						t.Fatal(err)
					}
				}
			}
			if err := insertPoseMigrationKind(db, heldTable, "pose", "held"); err != nil {
				t.Fatal("0087 rejected pose", err)
			}
			rollbackSceneSolvePose(t, url)
			if err := store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "pose content or assets exist") {
				t.Fatalf("lossy rollback accepted: %v", err)
			}
			var count int
			if err := db.QueryRow("SELECT count(*) FROM " + heldTable + " WHERE kind='pose'").Scan(&count); err != nil || count != 1 {
				t.Fatalf("failed rollback changed pose data: %d, %v", count, err)
			}
			// The PostgreSQL migration rolled back atomically. A migration tool
			// would force the verified version before retrying a dirty database.
			if _, err := db.Exec("UPDATE schema_migrations SET version=87,dirty=false"); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("DELETE FROM " + heldTable + " WHERE kind='pose'"); err != nil {
				t.Fatal(err)
			}
			if err := store.MigrateDownOneForTest(url); err != nil {
				t.Fatal("rollback creative-pose-assets", err)
			}
			for _, table := range []string{"creative_contents", "creative_assets"} {
				if err := db.QueryRow("SELECT count(*) FROM " + table + " WHERE kind IN ('material','character')").Scan(&count); err != nil || count != 2 {
					t.Fatalf("%s lost existing assets after rollback: %d, %v", table, count, err)
				}
				kinds := []string{"text", "link", "image", "video", "audio", "model", "material", "character"}
				if table == "creative_contents" {
					kinds = append(kinds, "scene")
				}
				for _, kind := range kinds {
					if err := insertPoseMigrationKind(db, table, kind, "after"); err != nil {
						t.Fatalf("%s rejected %s after rollback: %v", table, kind, err)
					}
				}
				if err := insertPoseMigrationKind(db, table, "pose", "after"); err == nil || !strings.Contains(err.Error(), table+"_kind_check") {
					t.Fatalf("%s still allows pose after rollback: %v", table, err)
				}
			}
		})
	}
}

func insertPoseMigrationKind(db *sql.DB, table, kind, suffix string) error {
	id := kind + "-" + suffix
	if table == "creative_contents" {
		_, err := db.Exec("INSERT INTO creative_contents(id,account_id,kind,created_by_kind) VALUES($1,'acct',$2,'photographer')", "ccnt_"+id, kind)
		return err
	}
	_, err := db.Exec(`INSERT INTO creative_assets(id,account_id,kind,title,normalized_title,content_id,content_revision_id)
VALUES($1,'acct',$2,'测试','测试',$3,$4)`, "ccas_"+id, kind, "ccnt_"+id, "ccrv_"+id)
	return err
}
