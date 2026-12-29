package creativelibrary_test

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestAssemblySearchDiscoverDetailAndHashLookup(t *testing.T) {
	db, a, _ := setup(t)
	ctx := t.Context()
	if _, err := db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at) VALUES
 ('lib-asm-thumb',$1,'local','lib-asm-thumb','v1','sha256-'||repeat('1',64),100,'image/png',256,256,'ready',clock_timestamp()),
 ('lib-asm-glb',$1,'local','lib-asm-glb','v1','sha256-'||repeat('2',64),500,'model/gltf-binary',NULL,NULL,'ready',clock_timestamp())`, a.AccountID()); err != nil {
		t.Fatal(err)
	}

	hash1 := "sha256-" + strings.Repeat("a", 64)
	hash2 := "sha256-" + strings.Repeat("b", 64)
	var modelRev creativecontent.Revision
	var asm1, asm2 creativelibrary.AssetResult
	if err := a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.RequireCreativeCapability(ctx, "manual_write"); err != nil {
			return err
		}
		if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
			return err
		}
		modelPayload := json.RawMessage(`{"format":"glb","name_hint":"灯架","manifest":{"bounds":{"min":[0,0,0],"max":[0.4,1.5,0.4]},"triangles":20,"slots":[{"id":"brass"}],"parts":[],"anchors":[]},"generator":{"language":"three_js","mount":"floor","code":"secret_source_code","params_schema":{},"params":{}}}`)
		var err error
		modelRev, err = creativecontent.WriteModelAndRetain(ctx, tx, creativecontent.Draft{
			Kind: "model", Payload: creativecontent.Payload{Model: modelPayload},
		}, "", []creativecontent.ObjectBinding{
			{Role: "original", BlobID: "lib-asm-glb"},
			{Role: "thumbnail", BlobID: "lib-asm-thumb"},
		}, func(r creativecontent.Revision) error {
			_, err := creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "灯架模型"})
			return err
		})
		if err != nil {
			return err
		}

		// Assembly 1: references both a live model and a missing/unusable model + a light.
		payload1 := json.RawMessage(`{
			"mount":"floor",
			"bounds":{"min":[-0.5,0,-0.5],"max":[0.5,1.6,0.5]},
			"content_hash":"` + hash1 + `",
			"objects":[
				{"local_id":"o_0","parent_local_id":null,"kind":"model_instance","name":"灯架","order":0,"transform":{"position":[0,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"model":{"content_revision_id":"` + modelRev.ID + `"}},
				{"local_id":"o_1","parent_local_id":null,"kind":"model_instance","name":"缺失部件","order":1,"transform":{"position":[0.2,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"model":{"content_revision_id":"ccrv_missing_model"}},
				{"local_id":"o_2","parent_local_id":"o_0","kind":"light","name":"主灯","order":0,"transform":{"position":[0,1.5,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"light":{"type":"point","color":"#ffffff","intensity":40}}
			]
		}`)
		_, err = creativecontent.WriteAssemblyAndRetain(ctx, tx, creativecontent.Draft{
			Kind: creativecontent.AssemblyKind, Payload: creativecontent.Payload{Assembly: payload1},
		}, []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: "lib-asm-thumb"}}, func(r creativecontent.Revision) error {
			if err := creativecontent.HoldAssemblyRefs(ctx, tx, r.ID, []string{modelRev.ID}, nil); err != nil {
				return err
			}
			asm1, err = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "落地灯组合"})
			return err
		})
		if err != nil {
			return err
		}

		// Assembly 2: pure light rig (no custom models).
		payload2 := json.RawMessage(`{
			"mount":"floor",
			"bounds":{"min":[-1,0,-1],"max":[1,2,1]},
			"content_hash":"` + hash2 + `",
			"objects":[
				{"local_id":"o_0","parent_local_id":null,"kind":"light","name":"轮廓光","order":0,"transform":{"position":[0,2,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"light":{"type":"spot","color":"#ffffff","intensity":100}}
			]
		}`)
		_, err = creativecontent.WriteAssemblyAndRetain(ctx, tx, creativecontent.Draft{
			Kind: creativecontent.AssemblyKind, Payload: creativecontent.Payload{Assembly: payload2},
		}, []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: "lib-asm-thumb"}}, func(r creativecontent.Revision) error {
			asm2, err = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "纯布光套件"})
			return err
		})
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// 1) SearchAssets list: strips objects, sets Truncated=true, omits assembly_models, sets facets.kinds.assembly.
	page, err := creativelibrary.SearchAssets(ctx, a, creativelibrary.Search{Kind: creativecontent.AssemblyKind, Limit: 10, IncludeFacets: true})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 2 || page.Facets == nil || page.Facets.Kinds[creativecontent.AssemblyKind] != 2 {
		t.Fatalf("unexpected assembly page/facets: items=%d facets=%+v", len(page.Items), page.Facets)
	}
	for _, it := range page.Items {
		if it.Assembly == nil || it.AssemblyModels != nil || it.Content == nil || !it.Content.Truncated {
			t.Fatalf("list item did not crop or omitted brief: %+v", it)
		}
		if strings.Contains(string(it.Content.Payload.Assembly), `"objects"`) {
			t.Fatalf("list item leaked objects: %s", it.Content.Payload.Assembly)
		}
	}

	// 2) DiscoverAssets: outputs assembly brief and NEVER leaks 256x256 thumbnail width/height.
	rawDisc, err := creativelibrary.DiscoverAssets(ctx, a, creativelibrary.Search{Kind: creativecontent.AssemblyKind, Limit: 10}, 16000)
	if err != nil {
		t.Fatal(err)
	}
	var disc struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(rawDisc, &disc); err != nil || len(disc.Items) != 2 {
		t.Fatalf("discover unmarshal: len=%d err=%v", len(disc.Items), err)
	}
	for _, it := range disc.Items {
		if _, leakedW := it["width"]; leakedW {
			t.Fatalf("discover leaked thumbnail width: %v", it)
		}
		if _, leakedH := it["height"]; leakedH {
			t.Fatalf("discover leaked thumbnail height: %v", it)
		}
		if it["assembly"] == nil {
			t.Fatalf("discover missing assembly brief: %v", it)
		}
	}

	// 3) GetAsset single detail: full objects + assembly_models (code stripped + usable:false for missing model).
	detail1, err := creativelibrary.GetAsset(ctx, a, asm1.ID)
	if err != nil {
		t.Fatal(err)
	}
	if detail1.Content == nil || detail1.Content.Truncated || !strings.Contains(string(detail1.Content.Payload.Assembly), `"objects"`) {
		t.Fatalf("detail1 missing full objects: %+v", detail1.Content)
	}
	if detail1.AssemblyModels == nil {
		t.Fatal("detail1 missing assembly_models")
	}
	mods := *detail1.AssemblyModels
	if !mods[modelRev.ID].Usable || strings.Contains(string(mods[modelRev.ID].Generator), "secret_source_code") {
		t.Fatalf("usable model summary invalid or leaked code: %+v", mods[modelRev.ID])
	}
	if mods["ccrv_missing_model"].Usable {
		t.Fatalf("missing model reported usable: %+v", mods["ccrv_missing_model"])
	}

	// Pure-light assembly detail still emits an explicit empty assembly_models map ({}).
	detail2, err := creativelibrary.GetAsset(ctx, a, asm2.ID)
	if err != nil {
		t.Fatal(err)
	}
	raw2, err := json.Marshal(detail2)
	if err != nil || !strings.Contains(string(raw2), `"assembly_models":{}`) {
		t.Fatalf("pure-light detail2 should serialize empty assembly_models map: %s err=%v", raw2, err)
	}

	// 4) FindAssemblyAssetsInTx returns matching live revisions and ignores trashed assets.
	if _, err := db.Exec(`UPDATE creative_assets SET deleted_at=clock_timestamp() WHERE id=$1`, asm2.ID); err != nil {
		t.Fatal(err)
	}
	err = a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		hits1, err := creativelibrary.FindAssemblyAssetsInTx(ctx, tx, hash1)
		if err != nil {
			return err
		}
		if !slices.Equal(hits1, []string{asm1.ContentRevisionID}) {
			t.Fatalf("FindAssemblyAssetsInTx(hash1) = %v, want [%s]", hits1, asm1.ContentRevisionID)
		}
		hits2, err := creativelibrary.FindAssemblyAssetsInTx(ctx, tx, hash2)
		if err != nil {
			return err
		}
		if len(hits2) != 0 {
			t.Fatalf("trashed assembly matched FindAssemblyAssetsInTx: %v", hits2)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
