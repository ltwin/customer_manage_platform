package store_test

import (
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func rollbackSceneShots(t *testing.T, url string) {
	t.Helper()
	if err := store.MigrateDownOneForTest(url); err != nil {
		t.Fatal("rollback scene shots", err)
	}
}
func TestSceneShotsUpgradeAndDowngrade(t *testing.T) {
	url, db := openMaterialTextures(t)
	rollbackSceneShots(t, url)
	if _, err := db.Exec(`INSERT INTO creative_documents(id,account_id,type_key,title,content_revision_id,revision)
 VALUES ('cwdoc_fixture','acct','scene','旧现场','ccrv_source',7)`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := store.MigrateUp(url); err != nil {
			t.Fatal(err)
		}
	}
	var rev, catalog, n int
	if err := db.QueryRow(`SELECT revision,shot_catalog_revision,(SELECT count(*) FROM creative_scene_shots)
 FROM creative_documents WHERE id='cwdoc_fixture'`).Scan(&rev, &catalog, &n); err != nil || rev != 7 || catalog != 1 || n != 0 {
		t.Fatalf("upgrade touched existing world %d %d %d %v", rev, catalog, n, err)
	}
	if _, err := db.Exec(`INSERT INTO creative_scene_shots(account_id,document_id,shot_id,title,position,source_id,source_revision,revision,content_revision_id,unit_revs,framing,archived)
 VALUES ('acct','cwdoc_fixture','cshot_00000000-0000-4000-8000-000000000002','保留',1,'main',7,1,'ccrv_source','{}','{}',true)`); err != nil {
		t.Fatal(err)
	}
	if err := store.MigrateDownOneForTest(url); err == nil || !strings.Contains(err.Error(), "Cannot drop retained scene shots") {
		t.Fatalf("unsafe drop %v", err)
	}
	if err := db.QueryRow("SELECT count(*) FROM creative_scene_shots WHERE archived").Scan(&n); err != nil || n != 1 {
		t.Fatal("rollback destroyed archived shot", err, n)
	}
}
