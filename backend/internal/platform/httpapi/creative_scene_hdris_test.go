package httpapi_test

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	"github.com/samson/customer-manage-platform/backend/internal/platform/immutablefs"
)

// The built-in HDRIs are read by any account that may read the creative
// space, as the files are, with a year's caching; a file the catalog lists
// but the store lacks is a deployment problem, said as one code.
func TestSceneHDRIRead(t *testing.T) {
	objects, err := immutablefs.NewLocal(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	files := creativescene.BuiltinHDRIFiles()
	present, absent := files[0].Name, files[1].Name
	body := []byte("rgbe bytes")
	sum := sha256.Sum256(body)
	if _, _, err := objects.PutImmutable(t.Context(), "scene-hdris/"+present, body, immutablefs.Metadata{MediaType: "image/vnd.radiance", Size: int64(len(body)), Checksum: "sha256-" + hex.EncodeToString(sum[:])}); err != nil {
		t.Fatal(err)
	}
	h, _, issuer, url := newCustomerAPIRouterWithURL(t, func(d *httpapi.RouterDeps) {
		d.SceneHDRIs = creativescene.NewBuiltinHDRIs(objects)
	})
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`UPDATE accounts SET status='active' WHERE id='` + testAcctID + `'`); err != nil {
		t.Fatal(err)
	}
	token := issueToken(t, issuer, testAcctID)
	get := func(method, file, tok, etag string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1/creative/scene-hdris/"+file, nil)
		if tok != "" {
			req.Header.Set("Authorization", "Bearer "+tok)
		}
		if etag != "" {
			req.Header.Set("If-None-Match", etag)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}

	if w := get("GET", present, "", ""); w.Code != 401 {
		t.Fatalf("no token: %d", w.Code)
	}
	for _, file := range []string{"wood.hdr", strings.Repeat("0", 64) + ".hdr"} {
		if w := get("GET", file, token, ""); w.Code != 404 {
			t.Fatalf("%s: %d %s", file, w.Code, w.Body)
		}
	}
	if w := get("GET", strings.Repeat("0", 64)+".hdr", token, `"`+strings.Repeat("0", 64)+`"`); w.Code != 404 {
		t.Fatalf("unknown file got %d", w.Code)
	}
	w := get("GET", absent, token, "")
	var env struct {
		Error struct {
			Code    string         `json:"code"`
			Details map[string]any `json:"details"`
		} `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil || w.Code != 503 || env.Error.Code != "creative_hdri_unavailable" || env.Error.Details["file"] != absent {
		t.Fatalf("not imported: %d %s", w.Code, w.Body)
	}

	w = get("GET", present, token, "")
	etag := `"` + strings.TrimSuffix(present, ".hdr") + `"`
	if w.Code != 200 || w.Body.String() != string(body) || w.Header().Get("Content-Type") != "image/vnd.radiance" ||
		w.Header().Get("Content-Length") != "10" || w.Header().Get("ETag") != etag ||
		w.Header().Get("Cache-Control") != "private, max-age=31536000, immutable" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("read: %d %q %v", w.Code, w.Body, w.Header())
	}
	if w := get("HEAD", present, token, ""); w.Code != 200 || w.Body.Len() != 0 || w.Header().Get("Content-Length") != "10" {
		t.Fatalf("head: %d %v", w.Code, w.Header())
	}
	if w := get("GET", present, token, etag); w.Code != 304 || w.Body.Len() != 0 || w.Header().Get("ETag") != etag {
		t.Fatalf("not modified: %d", w.Code)
	}
	// A EXR name is well formed; one the catalog does not list is not found.
	if w := get("GET", strings.TrimSuffix(present, ".hdr")+".exr", token, ""); w.Code != 404 {
		t.Fatalf("unlisted EXR: %d", w.Code)
	}
}

// Use the same authenticated route with locally imported, content-addressed
// originals when explicitly requested. CI runs the isolated fixture above.
func TestLocalHDRIRoutes(t *testing.T) {
	root := os.Getenv("TEST_SCENE_HDRI_ROOT")
	if root == "" {
		t.Skip("set TEST_SCENE_HDRI_ROOT to the imported catalog")
	}
	objects, err := immutablefs.NewLocal(root)
	if err != nil {
		t.Fatal(err)
	}
	h, _, issuer, url := newCustomerAPIRouterWithURL(t, func(d *httpapi.RouterDeps) { d.SceneHDRIs = creativescene.NewBuiltinHDRIs(objects) })
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec("UPDATE accounts SET status='active' WHERE id=$1", testAcctID); err != nil {
		t.Fatal(err)
	}
	token := issueToken(t, issuer, testAcctID)
	for _, f := range creativescene.BuiltinHDRIFiles() {
		req := httptest.NewRequest("GET", "/api/v1/creative/scene-hdris/"+f.Name, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		digest := sha256.New()
		n, err := io.Copy(digest, w.Body)
		if w.Code != 200 || err != nil || n != f.Bytes || !strings.HasPrefix(f.Name, hex.EncodeToString(digest.Sum(nil))) {
			t.Fatalf("%s: %d %d %v", f.Name, w.Code, n, err)
		}
		t.Log(f.Material, n)
	}
}
