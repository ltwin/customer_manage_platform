package httpapi_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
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
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
	"github.com/samson/customer-manage-platform/backend/internal/platform/versionedfs"
)

func saveImageAsset(t *testing.T, scope store.AccountScope, svc *creativemedia.Service, title string, data []byte) creativelibrary.AssetResult {
	t.Helper()
	ctx := t.Context()
	img, err := svc.PrepareGeneratedMedia(ctx, scope, uuid.NewString(), "image", "image/png", int64(len(data)), true, func(context.Context) (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(data)), nil })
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
		_, err := svc.CommitGeneratedMediaInTx(ctx, tx, img, func(r creativecontent.Revision) error {
			var e error
			asset, e = creativelibrary.CreateFromRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: title})
			return e
		})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return asset
}

// Only the two known offline fixtures. Never start or retry a generation.
func seedMaterialDocument(t *testing.T, scope store.AccountScope, svc *creativemedia.Service, canvas string) (string, string) {
	t.Helper()
	ctx := t.Context()
	node := "cwnode_" + uuid.NewString()
	_, err := creativecanvas.AddNode(ctx, scope, creativeCommand(t, creativecanvas.AddNodeInput{
		CanvasID: canvas, NodeID: node, TypeKey: "core.layered_image", Title: "展台 · 手修稿", ExpectedTopologyRevision: 2,
	}))
	if err != nil {
		t.Fatal(err)
	}
	var doc string
	if err = scope.QueryRow(ctx, "creative_nodes", "document_id", "id=$2", node).Scan(&doc); err != nil {
		t.Fatal(err)
	}
	if dir := os.Getenv("D1_SAMPLE"); dir != "" {
		for j, hash := range []string{"791d60e1012fdf351b650cd9f00cfb1cc9c07e04e63b67d2e35ea69ae26606bd", "061b7b9a4e1bb16eaaa24d301da57fb051546c161a59e5eaa315b4a6ec196f2b"} {
			filename := []string{"a-original.png", "b-original.png"}[j]
			data, err := os.ReadFile(filepath.Join(dir, "p1", filename))
			if err != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != hash {
				t.Fatal("offline sample mismatch", filename)
			}
			saveImageAsset(t, scope, svc, []string{"回图 A", "回图 B"}[j], data)
		}
	}
	return doc, node
}

