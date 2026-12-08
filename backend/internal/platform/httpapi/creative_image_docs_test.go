package httpapi_test

import (
	"bytes"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func TestImageDocumentHTTP(t *testing.T) {
	cfg := creativemedia.DefaultConfig()
	key := bytes.Repeat([]byte{3}, 32)
	signer, err := creativemedia.NewPartSigner(key, "/api/v1/creative/media-parts")
	if err != nil {
		t.Fatal(err)
	}
	local, err := versionedfs.NewLocal(t.TempDir(), signer)
	if err != nil {
		t.Fatal(err)
	}
	svc, err := creativemedia.NewService(cfg, local, creativemedia.NewVerifier(cfg), key, "/media")
	if err != nil {
		t.Fatal(err)
	}
	router, st, tokens, dsn := newCustomerAPIRouterWithURL(t, func(deps *httpapi.RouterDeps) { deps.CreativeMedia = svc })
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err = db.Exec("UPDATE accounts SET status='active' WHERE id=$1", testAcctID); err != nil {
		t.Fatal(err)
	}
	scope := st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	typ, ok := creativedocument.Lookup(creativeimagedoc.TypeKey)
	if !ok {
		t.Fatal("type missing")
	}
	var doc creativedocument.Document
	if err := scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		d, err := creativedocument.CreateInTx(t.Context(), tx, typ, "image", nil, creativedocument.Photographer)
		doc = d
		return err
	}); err != nil {
		t.Fatal(err)
	}
	token := issueToken(t, tokens, testAcctID)
	type dict = map[string]any
	post := func(path string, body dict, envelope bool, want int) dict {
		t.Helper()
		op := ""
		if envelope {
			op = uuid.NewString()
			body = dict{"operation_id": op, "client_created_at": time.Now(), "payload": body}
		}
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		res := shootPlanningRequest(t, router, "POST", "/api/v1/creative/"+path, token, op, string(raw))
		if res.Code != want {
			t.Fatalf("POST %s: %d %s", path, res.Code, res.Body)
		}
		var result dict
		if err := json.Unmarshal(res.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	vec, err := os.ReadFile("../../creativeimagedoc/testdata/lti1_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v []struct {
		SHA256 string
		Wire   string `json:"wire_hex"`
	}
	if err := json.Unmarshal(vec, &v); err != nil {
		t.Fatal(err)
	}
	wire, err := hex.DecodeString(v[0].Wire)
	if err != nil {
		t.Fatal(err)
	}
	item := dict{"pixel_format": "rgba8", "width": 2, "height": 1, "tile_hash": v[0].SHA256}
	body := dict{"document_id": doc.ID, "items": []dict{item}}
	first := func(v dict) dict { return v["items"].([]any)[0].(map[string]any) }
	if first(post("image-tiles/lookup", body, false, 200))["status"] != "missing" {
		t.Fatal("empty lookup")
	}
	item["declared_size"] = len(wire)
	created := first(post("image-tiles/uploads", body, true, 200))
	part := created["part"].(map[string]any)
	req := httptest.NewRequest("PUT", part["url"].(string), bytes.NewReader(wire))
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	if res.Code != 200 {
		t.Fatalf("part: %d %s", res.Code, res.Body)
	}
	winner := first(post("image-tiles/uploads/complete", dict{"upload_ids": []any{created["upload_id"]}}, true, 200))["tile_id"].(string)
	ticket := first(post("image-tiles/read-tickets", dict{"tile_ids": []string{winner}}, false, 200))["url"].(string)
	res = httptest.NewRecorder()
	router.ServeHTTP(res, httptest.NewRequest("GET", ticket, nil))
	if res.Code != 200 || !bytes.Equal(res.Body.Bytes(), wire) || !strings.Contains(res.Header().Get("Cache-Control"), "private, max-age=") {
		t.Fatalf("bytes: %d %s", res.Code, res.Body)
	}
	parsed, _ := url.Parse(ticket)
	parsed.RawQuery = "ticket=invalid"
	res = httptest.NewRecorder()
	router.ServeHTTP(res, httptest.NewRequest("GET", parsed.String(), nil))
	if res.Code != http.StatusForbidden || !strings.Contains(res.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("bad ticket", res.Code, res.Header())
	}
	root := post("image-manifests", dict{"document_id": doc.ID, "pixel_format": "rgba8", "bounds": dict{"x": 0, "y": 0, "width": 2, "height": 1}, "put": []dict{{"tx": 0, "ty": 0, "tile_id": winner}}}, false, 200)["manifest_id"].(string)
	batch := post("image-manifests/batch-get", dict{"manifest_ids": []string{root}}, false, 200)
	if batch["manifests"].(map[string]any)[root] == nil {
		t.Fatal("manifest absent")
	}
	missing := post("documents/"+doc.ID+"/image-preview", dict{"rendered_revision": "1", "upload_id": "absent"}, true, 409)
	if !strings.Contains(fmt.Sprint(missing), "creative_upload_unavailable") {
		t.Fatal("wrong preview response", missing)
	}
	invalid := post("documents/"+doc.ID+"/image-exports", dict{}, true, 400)
	if !strings.Contains(fmt.Sprint(invalid), "validation_failed") {
		t.Fatal("wrong export response", invalid)
	}
}
