package httpapi_test

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestCreativeSceneModelSaveToLibraryHTTP(t *testing.T) {
	ctx := context.Background()
	router, st, tokens, url := newCustomerAPIRouterWithURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`UPDATE accounts SET status='active' WHERE id='` + testAcctID + `'`); err != nil {
		t.Fatal(err)
	}
	token := issueToken(t, tokens, testAcctID)
	scope := st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	typ, _ := creativedocument.Lookup(creativescene.TypeKey)
	var doc creativedocument.Document
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		doc, err = creativedocument.CreateInTx(ctx, tx, typ, "柱廊", nil, creativedocument.Photographer)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	glb, err := os.ReadFile(filepath.Join("..", "..", "creativeglb", "testdata", "basic.glb"))
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := creativeglb.Inspect(glb, creativeglb.DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	post := func(path string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		key := uuid.NewString()
		raw, err := json.Marshal(map[string]any{"operation_id": key, "client_created_at": time.Now().UTC(), "payload": payload})
		if err != nil {
			t.Fatal(err)
		}
		return shootPlanningRequest(t, router, "POST", path, token, key, string(raw))
	}
	want := func(name string, w *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		if w.Code != status || code != "" && documentErrorCode(t, w) != code {
			t.Fatalf("%s: %d %s, want %d %s", name, w.Code, w.Body.String(), status, code)
		}
	}

	// A model instance and a box in one scene.
	code := "export default function build({ THREE }) { return new THREE.Group() }"
	sum := sha256.Sum256([]byte(code))
	generator := map[string]any{"language": "three-module", "contract_version": 1, "lib_version": 1, "code": code,
		"code_sha256": "sha256-" + hex.EncodeToString(sum[:]), "params_schema": map[string]any{}, "params": map[string]any{}, "mount": "floor"}
	id, boxID := "sobj_M00000000000000000001", "sobj_B00000000000000000001"
	object := func(id, kind string, order int, extra map[string]any) map[string]any {
		o := map[string]any{"id": id, "kind": kind, "name": "物件", "parent_id": nil, "order": order,
			"transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
			"visible":   true, "locked": false, "material_slots": map[string]any{}}
		for k, v := range extra {
			o[k] = v
		}
		return o
	}
	w := post("/api/v1/creative/documents/"+doc.ID+"/commands", map[string]any{"expected": map[string]any{"objects": "1"}, "operations": []any{
		map[string]any{"op": "commit_model", "ref": "pillar", "glb_upload_id": stageForHTTP(t, db, scope, "model", manifest), "thumbnail_upload_id": stageForHTTP(t, db, scope, "image", manifest),
			"generator": generator, "manifest": manifest, "name_hint": "立柱"},
		map[string]any{"op": "add_objects", "objects": []any{
			object(id, "model_instance", 1, map[string]any{"model": map[string]any{"ref": "pillar"}}),
			object(boxID, "primitive", 2, map[string]any{"primitive": map[string]any{"builtin": "box@1"}}),
		}},
	}})
	want("commit and place", w, 200, "")
	var receipt struct {
		Models map[string]struct {
			ContentRevisionID string `json:"content_revision_id"`
		} `json:"models"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &receipt); err != nil {
		t.Fatal(err)
	}
	rev := receipt.Models["pillar"].ContentRevisionID
	read := shootPlanningRequest(t, router, "GET", "/api/v1/creative/documents/"+doc.ID, token, "", "")
	var scene struct {
		UnitRevs map[string]string `json:"unit_revs"`
	}
	if err := json.Unmarshal(read.Body.Bytes(), &scene); err != nil {
		t.Fatal(err)
	}
	unitRev := scene.UnitRevs["object:"+id+":content"]

	thumb := stageForHTTP(t, db, scope, "image", manifest)
	save := func(change func(map[string]any)) *httptest.ResponseRecorder {
		t.Helper()
		p := map[string]any{"document_id": doc.ID, "object_id": id, "expected_object_rev": unitRev, "thumbnail_upload_id": thumb, "target": map[string]any{"title": "哥特束柱"}}
		change(p)
		return post("/api/v1/creative/assets/from-scene-model", p)
	}
	keep := func(map[string]any) {}

	stale := save(func(p map[string]any) { p["expected_object_rev"] = "99" })
	want("stale rev", stale, 409, "creative_document_conflict")
	if !strings.Contains(stale.Body.String(), `"unit":"object:`+id+`:content"`) {
		t.Fatalf("conflict details %s", stale.Body.String())
	}
	want("not a model instance", save(func(p map[string]any) {
		p["object_id"], p["expected_object_rev"] = boxID, scene.UnitRevs["object:"+boxID+":content"]
	}), 400, "validation_failed")
	want("missing object", save(func(p map[string]any) { p["object_id"] = "sobj_X00000000000000000001" }), 404, "not_found")
	want("missing group", save(func(p map[string]any) {
		p["target"] = map[string]any{"title": "柱", "group_ids": []string{"cagr_missing"}}
	}), 404, "not_found")
	want("no thumbnail", save(func(p map[string]any) { delete(p, "thumbnail_upload_id") }), 400, "validation_failed")
	want("thumbnail not an image", save(func(p map[string]any) { p["thumbnail_upload_id"] = stageForHTTP(t, db, scope, "model", manifest) }), 400, "validation_failed")
	want("upload unavailable", save(func(p map[string]any) { p["thumbnail_upload_id"] = "ccup_missing" }), 409, "creative_upload_unavailable")

	created := save(keep)
	want("save", created, 201, "")
	var asset struct {
		ID                string `json:"asset_id"`
		ContentRevisionID string `json:"content_revision_id"`
		Reused            bool   `json:"reused"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &asset); err != nil || asset.ContentRevisionID == rev || asset.Reused {
		t.Fatalf("created %s", created.Body.String())
	}
	// The same model and materials again need no thumbnail: the upload was taken.
	again := save(keep)
	want("save again", again, 200, "")
	if !strings.Contains(again.Body.String(), `"reused":true`) || !strings.Contains(again.Body.String(), asset.ID) {
		t.Fatalf("reused %s", again.Body.String())
	}

	// Reading the asset gives the library copy without its code.
	got := shootPlanningRequest(t, router, "GET", "/api/v1/creative/assets/"+asset.ID, token, "", "")
	want("read asset", got, 200, "")
	if body := got.Body.String(); !strings.Contains(body, `"kind":"model"`) || !strings.Contains(body, "code_sha256") || strings.Contains(body, "THREE.Group") ||
		!strings.Contains(body, `"materials":{}`) || !strings.Contains(body, `"source_revision_id":"`+rev+`"`) {
		t.Fatalf("asset read %s", body)
	}
	list := shootPlanningRequest(t, router, "GET", "/api/v1/creative/assets?kind=model", token, "", "")
	want("list models", list, 200, "")
	if !strings.Contains(list.Body.String(), asset.ID) || strings.Contains(list.Body.String(), "THREE.Group") {
		t.Fatalf("asset list %s", list.Body.String())
	}

	if _, err := db.Exec(`UPDATE creative_content_revisions SET payload = payload #- '{model,generator}' WHERE id=$1`, rev); err != nil {
		t.Fatal(err)
	}
	want("staged form", save(keep), 400, "creative_model_unavailable")
	if !strings.Contains(save(keep).Body.String(), `"content_revision_id":"`+rev+`"`) {
		t.Fatalf("creative_model_unavailable missing details.content_revision_id: %s", save(keep).Body.String())
	}
	raw, _ := json.Marshal(map[string]string{"document_id": doc.ID})
	if _, err := creativedocument.Trash(ctx, scope, creativeops.Command{OperationID: uuid.NewString(), CreatedAt: time.Now(), Payload: raw}); err != nil {
		t.Fatal(err)
	}
	want("trashed scene", save(keep), 409, "creative_state_conflict")
}