func materialAssets(t *testing.T, scope store.AccountScope, svc *creativemedia.Service) (string, []creativelibrary.AssetResult) {
	t.Helper()
	ctx := t.Context()
	res, err := creativecanvas.CreateProject(ctx, scope, creativeCommand(t, creativecanvas.CreateProjectInput{Name: "D1 设定图"}))
	if err != nil {
		t.Fatal(err)
	}
	var p creativecanvas.ProjectResult
	if err = json.Unmarshal(res.Outcome.Response, &p); err != nil {
		t.Fatal(err)
	}
	var assets []creativelibrary.AssetResult
	for j, title := range []string{"机械剑 · 原版", "机械剑 · 战损", "剑柄 · 细节", "金属光泽"} {
		pixels := image.NewNRGBA(image.Rect(0, 0, 192, 192))
		colors := []color.NRGBA{{116, 199, 242, 255}, {245, 145, 92, 255}, {245, 209, 112, 255}, {169, 186, 234, 255}}
		for y := 0; y < 192; y++ {
			for x := 0; x < 192; x++ {
				c := color.NRGBA{26, 32, 44, 255}
				u, v := x+y-192, y-x
				blade := v > -125 && v < 65 && u > -12 && u < 12 && v+125 > u && v+125 > -u
				if j == 1 && v > -5 && v < 10 && u > 0 {
					blade = false
				}
				if blade || v > 60 && v < 72 && u > -38 && u < 38 || v > 72 && v < 116 && u > -6 && u < 6 {
					c = colors[j]
				}
				pixels.SetNRGBA(x, y, c)
			}
		}
		var buf bytes.Buffer
		if err = png.Encode(&buf, pixels); err != nil {
			t.Fatal(err)
		}
		asset := saveImageAsset(t, scope, svc, title, buf.Bytes())
		assets = append(assets, asset)
		if j == 0 {
			_, err = creativecanvas.AddNode(ctx, scope, creativeCommand(t, creativecanvas.AddNodeInput{
				CanvasID: p.CanvasID, NodeID: "cwnode_" + uuid.NewString(), Title: title, TypeKey: "core.image", ExpectedTopologyRevision: 1,
				Asset: &creativelibrary.AssetReference{ID: asset.ID, Revision: asset.Revision, ContentRevisionID: asset.ContentRevisionID},
			}))
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	return p.CanvasID, assets
}

func TestImageMaterialsHTTP(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	var canvas, linkedDoc, node string
	var assets []creativelibrary.AssetResult
	router, doc, token := imageHTTPFixture(t, os.Getenv("D1_SAMPLE") != "", func(scope store.AccountScope, svc *creativemedia.Service) {
		canvas, assets = materialAssets(t, scope, svc)
		if os.Getenv("D1_IMAGE_BROWSER") == "1" {
			linkedDoc, node = seedMaterialDocument(t, scope, svc, canvas)
		}
		_, err := creativelibrary.CreateCharacter(t.Context(), scope, creativeCommand(t, creativelibrary.CreateCharacterInput{
			Character: creativecontent.CharacterPayload{
				Name: "青铜剑", Appearance: "剑柄有三个铜环",
				Views: []creativecontent.CharacterView{
					{ContentRevisionID: assets[0].ContentRevisionID, View: "front"},
					{ContentRevisionID: assets[2].ContentRevisionID, View: "detail", Note: "三枚铜环"},
				},
				Sources: []creativecontent.CharacterSource{{ContentRevisionID: assets[3].ContentRevisionID}},
			},
		}))
		if err != nil {
			t.Fatal(err)
		}
	})
	if os.Getenv("D1_IMAGE_BROWSER") == "1" {
		srv := httptest.NewServer(router)
		defer srv.Close()
		cmd := exec.CommandContext(t.Context(), "node", "--experimental-transform-types", "scripts/creative-image-materials.e2e.mjs")
		cmd.Dir = "../../../../frontend"
		cmd.Env = append(os.Environ(), "D1_API="+srv.URL, "D1_DOC="+linkedDoc, "D1_NODE="+node, "D1_CANVAS="+canvas, "D1_TOKEN="+token)
		output, err := cmd.CombinedOutput()
		t.Log(string(output))
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	type obj = map[string]any
	var patches []obj
	for _, asset := range assets {
		patches = append(patches, obj{"entry_id": uuid.NewString(), "name": "机械剑", "intent": "add", "content_revision_id": asset.ContentRevisionID, "source": obj{"kind": "asset_image", "asset_id": asset.ID, "source_revision_id": asset.ContentRevisionID}})
	}
	command := func(render string, status int) obj {
		t.Helper()
		op := uuid.NewString()
		p := obj{"expected": obj{"cg:materials": nil}, "operations": []any{obj{"op": "put_image_material", "entries": patches, "base_document_revision": "1"}}}
		raw, err := json.Marshal(obj{"operation_id": op, "client_created_at": time.Now(), "payload": p})
		if err != nil {
			t.Fatal(err)
		}
		response := shootPlanningRequest(t, router, "POST", "/api/v1/creative/documents/"+doc.ID+"/commands?image_render="+render, token, op, string(raw))
		if response.Code != status {
			t.Fatalf("HTTP %d %s", response.Code, response.Body)
		}
		var out obj
		if err = json.Unmarshal(response.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	command("paint-v1", 426)
	original := patches
	patches = nil
	for j := 0; j < 257; j++ {
		patches = append(patches, obj{"entry_id": uuid.NewString(), "intent": "add", "name": "机械剑", "content_revision_id": assets[0].ContentRevisionID, "source": original[0]["source"]})
	}
	assertLimit := func(want int) {
		t.Helper()
		result := command("composite-v1", 413)
		details := result["error"].(obj)["details"].(obj)
		if details["entry_index"] != nil || details["limit"] != float64(want) {
			t.Fatal(result)
		}
	}
	assertLimit(256)
	patches = patches[:256]
	for _, p := range patches {
		p["description"] = strings.Repeat("光", 1000)
	}
	assertLimit(768 << 10)
	patches = original
	patches[2]["content_revision_id"] = assets[1].ContentRevisionID
	errResponse := command("composite-v1", 400)
	if errResponse["error"].(obj)["details"].(obj)["entry_index"] != float64(2) {
		t.Fatal(errResponse)
	}
	patches[2]["content_revision_id"] = assets[2].ContentRevisionID
	if command("composite-v1", 200)["revision"] != "2" {
		t.Fatal("partial first write")
	}
}

func materialLocalStore(t *testing.T) (*creativemedia.Service, *versionedfs.Local) {
	t.Helper()
	key := bytes.Repeat([]byte{3}, 32)
	signer, err := creativemedia.NewPartSigner(key, "/api/v1/creative/media-parts")
	if err != nil {
		t.Fatal(err)
	}
	disk, err := versionedfs.NewLocal(t.TempDir(), signer)
	if err != nil {
		t.Fatal(err)
	}
	cfg := creativemedia.DefaultConfig()
	svc, err := creativemedia.NewService(cfg, disk, creativemedia.NewVerifier(cfg), key, "/api/v1/creative/media")
	if err != nil {
		t.Fatal(err)
	}
	return svc, disk
}

func TestImageMaterialTwoLocalStores(t *testing.T) {
	t.Setenv("CREATIVE_IMAGE_MATERIALS", "1")
	ctx := creativeimagedoc.WithReader(t.Context(), "composite-v1")
	var scope store.AccountScope
	_, doc, _ := newImageHTTP(t, func(acct store.AccountScope, _ *creativemedia.Service) { scope = acct })
	original, first := materialLocalStore(t)
	secondary, second := materialLocalStore(t)
	pixels := func(size int, value byte) []byte {
		img := image.NewNRGBA(image.Rect(0, 0, size, size))
		img.SetNRGBA(0, 0, color.NRGBA{value, 54, 36, 255})
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatal(err)
		}
		return buf.Bytes()
	}
	data := pixels(64, 128)
	asset := saveImageAsset(t, scope, original, "原版", data)
	id := asset.ContentRevisionID
	type obj = map[string]any
	put := func() error {
		patch := obj{"intent": "add", "entry_id": uuid.NewString(), "name": "手修", "content_revision_id": id, "source": obj{"kind": "asset_image", "asset_id": asset.ID, "source_revision_id": id}}
		_, err := creativedocument.Command(ctx, scope, creativeCommand(t, obj{"document_id": doc.ID, "expected": obj{"cg:materials": nil},
			"operations": []any{obj{"op": "put_image_material", "entries": []any{patch}, "base_document_revision": "1"}}}))
		return err
	}
	if err := put(); err != nil {
		t.Fatal(err)
	}
	var key, version string
	if err := scope.QueryRow(ctx, "creative_blobs", "object_key,object_version", "id IN (SELECT blob_id FROM creative_content_objects WHERE account_id=$1 AND content_revision_id=$2 AND role='original')", id).Scan(&key, &version); err != nil {
		t.Fatal(err)
	}
	// Only the document now owns the original. Disconnect the source location.
	if err := scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		_, err := tx.Delete(ctx, "creative_assets", "id=$2", asset.ID)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if err := first.DeleteExact(ctx, key, version); err != nil {
		t.Fatal(err)
	}
	if _, err := original.OpenImageOriginal(ctx, scope, id); err == nil {
		t.Fatal("original still available")
	}
	for _, bad := range [][]byte{pixels(64, 80), pixels(16, 128), pixels(65, 128)} {
		if _, err := second.PublishVerified(ctx, key, bytes.NewReader(bad), int64(len(bad)), "image/png"); err != nil {
			t.Fatal(err)
		}
		if _, err := secondary.OpenImageOriginal(ctx, scope, id); err == nil {
			t.Fatal("adopted another object at same key")
		}
	}
	if got, err := second.PublishVerified(ctx, key, bytes.NewReader(data), int64(len(data)), "image/png"); err != nil || got != version {
		t.Fatal("published version", err)
	}
	stream, err := secondary.OpenImageOriginal(ctx, scope, id)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(stream.Body)
	_ = stream.Body.Close()
	if err != nil || !bytes.Equal(got, data) {
		t.Fatal("relocated original changed", err)
	}
	// Losing display rights removes access on the second store too.
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		if err := tx.LockCreativeWrite(ctx); err != nil {
			return err
		}
		n, err := tx.Update(ctx, "creative_usage_grants", "revoked_at=clock_timestamp()", "purpose='display' AND declaration_id=(SELECT rights_declaration_id FROM creative_content_revisions WHERE account_id=$1 AND id=$2)", id)
		if err == nil && n != 1 {
			return fmt.Errorf("expected one grant, got %d", n)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := secondary.OpenImageOriginal(ctx, scope, id); !errors.Is(err, creativecontent.ErrUsageDenied) {
		t.Fatal("display revocation bypassed", err)
	}
	if _, err := creativedocument.Read(ctx, scope, doc.ID); err != nil {
		t.Fatal("lost placeholder", err)
	}
}
