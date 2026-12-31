package store_test

import (
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func rollbackImageCollaboration(t *testing.T, url string) {
	t.Helper()
	for _, label := range []string{"scene-shots", "creative-assembly-assets", "creative-image-paint-trials", "layered-library", "creative-image-materials", "creative-image-selection", "creative-image-action-effects", "creative-image-event-delivery", "creative-image-preview-requests", "creative-image-paint-sources", "creative-image-jobs", "creative-image-agent-reads", "creative-image-resolutions", "creative-image-action-dependencies", "creative-image-run-decisions", "creative-image-evidence", "creative-image-actions", "creative-image-edit-inputs"} {
		if err := store.MigrateDownOneForTest(url); err != nil {
			t.Fatalf("rollback %s: %v", label, err)
		}
	}
}

func TestMaterialDirectoryRollback(t *testing.T) {
	t.Run("empty and reapply", func(t *testing.T) {
		url, db := openMaterialTextures(t)
		rollbackAssemblyAssets(t, url)
		if err := store.MigrateDownOneForTest(url); err != nil {
			t.Fatal("rollback creative-image-paint-trials", err)
		}
		if err := store.MigrateDownOneForTest(url); err != nil {
			t.Fatal("rollback layered-library", err)
		}
		if err := store.MigrateDownOneForTest(url); err != nil {
			t.Fatal(err)
		}
		var dropped bool
		if err := db.QueryRow("SELECT to_regclass('creative_image_material_sets') IS NULL").Scan(&dropped); err != nil || !dropped {
			t.Fatal("table still exists", err)
		}
		if err := store.MigrateUp(url); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("SELECT material_read FROM creative_image_agent_reads LIMIT 0"); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("never discard empty historical directory", func(t *testing.T) {
		url, db := openMaterialTextures(t)
		rollbackAssemblyAssets(t, url)
		if err := store.MigrateDownOneForTest(url); err != nil {
			t.Fatal("rollback creative-image-paint-trials", err)
		}
		if err := store.MigrateDownOneForTest(url); err != nil {
			t.Fatal("rollback layered-library", err)
		}
		if _, err := db.Exec(`INSERT INTO creative_image_material_sets(account_id,document_id,root_id,version,body,byte_size) VALUES ('test','test',gen_random_uuid(),1,'{}',2)`); err != nil {
			t.Fatal(err)
		}
		if err := store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "Image material revisions are still in use") {
			t.Fatal("unsafe rollback", err)
		}
		var kept int
		if err := db.QueryRow("SELECT count(*) FROM creative_image_material_sets").Scan(&kept); err != nil || kept != 1 {
			t.Fatal("lost historical data", err)
		}
	})
}

func TestImageDocumentMigrationRollback(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackImageCollaboration(t, url)
	rollbackCreativeHDRI(t, url)
	var clean bool
	if err := db.QueryRow(`SELECT to_regclass('creative_image_evidence') IS NULL
        AND to_regclass('creative_image_actions') IS NULL
	    AND to_regclass('creative_image_collaboration_events') IS NULL
	    AND to_regclass('creative_image_edit_inputs') IS NULL
	    AND to_regclass('creative_image_document_manifests') IS NOT NULL`).Scan(&clean); err != nil || !clean {
		t.Fatalf("incorrect image rollback boundary: %v", err)
	}
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal(err)
	}
	if err := store.MigrateUp(url); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, seed string }{
		{"content", "INSERT INTO creative_contents(id,account_id,kind,created_by_kind) VALUES('c','a','layered_image','system')"},
		{"tile", `INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,sha256,byte_size,mime)
		    VALUES('b','a','local','test','sha256-'||repeat('0',64),30,'application/octet-stream');
		    INSERT INTO creative_image_tiles(account_id,id,blob_id,tile_hash,pixel_format,width,height,state,staged_expires_at)
		    VALUES('a','t','b',repeat('0',64),'r8',1,1,'verifying',now())`},
		{"unfinished upload", `INSERT INTO creative_image_tile_uploads
		    (account_id,id,document_id,operation_id,item_index,tile_hash,pixel_format,width,height,declared_size,reserved_bytes,state,staging_key,expires_at)
		    VALUES('a','u','d',gen_random_uuid(),0,repeat('0',64),'r8',1,1,30,30,'created','staging',now())`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, seeded := openMaterialTextures(t)
			rollbackImageCollaboration(t, u)
			rollbackCreativeHDRI(t, u)
			if _, err := seeded.Exec(tc.seed); err != nil {
				t.Fatal(err)
			}
			if err := store.MigrateDownOneForTest(u); err == nil || !strings.Contains(err.Error(), "while image data exists") {
				t.Fatalf("lossy rollback: %v", err)
			}
		})
	}
	var present bool
	if err := db.QueryRow("SELECT to_regclass('creative_image_document_manifests') IS NOT NULL").Scan(&present); err != nil || !present {
		t.Fatalf("missing revision holders after re-up: %v", err)
	}
}

func TestLayeredLibraryRollbackProtectsTrash(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackAssemblyAssets(t, url)
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback creative-image-paint-trials", err)
	}
	_, err := db.Exec(`INSERT INTO creative_assets(id,account_id,kind,title,normalized_title,content_id,content_revision_id,deleted_at,purge_after)
 VALUES ('asset-layered','acct','layered_image','光效','光效','ccnt_layered','ccrv_layered',now(),now()+interval '30 days')`)
	if err != nil {
		t.Fatal(err)
	}
	if err = store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "layered image assets exist") {
		t.Fatalf("lossy rollback: %v", err)
	}
}