func TestCreativeSceneAssemblySaveAndDetailHTTP(t *testing.T) {
	ctx := context.Background()
	router, st, tokens, url := newCustomerAPIRouterWithURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`UPDATE accounts SET status='active' WHERE id='` + testAcctID + `'`); err != nil {
		t.Fatal(err)
	}
	token := issueToken(t, tokens, testAcctID)
	scope := st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	typ, _ := creativedocument.Lookup(creativescene.TypeKey)
	var doc creativedocument.Document
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		doc, err = creativedocument.CreateInTx(ctx, tx, typ, "组合测试场景", nil, creativedocument.Photographer)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	glb, err := os.ReadFile(filepath.Join("..", "..", "creativeglb", "testdata", "basic.glb"))
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := creativeglb.Inspect(glb, creativeglb.DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	post := func(path string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		key := uuid.NewString()
		raw, err := json.Marshal(map[string]any{"operation_id": key, "client_created_at": time.Now().UTC(), "payload": payload})
		if err != nil {
			t.Fatal(err)
		}
		return shootPlanningRequest(t, router, "POST", path, token, key, string(raw))
	}
	stage256 := func() string {
		t.Helper()
		u := stageForHTTP(t, db, scope, "image", manifest)
		if _, err := db.Exec(`UPDATE creative_blobs SET width=256,height=256 WHERE id=(SELECT o.blob_id FROM creative_upload_candidates c JOIN creative_content_objects o ON o.account_id=c.account_id AND o.content_revision_id=c.content_revision_id WHERE c.upload_id=$1)`, u); err != nil {
			t.Fatal(err)
		}
		return u
	}

	code := "export default function build({ THREE }) { return new THREE.Group() }"
	sum := sha256.Sum256([]byte(code))
	generator := map[string]any{"language": "three-module", "contract_version": 1, "lib_version": 1, "code": code,
		"code_sha256": "sha256-" + hex.EncodeToString(sum[:]), "params_schema": map[string]any{}, "params": map[string]any{}, "mount": "floor"}
	modID, lightID := "sobj_AsmMod000000000000001", "sobj_AsmLgt000000000000002"
	w := post("/api/v1/creative/documents/"+doc.ID+"/commands", map[string]any{"expected": map[string]any{"objects": "1"}, "operations": []any{
		map[string]any{"op": "commit_model", "ref": "stand", "glb_upload_id": stageForHTTP(t, db, scope, "model", manifest), "thumbnail_upload_id": stageForHTTP(t, db, scope, "image", manifest),
			"generator": generator, "manifest": manifest, "name_hint": "灯柱"},
		map[string]any{"op": "add_objects", "objects": []any{
			map[string]any{"id": modID, "kind": "model_instance", "name": "灯柱", "parent_id": nil, "order": 1, "transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false, "model": map[string]any{"ref": "stand"}},
			map[string]any{"id": lightID, "kind": "light", "name": "灯头", "parent_id": modID, "order": 0, "transform": map[string]any{"position": []float64{0, 1.5, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}, "visible": true, "locked": false, "light": map[string]any{"type": "point", "color": "#ffd8a8", "intensity": 30}},
		}},
	}})
	if w.Code != 200 {
		t.Fatalf("seed scene failed: %d %s", w.Code, w.Body.String())
	}
	var cmdResp struct {
		Models map[string]struct {
			ContentRevisionID string `json:"content_revision_id"`
		} `json:"models"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &cmdResp); err != nil {
		t.Fatal(err)
	}
	modelRev := cmdResp.Models["stand"].ContentRevisionID

	read := shootPlanningRequest(t, router, "GET", "/api/v1/creative/documents/"+doc.ID, token, "", "")
	var scene struct {
		UnitRevs map[string]string `json:"unit_revs"`
	}
	if err := json.Unmarshal(read.Body.Bytes(), &scene); err != nil {
		t.Fatal(err)
	}
	expected := map[string]string{
		"objects":                        scene.UnitRevs["objects"],
		"object:" + modID:                scene.UnitRevs["object:"+modID],
		"object:" + modID + ":content":   scene.UnitRevs["object:"+modID+":content"],
		"object:" + lightID:              scene.UnitRevs["object:"+lightID],
		"object:" + lightID + ":content": scene.UnitRevs["object:"+lightID+":content"],
	}

	// 201 create assembly.
	created := post("/api/v1/creative/assets/from-scene-assembly", map[string]any{
		"document_id":         doc.ID,
		"object_ids":          []string{modID},
		"expected_units":      expected,
		"bounds":              map[string]any{"min": []float64{-0.5, 0, -0.5}, "max": []float64{0.5, 1.6, 0.5}},
		"thumbnail_upload_id": stage256(),
		"target":              map[string]any{"title": "落地灯组HTTP"},
	})
	if created.Code != 201 {
		t.Fatalf("create assembly: %d %s", created.Code, created.Body.String())
	}
	var asset struct {
		ID     string `json:"asset_id"`
		Reused bool   `json:"reused"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &asset); err != nil || asset.Reused {
		t.Fatalf("unexpected created response: %s", created.Body.String())
	}

	// 200 reuse assembly.
	again := post("/api/v1/creative/assets/from-scene-assembly", map[string]any{
		"document_id":         doc.ID,
		"object_ids":          []string{modID},
		"expected_units":      expected,
		"bounds":              map[string]any{"min": []float64{-0.5, 0, -0.5}, "max": []float64{0.5, 1.6, 0.5}},
		"thumbnail_upload_id": stage256(),
		"target":              map[string]any{"title": "忽略"},
	})
	if again.Code != 200 || !strings.Contains(again.Body.String(), `"reused":true`) {
		t.Fatalf("reuse assembly: %d %s", again.Code, again.Body.String())
	}

	// GET list: cropped (no objects, no assembly_models), facets.kinds.assembly == 1.
	list := shootPlanningRequest(t, router, "GET", "/api/v1/creative/assets?kind=assembly&include_facets=true", token, "", "")
	if list.Code != 200 || !strings.Contains(list.Body.String(), asset.ID) || strings.Contains(list.Body.String(), `"objects"`) || strings.Contains(list.Body.String(), `"assembly_models"`) || !strings.Contains(list.Body.String(), `"assembly":1`) {
		t.Fatalf("list assemblies: %d %s", list.Code, list.Body.String())
	}

	// GET detail: full objects + assembly_models without code.
	detail := shootPlanningRequest(t, router, "GET", "/api/v1/creative/assets/"+asset.ID, token, "", "")
	if detail.Code != 200 || !strings.Contains(detail.Body.String(), `"objects"`) || !strings.Contains(detail.Body.String(), `"assembly_models"`) || !strings.Contains(detail.Body.String(), modelRev) || strings.Contains(detail.Body.String(), "THREE.Group") {
		t.Fatalf("detail assembly: %d %s", detail.Code, detail.Body.String())
	}

	// Revoke model display grant -> GET detail still returns 200 with usable:false, while new save returns 400 with details.content_revision_id!
	if _, err := db.Exec(`UPDATE creative_usage_grants SET revoked_at=clock_timestamp()
		WHERE declaration_id=(SELECT rights_declaration_id FROM creative_content_revisions WHERE id=$1)`, modelRev); err != nil {
		t.Fatal(err)
	}
	degraded := shootPlanningRequest(t, router, "GET", "/api/v1/creative/assets/"+asset.ID, token, "", "")
	if degraded.Code != 200 || !strings.Contains(degraded.Body.String(), `"usable":false`) {
		t.Fatalf("degraded detail assembly: %d %s", degraded.Code, degraded.Body.String())
	}
	unavail := post("/api/v1/creative/assets/from-scene-assembly", map[string]any{
		"document_id":         doc.ID,
		"object_ids":          []string{modID},
		"expected_units":      expected,
		"bounds":              map[string]any{"min": []float64{-0.5, 0, -0.5}, "max": []float64{0.5, 1.6, 0.5}},
		"thumbnail_upload_id": stage256(),
		"target":              map[string]any{"title": "不可用模型"},
	})
	if unavail.Code != 400 || documentErrorCode(t, unavail) != "creative_model_unavailable" || !strings.Contains(unavail.Body.String(), `"content_revision_id":"`+modelRev+`"`) {
		t.Fatalf("unavailable model save: %d %s", unavail.Code, unavail.Body.String())
	}
}

func TestCreativeSceneMaterialSaveToLibraryHTTP(t *testing.T) {
	ctx := context.Background()
	router, st, tokens, url := newCustomerAPIRouterWithURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`UPDATE accounts SET status='active' WHERE id='` + testAcctID + `'`); err != nil {
		t.Fatal(err)
	}
	token := issueToken(t, tokens, testAcctID)
	scope := st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	typ, _ := creativedocument.Lookup(creativescene.TypeKey)
	var doc creativedocument.Document
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		var err error
		doc, err = creativedocument.CreateInTx(ctx, tx, typ, "石板路", nil, creativedocument.Photographer)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	post := func(path string, payload any) *httptest.ResponseRecorder {
		t.Helper()
		key := uuid.NewString()
		raw, err := json.Marshal(map[string]any{"operation_id": key, "client_created_at": time.Now().UTC(), "payload": payload})
		if err != nil {
			t.Fatal(err)
		}
		return shootPlanningRequest(t, router, "POST", path, token, key, string(raw))
	}
	want := func(name string, w *httptest.ResponseRecorder, status int, code string) docErr {
		t.Helper()
		if w.Code != status || code != "" && documentErrorCode(t, w) != code {
			t.Fatalf("%s: %d %s, want %d %s", name, w.Code, w.Body.String(), status, code)
		}
		var e docErr
		_ = json.Unmarshal(w.Body.Bytes(), &e)
		return e
	}
	// A staged image is a usable image revision; its candidate holds it.
	var image string
	if err := db.QueryRow(`SELECT content_revision_id FROM creative_upload_candidates WHERE upload_id=$1`, stageForHTTP(t, db, scope, "image", creativeglb.Manifest{})).Scan(&image); err != nil {
		t.Fatal(err)
	}
	box := "sobj_B00000000000000000001"
	want("place", post("/api/v1/creative/documents/"+doc.ID+"/commands", map[string]any{"expected": map[string]any{"objects": "1"}, "operations": []any{
		map[string]any{"op": "add_objects", "objects": []any{map[string]any{"id": box, "kind": "primitive", "name": "石板", "parent_id": nil, "order": 1,
			"transform": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}},
			"visible":   true, "locked": false, "primitive": map[string]any{"builtin": "box@1"},
			"material_slots": map[string]any{"main": map[string]any{"preset": "principled@1", "params": map[string]any{},
				"maps": map[string]any{"normal": map[string]any{"content_revision_id": image}}}}}}}}}), 200, "")
	thumb := stageForHTTP(t, db, scope, "image", creativeglb.Manifest{})
	save := func(change func(map[string]any)) *httptest.ResponseRecorder {
		t.Helper()
		p := map[string]any{"document_id": doc.ID, "object_id": box, "slot_id": "main", "expected_object_rev": "2", "thumbnail_upload_id": thumb, "target": map[string]any{"title": "旧石板"}}
		change(p)
		return post("/api/v1/creative/assets/from-scene-material", p)
	}

	e := want("empty slot", save(func(p map[string]any) { p["slot_id"] = "trim" }), 400, "creative_material_slot_empty")
	if !strings.Contains(e.Error.Code, "slot_empty") {
		t.Fatal(e)
	}
	if body := save(func(p map[string]any) { p["slot_id"] = "trim" }).Body.String(); !strings.Contains(body, `"object_id":"`+box+`"`) || !strings.Contains(body, `"slot_id":"trim"`) {
		t.Fatalf("empty slot details %s", body)
	}
	want("stale rev", save(func(p map[string]any) { p["expected_object_rev"] = "9" }), 409, "creative_document_conflict")
	want("missing slot id", save(func(p map[string]any) { delete(p, "slot_id") }), 400, "validation_failed")

	created := save(func(map[string]any) {})
	want("save", created, 201, "")
	var asset struct {
		ID string `json:"asset_id"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &asset); err != nil {
		t.Fatal(err)
	}
	if again := save(func(map[string]any) {}); again.Code != 200 || !strings.Contains(again.Body.String(), `"reused":true`) {
		t.Fatalf("reused %d %s", again.Code, again.Body.String())
	}
	got := shootPlanningRequest(t, router, "GET", "/api/v1/creative/assets/"+asset.ID, token, "", "")
	want("read asset", got, 200, "")
	if body := got.Body.String(); !strings.Contains(body, `"kind":"material"`) || !strings.Contains(body, `"preset":"principled@1"`) || !strings.Contains(body, `"document_id":"`+doc.ID+`"`) {
		t.Fatalf("asset read %s", body)
	}
	list := shootPlanningRequest(t, router, "GET", "/api/v1/creative/assets?kind=material", token, "", "")
	want("list materials", list, 200, "")
	if !strings.Contains(list.Body.String(), asset.ID) {
		t.Fatalf("asset list %s", list.Body.String())
	}

	// The texture stops being displayable: saving again names it.
	if _, err := db.Exec(`UPDATE creative_usage_grants SET revoked_at=clock_timestamp() WHERE declaration_id=(SELECT rights_declaration_id FROM creative_content_revisions WHERE id=$1)`, image); err != nil {
		t.Fatal(err)
	}
	e = want("image unavailable", save(func(map[string]any) {}), 400, "creative_image_unavailable")
	if e.Error.Details.Field != "maps.normal" || e.Error.Details.ContentRevisionID != image {
		t.Fatalf("image details %+v", e.Error.Details)
	}
}
