package httpapi_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func newImageHTTP(t *testing.T, setup ...func(store.AccountScope, *creativemedia.Service)) (http.Handler, creativedocument.Document, string) {
	t.Helper()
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
	svc, err := creativemedia.NewService(cfg, local, creativemedia.NewVerifier(cfg), key, "/api/v1/creative/media")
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
	for _, init := range setup {
		init(scope, svc)
	}
	return router, doc, issueToken(t, tokens, testAcctID)
}

func TestImageDocumentHTTP(t *testing.T) {
	router, doc, token := newImageHTTP(t)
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

	command := func(expected map[string]string, ops ...dict) {
		t.Helper()
		post("documents/"+doc.ID+"/commands", dict{"expected": expected, "operations": ops}, true, http.StatusOK)
	}
	read := func() creativeimagedoc.DocumentState {
		t.Helper()
		res := shootPlanningRequest(t, router, "GET", "/api/v1/creative/documents/"+doc.ID, token, "", "")
		var view struct {
			Image creativeimagedoc.DocumentState `json:"image"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &view); err != nil || res.Code != http.StatusOK || len(view.Image.Layers) != 2 {
			t.Fatalf("read cropped document: %d %s (%v)", res.Code, res.Body, err)
		}
		return view.Image
	}
	testImageCropCommands(t, root, command, read)
	testTransformSourceHTTP(t, doc.ID, root, post, read)
	sampledID := read().Layers[0].ID
	testSampledClientHTTP(t, router, doc.ID, root, token, sampledID, post)
	testMaskClientHTTP(t, router, doc.ID, token, sampledID, root, post)
}

func testMaskClientHTTP(t *testing.T, router http.Handler, docID, token, id, rgbaRoot string, post func(string, map[string]any, bool, int) map[string]any) {
	t.Helper()
	type dict = map[string]any
	doc := "documents/" + docID
	path := doc + "/commands?image_render=masks-v1"
	k := "layer:" + id
	request := func(expected dict, ops ...dict) dict { return dict{"expected": expected, "operations": ops} }
	read := func(suffix string, want int) string {
		t.Helper()
		res := shootPlanningRequest(t, router, "GET", "/api/v1/creative/"+doc+suffix, token, "", "")
		if res.Code != want {
			t.Fatalf("mask read %s: %d %s", suffix, res.Code, res.Body)
		}
		return res.Body.String()
	}
	mask := dict{"op": "set_layer_mask", "id": id, "mask": dict{"default_fill": "white", "enabled": true, "density": 1, "feather": 2}}
	expected := dict{k: "5", "layers": "2", "canvas": "6"}
	post(doc+"/commands?image_render=affine-v1", request(expected, mask), true, 426)
	post(path, request(dict{k: "5", "layers": "2"}, mask), true, 400)
	post(path, request(expected, mask), true, 200)
	read("?image_render=affine-v1", 426)
	read("/revisions/9?image_render=affine-v1&units="+k+":mask", 426)
	read("/revisions/8?image_render=affine-v1", 200)
	post(doc+"/image-preview?image_render=affine-v1", dict{"upload_id": "unused", "rendered_revision": "9"}, true, 426)
	post(doc+"/commands?image_render=affine-v1", dict{"expected_revision": "9", "operations": []dict{{"op": "restore", "revision": "8"}}}, true, 426)

	// Both edits start at revision 9. Neither may advance the other's face.
	maskRoot := post("image-manifests", dict{"document_id": docID, "bounds": dict{"x": 0, "y": 0, "width": 2, "height": 1}, "pixel_format": "r8"}, false, 200)["manifest_id"]
	replace := dict{"id": id, "op": "set_mask_pixels", "manifest_root_id": rgbaRoot}
	maskExpected := dict{k: "9", "canvas": "6", k + ":mask": "9"}
	post(path, request(maskExpected, replace), true, 400)
	replace["manifest_root_id"] = maskRoot
	changed := post(path, request(maskExpected, replace), true, 200)
	if !reflect.DeepEqual(changed["changed_units"], []any{k + ":mask"}) {
		t.Fatalf("unexpected mask changes: %v", changed)
	}
	pixel := dict{"id": id, "op": "set_layer_pixels", "manifest_root_id": "", "pixel_bounds": creativeimagedoc.Bounds{}}
	post(path, request(dict{k: "9", "canvas": "6", k + ":pixels": "8"}, pixel), true, 200)
	replace["manifest_root_id"] = ""
	conflict := post(path, request(maskExpected, replace), true, 409)
	if !strings.Contains(fmt.Sprint(conflict), k+":mask") {
		t.Fatal("missing conflict unit", conflict)
	}
	patch := dict{"op": "update_layers", "layers": []dict{{"id": id, "mask_properties": dict{"density": 0}, "locked_pixels": true}}}
	post(path, request(dict{k: "9"}, patch), true, 200)
	post(path, request(maskExpected, replace), true, 409)
	post(path, request(dict{k: "12", k + ":mask": "10", "canvas": "6"}, replace), true, 200)
	view := read("/revisions/13?image_render=masks-v1&units="+k+","+k+":mask", 200)
	if !strings.Contains(view, `"locked_pixels":true`) || !strings.Contains(view, `"density":0`) || !strings.Contains(view, `"manifest_root_id":""`) {
		t.Fatal(view)
	}
	post(path, request(dict{k: "12", k + ":mask": "13", "layers": "9"}, dict{"op": "set_layer_mask", "id": id, "mask": nil}), true, 200)
}

func testSampledClientHTTP(t *testing.T, router http.Handler, docID, root, token, sampledID string, post func(string, map[string]any, bool, int) map[string]any) {
	t.Helper()
	type dict = map[string]any
	op := dict{"op": "set_layer_pixels", "id": sampledID, "manifest_root_id": root, "pixel_bounds": dict{"width": 4, "height": 2},
		"transform_source": dict{"manifest_root_id": root, "pixel_bounds": dict{"width": 2, "height": 1}, "scale_x": 2, "scale_y": 2, "rotation_rad": 0,
			"sampling": dict{"origin_x": 0, "origin_y": 0, "left": 0, "top": 0}}}
	docPath := "documents/" + docID
	head := func(path string, want int) {
		t.Helper()
		res := shootPlanningRequest(t, router, "GET", "/api/v1/creative/"+docPath+path, token, "", "")
		if res.Code != want {
			t.Fatalf("get %s: %d %s", path, res.Code, res.Body)
		}
	}
	payload := dict{"expected": dict{"layer:" + sampledID + ":pixels": "7"}, "operations": []dict{op}}
	post(docPath+"/commands", payload, true, 426)
	post(docPath+"/commands?image_render=affine-v1", payload, true, 200)
	head("", 426)
	head("?image_render=affine-v1", 200)
	head("/revisions/8?units=layer:"+sampledID+":pixels", 426)
	head("/revisions/7", 200)
	post(docPath+"/commands", dict{"expected_revision": "8", "operations": []dict{{"op": "restore", "revision": "7"}}}, true, 426)
}

func testTransformSourceHTTP(t *testing.T, docID, root string, post func(string, map[string]any, bool, int) map[string]any, read func() creativeimagedoc.DocumentState) {
	t.Helper()
	type dict = map[string]any
	id := read().Layers[0].ID
	bounds := creativeimagedoc.Bounds{Width: 2, Height: 1}
	src := creativeimagedoc.TransformSource{Root: root, Bounds: creativeimagedoc.Bounds{Width: 4, Height: 2}, ScaleX: .5, ScaleY: .5}
	op := dict{"op": "set_layer_pixels", "id": id, "manifest_root_id": root, "pixel_bounds": bounds, "transform_source": &src}
	body := dict{"expected": dict{"layer:" + id + ":pixels": "4"}, "operations": []dict{op}}
	// A real account-owned manifest with mismatched source bounds must roll back the entire command.
	post("documents/"+docID+"/commands", body, true, http.StatusBadRequest)
	if read().Layers[0].Root != "" {
		t.Fatal("invalid source persisted display pixels")
	}
	src.Bounds, src.ScaleX, src.ScaleY, src.Rotation = bounds, 1, 1, 3.141592653589793
	post("documents/"+docID+"/commands", body, true, http.StatusOK)
	if got := read().Layers[0].Source; got == nil || *got != src {
		t.Fatal("source not persisted", got)
	}
}

func testImageCropCommands(t *testing.T, root string, command func(map[string]string, ...map[string]any), read func() creativeimagedoc.DocumentState) {
	t.Helper()
	type dict = map[string]any
	bounds := creativeimagedoc.Bounds{Width: 2, Height: 1}
	base := creativeimagedoc.Layer{ID: "lyr_000000000000000000001", Kind: "pixel", Name: "base", Color: "none", Blend: "normal", Visible: true, Opacity: 1, Fill: 1, X: 3, Y: 4, PositionLocked: true, Root: root, Bounds: bounds}
	locked := base
	locked.ID, locked.Name, locked.Order = "lyr_000000000000000000002", "locked", 1
	locked.X, locked.Y, locked.PositionLocked, locked.Locked = 8, 5, false, true
	command(map[string]string{"layers": "1"}, dict{"op": "add_layers", "layers": []creativeimagedoc.Layer{base, locked}})
	baseUnit, lockedUnit := "layer:"+base.ID, "layer:"+locked.ID
	canvas := creativeimagedoc.Canvas{Width: 20, Height: 20, ColorSpace: "srgb8", PPI: 72}
	resize := dict{"op": "resize_canvas", "canvas": canvas, "shift_x": -3, "shift_y": -4}
	command(map[string]string{"canvas": "1", baseUnit: "2", lockedUnit: "2"}, resize)
	base.X, base.Y, locked.X, locked.Y = 0, 0, 5, 1
	check := func() {
		t.Helper()
		got := read()
		if got.Canvas != canvas || !reflect.DeepEqual(got.Layers, []creativeimagedoc.Layer{base, locked}) {
			t.Fatalf("unexpected persisted crop: %+v", got)
		}
	}
	check()

	// Crop away both pixels of the base. The fully locked layer keeps its pixels.
	canvas.Width -= 2
	resize = dict{"op": "resize_canvas", "canvas": canvas, "shift_x": -2}
	clear := dict{"op": "set_layer_pixels", "id": base.ID, "pixel_bounds": creativeimagedoc.Bounds{}}
	command(map[string]string{"canvas": "3", baseUnit: "3", lockedUnit: "3", baseUnit + ":pixels": "2"}, resize, clear)
	base.X, locked.X, base.Root, base.Bounds = -2, 3, "", creativeimagedoc.Bounds{}
	check()

	// Translate the origin without resizing. The next resize must expect revision 5 for canvas.
	command(map[string]string{"canvas": "4", baseUnit: "4", lockedUnit: "4"}, dict{"op": "resize_canvas", "canvas": canvas, "shift_y": 1})
	base.Y++
	locked.Y++
	check()

	canvas.Width = 1920
	canvas.Height = 1080
	command(map[string]string{"canvas": "5"}, dict{"op": "resize_canvas", "canvas": canvas})
	check()
}

func TestImageSourceHTTP(t *testing.T) {
	router, doc, token := newImageHTTP(t)
	img := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	img.Pix[3] = 255
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("1x1\n0,0:%x\n", sha256.Sum256(img.Pix)))))
	post := func(query string, size int64, status int, want string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/api/v1/creative/documents/"+doc.ID+"/image-import?pixel_digest="+query, bytes.NewReader(buf.Bytes()))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/octet-stream")
		req.ContentLength = size
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != status || !strings.Contains(res.Body.String(), want) {
			t.Fatalf("import %d %s", res.Code, res.Body)
		}
	}
	n := int64(buf.Len())
	post("broken", n, 400, "validation_failed")
	post(digest+"&revision_id=another", n, 400, "validation_failed")
	post(digest, creativeimagedoc.MaxSourceBytes+1, 413, "creative_size_limit")
	post(strings.Repeat("a", 64), n, 200, "fallback")
	post(digest, n, 200, "ready")
}

// Opt-in production browser run. The canvas shell uses the existing fixture,
// while the image document, original, tiles, commands and revisions use PG and
// versioned local storage through the real HTTP handlers.
func TestImageSourceBrowser(t *testing.T) {
	if os.Getenv("I1_SOURCE_E2E") != "1" {
		t.Skip("requires browser, preview server and a large image")
	}
	if os.Getenv("I1_IMPORT_PHOTO") == "" || os.Getenv("CREATIVE_EDITOR_URL") == "" {
		t.Fatal("missing photo or preview URL")
	}
	var canvas string
	router, doc, token := newImageHTTP(t, func(scope store.AccountScope, svc *creativemedia.Service) {
		if os.Getenv("I1_PROGRESSIVE") == "1" {
			canvas = seedPlacementSources(t, scope, svc)
		}
	})
	server := httptest.NewServer(router)
	defer server.Close()
	cmd := exec.CommandContext(t.Context(), "node", "--experimental-transform-types", "scripts/creative-image.e2e.mjs")
	cmd.Dir = "../../../../frontend"
	cmd.Env = append(os.Environ(), "I1_IMPORT_ONLY=1", "I1_PLACEMENT_CANVAS="+canvas, "I1_SOURCE_API="+server.URL, "I1_SOURCE_DOC="+doc.ID, "I1_SOURCE_TEST_TOKEN="+token)
	output, err := cmd.CombinedOutput()
	t.Log(string(output))
	if err != nil {
		t.Fatal(err)
	}
}

// Two independent revisions of the same photograph. Only the second also has a canvas owner.
func seedPlacementSources(t *testing.T, scope store.AccountScope, svc *creativemedia.Service) string {
	t.Helper()
	ctx := t.Context()
	photo := os.Getenv("I1_IMPORT_PHOTO")
	stat, err := os.Stat(photo)
	if err != nil {
		t.Fatal(err)
	}
	projectReceipt, err := creativecanvas.CreateProject(ctx, scope, creativeCommand(t, creativecanvas.CreateProjectInput{Name: "渐进置入"}))
	if err != nil {
		t.Fatal(err)
	}
	var project creativecanvas.ProjectResult
	if err := json.Unmarshal(projectReceipt.Outcome.Response, &project); err != nil {
		t.Fatal(err)
	}
	for _, title := range []string{"仅素材库", "节点也持有"} {
		prepared, err := svc.PrepareGeneratedMedia(ctx, scope, title, "image", mime.TypeByExtension(filepath.Ext(photo)), stat.Size(), true, func(context.Context) (io.ReadCloser, error) { return os.Open(photo) })
		if err != nil {
			t.Fatal(err)
		}
		var asset creativelibrary.AssetResult
		err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			if err := tx.LockCreativeWrite(ctx); err != nil {
				return err
			}
			if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
				return err
			}
			_, err := svc.CommitGeneratedMediaInTx(ctx, tx, prepared, func(r creativecontent.Revision) error {
				var err error
				asset, err = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: title})
				return err
			})
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		if title == "节点也持有" {
			_, err = creativecanvas.AddNode(ctx, scope, creativeCommand(t, creativecanvas.AddNodeInput{
				CanvasID: project.CanvasID, NodeID: "cwnode_" + uuid.NewString(), Title: title, TypeKey: "core.image", ExpectedTopologyRevision: 1,
				Asset: &creativelibrary.AssetReference{ID: asset.ID, Revision: asset.Revision, ContentRevisionID: asset.ContentRevisionID},
			}))
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	return project.CanvasID
}
