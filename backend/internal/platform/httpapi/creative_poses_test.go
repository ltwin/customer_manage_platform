package httpapi_test

import (
	"database/sql"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const createPosePath = "/api/v1/creative/assets/poses"

func poseRevisionPath(id string) string { return "/api/v1/creative/assets/" + id + "/pose-revisions" }

func TestCreativePoseRoutesRequireBearer(t *testing.T) {
	router := httpapi.NewRouter(httpapi.RouterDeps{Logger: slog.New(slog.DiscardHandler)})
	for _, path := range []string{createPosePath, poseRevisionPath("ccas_test")} {
		rec := shootPlanningRequest(t, router, http.MethodPost, path, "", uuid.NewString(), "{}")
		requirePlanningError(t, rec, http.StatusUnauthorized, "unauthorized")
	}
}

func stagePoseThumbnailHTTP(t *testing.T, db *sql.DB, scope store.AccountScope, mime string, width, height int) string {
	t.Helper()
	id := stageForHTTP(t, db, scope, "image", creativeglb.Manifest{})
	if n, err := db.Exec(`UPDATE creative_blobs b SET mime=$2,width=$3,height=$4
FROM creative_content_objects o JOIN creative_upload_candidates c
ON c.account_id=o.account_id AND c.content_revision_id=o.content_revision_id
WHERE c.upload_id=$1 AND b.account_id=o.account_id AND b.id=o.blob_id`, id, mime, width, height); err != nil {
		t.Fatal(err)
	} else if affected, err := n.RowsAffected(); err != nil || affected != 1 {
		t.Fatalf("verified thumbnail facts not set: %d, %v", affected, err)
	}
	return id
}

func TestCreativePoseHTTP(t *testing.T) {
	router, st, tokens, url := newCustomerAPIRouterWithURL(t)
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	const foreign = "pose-http-foreign"
	if err := st.CreateAccount(t.Context(), foreign, "test-hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE accounts SET status='active' WHERE id=$1", testAcctID); err != nil {
		t.Fatal(err)
	}
	token, foreignToken := issueToken(t, tokens, testAcctID), issueToken(t, tokens, foreign)
	scope := st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	foreignScope := st.ScopeFor(auth.AccountContext{AccountID: foreign})
	type request struct{ key, body string }
	prepare := func(payload any) request {
		t.Helper()
		id := uuid.NewString()
		body, err := json.Marshal(map[string]any{"operation_id": id, "client_created_at": time.Now().UTC(), "payload": payload})
		if err != nil {
			t.Fatal(err)
		}
		return request{key: id, body: string(body)}
	}
	send := func(path, bearer string, req request) *httptest.ResponseRecorder {
		return shootPlanningRequest(t, router, http.MethodPost, path, bearer, req.key, req.body)
	}
	post := func(path string, payload any) *httptest.ResponseRecorder {
		return send(path, token, prepare(payload))
	}
	get := func(path string) *httptest.ResponseRecorder {
		return shootPlanningRequest(t, router, http.MethodGet, path, token, "", "")
	}
	result := func(rec *httptest.ResponseRecorder, status int, reused bool) httpapi.CreativeAssetCreateResult {
		t.Helper()
		var fields map[string]json.RawMessage
		var value httpapi.CreativeAssetCreateResult
		if rec.Code != status || json.Unmarshal(rec.Body.Bytes(), &fields) != nil || json.Unmarshal(rec.Body.Bytes(), &value) != nil ||
			value.AssetId == "" || value.ContentRevisionId == "" || value.TagMapping == nil ||
			(reused && string(fields["reused"]) != "true") || (!reused && string(fields["reused"]) != "false") {
			t.Fatalf("want %d reused=%v; got %d %s", status, reused, rec.Code, rec.Body)
		}
		return value
	}
	validPose := json.RawMessage(`{"rig_kind":"humanoid","bones":{"hips":{"position":[0,0,0]},"leftIndexDistal":{"rotation":[0,0,0,1]}}}`)
	poseWithSource := json.RawMessage(`{"rig_kind":"humanoid","bones":{"hips":{"position":[0,0,0]},"leftIndexDistal":{"rotation":[0,0,0,-1]}},"source":{"model_name":"来源模型"}}`)
	changedPose := json.RawMessage(`{"rig_kind":"humanoid","bones":{"hips":{"position":[0,1,0]},"leftIndexDistal":{"rotation":[0,0,0,1]}},"source":{"model_name":"来源模型"}}`)
	create := func(thumb string) map[string]any {
		return map[string]any{"pose": validPose, "thumbnail_upload_id": thumb, "target": map[string]any{
			"title": "静态手势", "description": "骨盆与手指", "is_favorite": true,
			"new_tags": []map[string]string{{"client_tag_key": "gesture", "name": "手势", "color": "#334455"}},
		}}
	}
	revise := func(revision string, pose json.RawMessage) map[string]any {
		return map[string]any{"expected_revision": revision, "pose": pose}
	}

	requirePlanningError(t, send(createPosePath, foreignToken, prepare(create("missing"))), 403, "forbidden")
	thumb := stagePoseThumbnailHTTP(t, db, scope, "image/png", 256, 256)
	initialRequest := prepare(create(thumb))
	created := result(send(createPosePath, token, initialRequest), 201, false)
	if created.Revision != "1" || created.TagMapping["gesture"] == "" {
		t.Fatalf("new asset data: %+v", created)
	}
	if replay := result(send(createPosePath, token, initialRequest), 201, false); !reflect.DeepEqual(created, replay) {
		t.Fatalf("replay did not return the original receipt: %+v != %+v", replay, created)
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM creative_assets WHERE account_id=$1 AND kind='pose'", testAcctID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("replay left %d pose assets: %v", count, err)
	}
	requirePlanningError(t, post(createPosePath, create(thumb)), 409, "creative_upload_unavailable")
	thumbnailFailures := []string{
		stagePoseThumbnailHTTP(t, db, scope, "image/png", 256, 255),
		stagePoseThumbnailHTTP(t, db, scope, "image/jpeg", 256, 256),
		stageForHTTP(t, db, scope, "image", creativeglb.Manifest{}),
	}
	for _, bad := range thumbnailFailures {
		rec := post(createPosePath, create(bad))
		requirePlanningError(t, rec, 400, "validation_failed")
		if !strings.Contains(rec.Body.String(), `"field":"thumbnail_upload_id"`) {
			t.Fatalf("missing validation field: %s", rec.Body)
		}
	}
	badTargetUpload := stagePoseThumbnailHTTP(t, db, scope, "image/png", 256, 256)
	badTarget := create(badTargetUpload)
	badTarget["target"] = map[string]any{"title": "无效归类", "group_ids": []string{"ccag_missing"}}
	requirePlanningError(t, post(createPosePath, badTarget), 404, "not_found")
	// A failed classification leaves the upload usable. Identical poses may be saved separately.
	second := result(post(createPosePath, create(badTargetUpload)), 201, false)
	if second.AssetId == created.AssetId || second.ContentRevisionId == created.ContentRevisionId {
		t.Fatal("different create operations merged identical poses")
	}
	if _, err := db.Exec("UPDATE accounts SET status='active' WHERE id=$1", foreign); err != nil {
		t.Fatal(err)
	}
	requirePlanningError(t, send(poseRevisionPath(created.AssetId), foreignToken, prepare(revise("1", changedPose))), 404, "not_found")
	foreignUpload := stagePoseThumbnailHTTP(t, db, foreignScope, "image/png", 256, 256)
	requirePlanningError(t, post(createPosePath, create(foreignUpload)), 409, "creative_upload_unavailable")
	expired := stagePoseThumbnailHTTP(t, db, scope, "image/png", 256, 256)
	if _, err := db.Exec("UPDATE creative_upload_candidates SET expires_at=clock_timestamp()-interval '1 second' WHERE upload_id=$1", expired); err != nil {
		t.Fatal(err)
	}
	requirePlanningError(t, post(createPosePath, create(expired)), 409, "creative_upload_unavailable")

	path := poseRevisionPath(created.AssetId)
	sourceOnly := prepare(revise("1", poseWithSource))
	unchanged := result(send(path, token, sourceOnly), 200, true)
	if unchanged.Revision != "1" || unchanged.ContentRevisionId != created.ContentRevisionId || unchanged.LibraryRevision != second.LibraryRevision {
		t.Fatalf("source-only request wrote a version: %+v", unchanged)
	}
	requirePlanningError(t, send(poseRevisionPath(second.AssetId), token, sourceOnly), 409, "idempotency_conflict")
	onlyThumb := stagePoseThumbnailHTTP(t, db, scope, "image/png", 256, 256)
	swap := revise("1", poseWithSource)
	swap["thumbnail_upload_id"] = thumbnailFailures[0]
	requirePlanningError(t, post(path, swap), 400, "validation_failed")
	swap["thumbnail_upload_id"] = onlyThumb
	swapRequest := prepare(swap)
	swapped := result(send(path, token, swapRequest), 200, false)
	if swapped.Revision != "2" || swapped.LibraryRevision == second.LibraryRevision || swapped.ContentRevisionId == created.ContentRevisionId {
		t.Fatalf("thumbnail-only request did not advance the pose: %+v", swapped)
	}
	if replay := result(send(path, token, swapRequest), 200, false); !reflect.DeepEqual(swapped, replay) {
		t.Fatalf("revision replay changed the result: %+v", replay)
	}
	var parent string
	var uploadRevision int
	if err := db.QueryRow(`SELECT r.provenance_snapshot->>'parent_revision_id', c.adopted_target_revision
FROM creative_content_revisions r JOIN creative_upload_candidates c ON c.account_id=r.account_id
WHERE r.id=$1 AND c.upload_id=$2 AND c.state='applied'`, swapped.ContentRevisionId, onlyThumb).Scan(&parent, &uploadRevision); err != nil ||
		parent != created.ContentRevisionId || uploadRevision != 2 {
		t.Fatalf("lineage or upload adoption: %s revision %d, %v", parent, uploadRevision, err)
	}

	first := prepare(revise("2", changedPose))
	race := prepare(revise("2", changedPose))
	replies := make(chan *httptest.ResponseRecorder, 2)
	go func() { replies <- send(path, token, first) }()
	go func() { replies <- send(path, token, race) }()
	var latest httpapi.CreativeAssetCreateResult
	var successes, conflicts int
	for range 2 {
		rec := <-replies
		if rec.Code == 200 {
			latest = result(rec, 200, false)
			successes++
		} else {
			requirePlanningError(t, rec, 409, "creative_revision_conflict")
			conflicts++
		}
	}
	if successes != 1 || conflicts != 1 || latest.Revision != "3" {
		t.Fatalf("concurrent revisions: %d success, %d conflict, latest %+v", successes, conflicts, latest)
	}
	page := get("/api/v1/creative/assets?kind=pose&q=手势&include_facets=true")
	var pageResult httpapi.CreativeAssetPage
	if page.Code != 200 || json.Unmarshal(page.Body.Bytes(), &pageResult) != nil ||
		pageResult.Facets == nil || pageResult.Facets.Kinds.Pose != 2 || len(pageResult.Items) != 2 {
		t.Fatalf("list/filter: %d %s", page.Code, page.Body)
	}
	for _, item := range pageResult.Items {
		if item.Pose == nil || item.Pose.BoneCount != 2 || !item.Pose.HasHipsPosition || !item.Pose.HasFingers || !item.IsFavorite {
			t.Fatalf("list omitted pose or asset facts: %+v", item)
		}
	}
	sourceQuery := get("/api/v1/creative/assets?kind=pose&q=来源模型")
	if sourceQuery.Code != 200 || !strings.Contains(sourceQuery.Body.String(), `"total_count":0`) {
		t.Fatalf("source metadata matched a title/tag search: %d %s", sourceQuery.Code, sourceQuery.Body)
	}
	for _, path := range []string{"/api/v1/creative/assets/" + created.AssetId, "/api/v1/creative/content-revisions/" + latest.ContentRevisionId} {
		rec := get(path)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"kind":"pose"`) || !strings.Contains(rec.Body.String(), `"role":"thumbnail"`) {
			t.Fatalf("read %s: %d %s", path, rec.Code, rec.Body)
		}
	}
	discovery, err := creativelibrary.DiscoverAssets(t.Context(), scope, creativelibrary.Search{Kind: "pose", Q: "手势", Limit: 10}, 16384)
	if err != nil || !strings.Contains(string(discovery), `"has_fingers":true`) || !strings.Contains(string(discovery), `"has_hips_position":true`) {
		t.Fatalf("pose discovery: %s, %v", discovery, err)
	}
	text := post("/api/v1/creative/assets", map[string]any{"title": "文字", "content": map[string]any{"kind": "text", "payload": map[string]any{"body": "正文"}}})
	var textAsset httpapi.CreativeAssetCreateResult
	if text.Code != 201 || json.Unmarshal(text.Body.Bytes(), &textAsset) != nil || textAsset.AssetId == "" || strings.Contains(text.Body.String(), `"reused"`) {
		t.Fatalf("legacy text create should return 201 without reused=false: %d %s", text.Code, text.Body)
	}
	requirePlanningError(t, post(poseRevisionPath(textAsset.AssetId), revise("1", validPose)), 400, "validation_failed")
	trashed := post("/api/v1/creative/assets/"+created.AssetId+"/trash", map[string]string{"expected_revision": "3"})
	if trashed.Code != 200 {
		t.Fatalf("trash: %d %s", trashed.Code, trashed.Body)
	}
	requirePlanningError(t, post(path, revise("4", changedPose)), 409, "creative_asset_trashed")
}
