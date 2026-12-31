package store_test

import (
	"database/sql"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func rollbackAssemblyAssets(t *testing.T, url string) {
	t.Helper()
	rollbackSceneShots(t, url)
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-assembly-assets", err)
	}
}

func TestCreativeAssemblyAssetsMigration(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackAssemblyAssets(t, url)
	for _, table := range []string{"creative_contents", "creative_assets"} {
		if err := insertPoseMigrationKind(db, table, "assembly", "before"); err == nil || !strings.Contains(err.Error(), table+"_kind_check") {
			t.Fatalf("%s accepted assembly before 0108: %v", table, err)
		}
	}
	if _, err := db.Exec(`INSERT INTO creative_contents(id,account_id,kind,created_by_kind) VALUES
		('ccnt_h0','acct','model','photographer'),
		('ccnt_m0','acct','model','photographer');
		INSERT INTO creative_content_revisions(id,account_id,content_id,sequence,schema_version,payload,rights_declaration_id) VALUES
		('ccrv_h0','acct','ccnt_h0',1,1,'{}','rights'),
		('ccrv_m0','acct','ccnt_m0',1,1,'{}','rights')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO creative_content_revision_refs(account_id,holder_revision_id,content_revision_id,role)
		VALUES('acct','ccrv_h0','ccrv_m0','assembly_model')`); err == nil || !strings.Contains(err.Error(), "creative_content_revision_refs_role_check") {
		t.Fatalf("refs accepted assembly_model before 0108: %v", err)
	}

	if err := store.MigrateUp(url); err != nil {
		t.Fatal(err)
	}
	if err := insertPoseMigrationKind(db, "creative_contents", "assembly", "ok"); err != nil {
		t.Fatalf("0108 rejected assembly content: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO creative_content_revisions(id,account_id,content_id,sequence,schema_version,payload,rights_declaration_id)
		VALUES('ccrv_assembly-ok','acct','ccnt_assembly-ok',1,1,'{}','rights')`); err != nil {
		t.Fatal(err)
	}
	if err := insertPoseMigrationKind(db, "creative_assets", "assembly", "ok"); err != nil {
		t.Fatalf("0108 rejected assembly asset: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO creative_content_revision_refs(account_id,holder_revision_id,content_revision_id,role)
		VALUES('acct','ccrv_assembly-ok','ccrv_m0','assembly_model')`); err != nil {
		t.Fatalf("0108 rejected assembly_model ref: %v", err)
	}
	// Cross-account isolation still holds for assembly_model refs.
	if _, err := db.Exec(`INSERT INTO creative_content_revision_refs(account_id,holder_revision_id,content_revision_id,role)
		VALUES('other','ccrv_assembly-ok','ccrv_m0','assembly_model')`); err == nil {
		t.Fatal("cross-account assembly_model ref accepted")
	}

	// Each blocking table alone refuses rollback.
	cases := []struct {
		name  string
		setup func(t *testing.T, db *sql.DB)
		clear string
		check string
	}{
		{
			name: "creative_contents",
			setup: func(t *testing.T, db *sql.DB) {
				t.Helper()
				if err := insertPoseMigrationKind(db, "creative_contents", "assembly", "held"); err != nil {
					t.Fatal(err)
				}
			},
			clear: `DELETE FROM creative_contents WHERE kind='assembly'`,
			check: `SELECT count(*) FROM creative_contents WHERE kind='assembly'`,
		},
		{
			name: "creative_assets",
			setup: func(t *testing.T, db *sql.DB) {
				t.Helper()
				if err := insertPoseMigrationKind(db, "creative_assets", "assembly", "held"); err != nil {
					t.Fatal(err)
				}
			},
			clear: `DELETE FROM creative_assets WHERE kind='assembly'`,
			check: `SELECT count(*) FROM creative_assets WHERE kind='assembly'`,
		},
		{
			name: "creative_content_revision_refs",
			setup: func(t *testing.T, db *sql.DB) {
				t.Helper()
				if _, err := db.Exec(`INSERT INTO creative_contents(id,account_id,kind,created_by_kind) VALUES
					('ccnt_h1','acct','model','photographer'),
					('ccnt_m1','acct','model','photographer');
					INSERT INTO creative_content_revisions(id,account_id,content_id,sequence,schema_version,payload,rights_declaration_id) VALUES
					('ccrv_h1','acct','ccnt_h1',1,1,'{}','rights'),
					('ccrv_m1','acct','ccnt_m1',1,1,'{}','rights');
					INSERT INTO creative_content_revision_refs(account_id,holder_revision_id,content_revision_id,role)
					VALUES('acct','ccrv_h1','ccrv_m1','assembly_model')`); err != nil {
					t.Fatal(err)
				}
			},
			clear: `DELETE FROM creative_content_revision_refs WHERE role='assembly_model'`,
			check: `SELECT count(*) FROM creative_content_revision_refs WHERE role='assembly_model'`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			url, db := openMaterialTextures(t)
			for _, table := range []string{"creative_contents", "creative_assets"} {
				if err := insertPoseMigrationKind(db, table, "pose", "existing"); err != nil {
					t.Fatal(err)
				}
			}
			tc.setup(t, db)
			rollbackSceneShots(t, url)
			if err := store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "assembly content, assets or references exist") {
				t.Fatalf("lossy rollback accepted: %v", err)
			}
			var count int
			if err := db.QueryRow(tc.check).Scan(&count); err != nil || count != 1 {
				t.Fatalf("failed rollback changed assembly data: %d, %v", count, err)
			}
			if _, err := db.Exec("UPDATE schema_migrations SET version=108,dirty=false"); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(tc.clear); err != nil {
				t.Fatal(err)
			}
			if err := store.MigrateDownOneForTest(url); err != nil {
				t.Fatalf("clean rollback failed: %v", err)
			}
			for _, table := range []string{"creative_contents", "creative_assets"} {
				if err := db.QueryRow("SELECT count(*) FROM " + table + " WHERE kind='pose'").Scan(&count); err != nil || count != 1 {
					t.Fatalf("%s lost pose row after rollback: %d, %v", table, count, err)
				}
				if err := insertPoseMigrationKind(db, table, "assembly", "after"); err == nil || !strings.Contains(err.Error(), table+"_kind_check") {
					t.Fatalf("%s still allows assembly after rollback: %v", table, err)
				}
			}
		})
	}
}
