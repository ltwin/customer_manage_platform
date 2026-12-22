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
	"log/slog"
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
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/httpapi"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func newImageHTTP(t *testing.T, setup ...func(store.AccountScope, *creativemedia.Service)) (http.Handler, creativedocument.Document, string) {
	t.Helper()
	return imageHTTPFixture(t, false, setup...)
}

func imageHTTPFixture(t *testing.T, worker bool, setup ...func(store.AccountScope, *creativemedia.Service)) (http.Handler, creativedocument.Document, string) {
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
	if worker {
		if err := st.MigrateCreativeJobs(t.Context()); err != nil {
			t.Fatal(err)
		}
		queue, err := st.NewJobRuntime(svc.Handlers(), slog.New(slog.DiscardHandler))
		if err != nil {
			t.Fatal(err)
		}
		svc.SetRuntime(queue)
		if err := queue.Start(t.Context()); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = queue.Stop(context.Background()) })
	}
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

// Use real local PNG revisions, scoped to the tested document and render.
// The upload transport is exercised separately by creativemedia.
func stageAdjustmentPNG(t *testing.T, scope store.AccountScope, svc *creativemedia.Service, target any) string {
	t.Helper()
	ctx := t.Context()
	var pngBytes bytes.Buffer
	if err := png.Encode(&pngBytes, image.NewNRGBA(image.Rect(0, 0, 24, 12))); err != nil {
		t.Fatal(err)
	}
	upload := "ccup_" + uuid.NewString()
	prepared, err := svc.PrepareGeneratedMedia(ctx, scope, upload, "image", "image/png", int64(pngBytes.Len()), true, func(context.Context) (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(pngBytes.Bytes())), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(target)
	if err != nil {
		t.Fatal(err)
	}
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		if _, err := creativelibrary.LockLibraryInTx(ctx, tx); err != nil {
			return err
		}
		_, err := svc.CommitGeneratedMediaInTx(ctx, tx, prepared, func(r creativecontent.Revision) error {
			return tx.Insert(ctx, "creative_upload_candidates", []string{"id", "upload_id", "content_id", "content_revision_id", "state", "reason", "target_snapshot", "original_name", "declared_kind", "expires_at"},
				"ccuc_"+uuid.NewString(), upload, r.ContentID, r.ID, "pending", "staged", json.RawMessage(raw), "sample.png", "image", time.Now().Add(time.Hour))
		})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return upload
}

func TestImageAdjustmentHTTP(t *testing.T) {
	type dict = map[string]any
	ctx := t.Context()
	var project creativecanvas.ProjectResult
	node := "cwnode_" + uuid.NewString()
	var doc string
	var stage func(dict) string
	var account store.AccountScope
	router, _, token := newImageHTTP(t, func(scope store.AccountScope, svc *creativemedia.Service) {
		account = scope
		stage = func(target dict) string { return stageAdjustmentPNG(t, scope, svc, target) }
		receipt, err := creativecanvas.CreateProject(ctx, scope, creativeCommand(t, creativecanvas.CreateProjectInput{Name: "调整层"}))
		if err != nil {
			t.Fatal(err)
		}
		if err = json.Unmarshal(receipt.Outcome.Response, &project); err != nil {
			t.Fatal(err)
		}
		if _, err = creativecanvas.AddNode(ctx, scope, creativeCommand(t, creativecanvas.AddNodeInput{CanvasID: project.CanvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, Title: "修图", ExpectedTopologyRevision: 1})); err != nil {
			t.Fatal(err)
		}
		canvas, err := creativecanvas.GetCanvas(ctx, scope, project.CanvasID)
		if err != nil {
			t.Fatal(err)
		}
		for _, n := range canvas.Nodes {
			if n.ID == node && n.DocumentID != nil {
				doc = *n.DocumentID
			}
		}
		if doc == "" {
			t.Fatal("missing image document")
		}
	})
	path := "/api/v1/creative/documents/" + doc
	const modern = "?image_render=adjustments-v1"
	const old = "?image_render=masks-v1"
	const cmd = "/commands" + modern
	const legacy = "/commands" + old
	read := func(suffix string, want int) string {
		t.Helper()
		res := shootPlanningRequest(t, router, "GET", path+suffix, token, "", "")
		if res.Code != want {
			t.Fatalf("GET %s: %d %s", suffix, res.Code, res.Body)
		}
		return res.Body.String()
	}
	var retryResize func() string
	post := func(suffix string, payload dict, want int) string {
		t.Helper()
		op := uuid.NewString()
		raw, err := json.Marshal(dict{"operation_id": op, "client_created_at": time.Now().UTC(), "payload": payload})
		if err != nil {
			t.Fatal(err)
		}
		send := func() string {
			t.Helper()
			res := shootPlanningRequest(t, router, "POST", path+suffix, token, op, string(raw))
			if res.Code != want || want == 426 && !strings.Contains(res.Body.String(), "image_reader_upgrade") {
				t.Fatalf("POST %s %s: %d %s", suffix, raw, res.Code, res.Body)
			}
			return res.Body.String()
		}
		if suffix == legacy && want == 200 {
			retryResize = send
		}
		response := send()
		if want == 200 {
			replay := send()
			var a, b dict
			if json.Unmarshal([]byte(response), &a) != nil || json.Unmarshal([]byte(replay), &b) != nil || !reflect.DeepEqual(a, b) {
				t.Fatalf("idempotent retry changed receipt %s to %s", response, replay)
			}
		}
		return response
	}
	request := func(expected dict, ops ...dict) dict { return dict{"expected": expected, "operations": ops} }
	id := "lyr_0123456789ABCDEFGHIJK"
	k := "layer:" + id
	settings := func(brightness int) dict {
		return dict{"type": "brightness_contrast", "version": 1, "settings": dict{"brightness": brightness, "contrast": 0}}
	}
	layer := dict{
		"id": id, "kind": "adjustment", "name": "亮度", "order": 0, "parent_id": nil, "visible": false,
		"color_tag": "none", "blend_mode": "normal", "opacity": 1, "fill_opacity": 1,
		"locked_all": false, "locked_position": false, "offset_x": 0, "offset_y": 0,
		"pixel_bounds": creativeimagedoc.Bounds{}, "adjustment": settings(0),
		"mask": dict{"default_fill": "white", "enabled": true, "density": 1, "feather": 0},
	}
	add := dict{"op": "add_layers", "layers": []dict{layer}}
	initial := request(dict{"layers": "1", "canvas": "1"}, add)
	post(legacy, initial, 426)
	post(cmd, request(dict{"layers": "1"}, add), 400)
	post(legacy, request(dict{"canvas": "1"}, dict{"op": "resize_canvas", "canvas": dict{"width": 1024, "height": 768, "color_space": "srgb8", "ppi": 72}}), 200)
	post(cmd, initial, 409)
	post(cmd, request(dict{"layers": "1", "canvas": "2"}, add), 200)
	// An old request whose response was lost must still be able to
	// recover its receipt after another tab introduces a new adjustment.
	var recovered dict
	if replay := retryResize(); json.Unmarshal([]byte(replay), &recovered) != nil || recovered["revision"] != "2" {
		t.Fatal(replay)
	}
	read(old, 426)
	read("/revisions/2"+old, 200)
	read("/revisions/3"+old+"&units=canvas", 426)
	post(legacy, request(dict{"layers": "3", k: "3", k + ":mask": "3"}, dict{"op": "remove_layers", "ids": []string{id}}), 426)
	preview := dict{"document_id": doc, "rendered_revision": "3"}
	staged := stage(dict{"kind": "staged", "image_preview": preview})
	previewInput := dict{"upload_id": staged, "rendered_revision": "3"}
	post("/image-preview"+old, previewInput, 426)
	post("/image-preview"+modern, previewInput, 200)
	target := creativestaging.ImageExportTarget{CanvasID: project.CanvasID, DocumentID: doc, DocumentNodeID: node, RenderedRevision: 3, OutputWidth: 24, OutputHeight: 12, ExpectedMime: "image/png"}
	export := dict{"canvas_id": project.CanvasID, "document_node_id": node, "document_revision": "3", "mode": "new_node", "output_width": 24, "output_height": 12, "format": "png", "upload_id": stage(dict{"kind": "staged", "image_export": target})}
	post("/image-exports"+old, export, 426)
	post("/image-exports"+modern, export, 200)

	root := shootPlanningRequest(t, router, "POST", "/api/v1/creative/image-manifests", token, "", `{"document_id":"`+doc+`","pixel_format":"r8","bounds":{"x":0,"y":0,"width":2,"height":1}}`)
	var resp struct {
		ID string `json:"manifest_id"`
	}
	if root.Code != 200 || json.Unmarshal(root.Body.Bytes(), &resp) != nil || resp.ID == "" {
		t.Fatalf("mask: %d %s", root.Code, root.Body)
	}
	mask := dict{"op": "set_mask_pixels", "id": id, "manifest_root_id": resp.ID}
	post(cmd, request(dict{k: "3", k + ":mask": "3"}, mask), 400)
	post(cmd, request(dict{"canvas": "2", k: "3", k + ":mask": "3"}, mask), 200)
	tune := func(value int) dict {
		return dict{"op": "update_layers", "layers": []dict{{"id": id, "adjustment": settings(value)}}}
	}
	// Reject the entire batch, including the valid mask write.
	clear := dict{"op": "set_mask_pixels", "id": id, "manifest_root_id": ""}
	post(cmd, request(dict{"canvas": "2", k: "3", k + ":mask": "4"}, clear, tune(151)), 400)
	if after := read(modern, 200); !strings.Contains(after, resp.ID) {
		t.Fatal("partial write", after)
	}
	receipt := post(cmd, request(dict{k: "3"}, tune(-65)), 200)
	var result dict
	if json.Unmarshal([]byte(receipt), &result) != nil || !reflect.DeepEqual(result["changed_units"], []any{k}) {
		t.Fatal(receipt)
	}
	post(cmd, request(dict{k: "3"}, tune(5)), 409)
	view := read("/revisions/5"+modern+"&units="+k+","+k+":mask", 200)
	if !strings.Contains(view, `"brightness":-65`) || !strings.Contains(view, resp.ID) {
		t.Fatal(view)
	}
	duplicate := dict{"op": "duplicate_layers", "layers": []dict{{"source_id": id, "id": "lyr_0123456789ABCDEFGHIJL", "parent_id": nil, "order": 1}}}
	post(cmd, request(dict{"layers": "3", k: "3", "canvas": "2", k + ":mask": "4"}, duplicate), 409)
	post(cmd, request(dict{"layers": "3", k: "5", "canvas": "2", k + ":mask": "3"}, duplicate), 409)
	post(cmd, request(dict{"layers": "3", k: "5", "canvas": "2", k + ":mask": "4"}, duplicate), 200)
	post(cmd, request(dict{k: "5"}, dict{"op": "restore_units", "units": []string{k}, "from_revision": "3"}), 200)
	view = read("/revisions/7"+modern+"&units="+k+","+k+":mask", 200)
	if !strings.Contains(view, `"brightness":0`) || !strings.Contains(view, resp.ID) {
		t.Fatal(view)
	}
	post(cmd, dict{"expected_revision": "7", "operations": []dict{{"op": "restore", "revision": "2"}}}, 200)
	read(old, 200)
	post(legacy, request(dict{"meta": "8"}, dict{"op": "restore_units", "from_revision": "7", "units": []string{"meta"}}), 426)
	post(legacy, dict{"expected_revision": "8", "operations": []dict{{"op": "restore", "revision": "3"}}}, 426)
	post(cmd, dict{"expected_revision": "8", "operations": []dict{{"op": "restore", "revision": "7"}}}, 200)
	if restored := read(modern, 200); !strings.Contains(restored, resp.ID) || !strings.Contains(restored, `"brightness":-65`) {
		t.Fatal(restored)
	}
	const extended = "?image_render=adjustments-v2"
	extra := dict{"type": "brightness_contrast", "version": 1, "settings": dict{"brightness": 0, "contrast": 0, "temperature": 32, "tint": -10, "saturation": 20}}
	update := request(dict{k: "9"}, dict{"op": "update_layers", "layers": []dict{{"id": id, "adjustment": extra}}})
	post(cmd, update, 426)
	post("/commands"+extended, update, 200)
	read(modern, 426)
	read("/revisions/9"+modern, 200)
	read("/revisions/10"+modern+"&units=canvas", 426)
	if after := read(extended, 200); !strings.Contains(after, `"temperature":32`) || !strings.Contains(after, resp.ID) {
		t.Fatal(after)
	}

	// Export a real staged PNG from the assistant's revision. A run decision
	// changes the document, never the independently placed canvas node.
	run := seedImageRun(t, account, project)
	if _, err := creativedocument.CommandAs(ctx, account, creativedocument.Actor{Kind: "agent", RunID: &run},
		creativeCommand(t, dict{"document_id": doc, "expected": dict{k: "10"}, "operations": []dict{tune(15)}})); err != nil {
		t.Fatal(err)
	}
	// Interleave a manual mask write on that very adjustment.
	hand, err := creativeimagedoc.CreateManifest(ctx, account, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "r8", Bounds: creativeimagedoc.Bounds{Width: 3, Height: 1}})
	if err != nil {
		t.Fatal(err)
	}
	post("/commands"+extended, request(dict{"canvas": "9", k: "11", k + ":mask": "9"}, dict{"op": "set_mask_pixels", "id": id, "manifest_root_id": hand}), 200)
	if _, err := creativedocument.CommandAs(ctx, account, creativedocument.Actor{Kind: "agent", RunID: &run},
		creativeCommand(t, dict{"document_id": doc, "expected": dict{k: "11"}, "operations": []dict{tune(55)}})); err != nil {
		t.Fatal(err)
	}
	target.RenderedRevision = 13
	export["document_revision"] = "13"
	export["upload_id"] = stage(dict{"kind": "staged", "image_export": target})
	var placed creativecanvas.ImageExportPlaced
	if err := json.Unmarshal([]byte(post("/image-exports"+extended, export, 200)), &placed); err != nil || placed.NodeID == "" {
		t.Fatal(placed, err)
	}
	// Rev 13 needs v1, but the whole-run inverse restores rev 10's v2 adjustment.
	changes := "/run-changes?run_id=" + run
	read(changes, 426)
	read(changes+"&image_render=masks-v1", 426)
	var plan creativeimagedoc.RunChangesPage
	if err := json.Unmarshal([]byte(read(changes+"&image_render=adjustments-v1", 200)), &plan); err != nil || plan.UndoAll == nil {
		t.Fatal(plan, err)
	}
	if plan.Before == nil || *plan.Before != "10" || len(plan.Entries) != 2 || plan.Entries[1].Revision != "13" {
		t.Fatal(plan)
	}
	previewQuery := changes + "&plan_id=" + plan.PlanID + "&preview_key="
	read(previewQuery+plan.Entries[1].Key+"&image_render=adjustments-v1", 200)
	read(previewQuery+"all&image_render=adjustments-v1", 426)
	for key, expected := range map[string]string{plan.Entries[1].Key: `"brightness":15`, "all": `"temperature":32`} {
		view := read(previewQuery+key+"&image_render=adjustments-v2", 200)
		if !strings.Contains(view, expected) || !strings.Contains(view, hand) {
			t.Fatal(view)
		}
	}
	revert := dict{"action": "revert", "run_id": run, "plan_id": plan.PlanID, "at_revision": plan.Current, "event_seq": plan.Seq, "scope": "run", "keys": plan.UndoAll.Keys}
	post("/image-run-decisions"+modern, revert, 426)
	post("/image-run-decisions"+extended, revert, 200)
	read(changes+"&image_render=adjustments-v1", 426)
	read(changes+"&image_render=adjustments-v2", 200)
	if state := read(extended, 200); !strings.Contains(state, `"temperature":32`) || !strings.Contains(state, hand) {
		t.Fatal(state)
	}
	if ok, err := account.Exists(ctx, "creative_nodes", "canvas_id=$2 AND id=$3 AND content_revision_id=$4", project.CanvasID, placed.NodeID, placed.RevisionID); err != nil || !ok {
		t.Fatal("export changed", err)
	}
}
