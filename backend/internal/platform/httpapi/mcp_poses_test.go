package httpapi_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/image/webp"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func TestMCPPoseReadsOverOAuth(t *testing.T) {
	f := newMCPFixture(t, true)
	fingerprint := "s1-4f3c2b1a09876543"
	pose := creativecontent.PosePayload{
		RigKind: "skeleton", SkeletonFingerprint: &fingerprint,
		Bones:  map[string]creativecontent.PoseBone{"node:3": {Rotation: []float64{0, 0, 0.382683, 0.92388}}},
		Source: &creativecontent.PoseSource{ModelName: "测试骨架"},
	}
	mine := seedMCPPose(t, f, testAcctID, pose)
	theirs := seedMCPPose(t, f, "mcp-other", pose)
	token := f.connect(t).AccessToken
	session, err := f.session(t, token)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = session.Close() }()
	call := func(name string, args map[string]any) *mcp.CallToolResult {
		t.Helper()
		result, err := session.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatalf("MCP %s: %v", name, err)
		}
		return result
	}
	search := func(args map[string]any) []map[string]any {
		t.Helper()
		result := call("search_assets", args)
		var page struct {
			Items   []map[string]any `json:"items"`
			HasMore bool             `json:"has_more"`
		}
		raw, err := json.Marshal(result.StructuredContent)
		if err != nil || result.IsError || json.Unmarshal(raw, &page) != nil || page.HasMore {
			t.Fatalf("MCP search: %s %v", toolText(t, result), err)
		}
		return page.Items
	}
	if items := search(map[string]any{"source": "account", "kind": "pose", "limit": 20}); len(items) != 1 ||
		items[0]["content_revision_id"] != mine || items[0]["kind"] != "pose" ||
		items[0]["pose"].(map[string]any)["skeleton_fingerprint"] != fingerprint {
		t.Fatalf("account search: %v", items)
	}
	if items := search(map[string]any{"source": "builtin", "kind": "pose", "query": "右手握拳", "limit": 1}); len(items) != 1 || items[0]["builtin_id"] != "fist_right@1" {
		t.Fatalf("builtin pose search: %v", items)
	}
	all := search(map[string]any{"source": "builtin", "limit": 1})
	materials, models, poses := creativescene.BuiltinMaterials(""), creativescene.BuiltinModelIDs(), creativescene.BuiltinPoseIDs()
	hdris := creativescene.BuiltinHDRIs("")
	if items := search(map[string]any{"source": "builtin", "kind": "hdri", "query": "softbox", "limit": 1}); len(items) != 1 || items[0]["builtin_id"] != "studio_softbox@1" {
		t.Fatal(items)
	}
	if len(all) != len(materials)+len(models)+len(poses)+len(hdris) || all[len(all)-len(hdris)]["builtin_id"] != hdris[0].ID || all[len(materials)-1]["builtin_id"] != materials[len(materials)-1].ID ||
		all[len(materials)]["builtin_id"] != models[0] || all[len(materials)+len(models)-1]["builtin_id"] != models[len(models)-1] ||
		all[len(materials)+len(models)]["builtin_id"] != poses[0] {
		t.Fatalf("builtin search ordering: %v", all)
	}

	read := func(args map[string]any, mime string) (string, []byte) {
		t.Helper()
		result := call("read_asset", args)
		_, body, _ := strings.Cut(toolText(t, result), "\n\n")
		if result.IsError || len(result.Content) != 2 || !json.Valid([]byte(body)) {
			t.Fatalf("MCP pose read: %s", toolText(t, result))
		}
		img, ok := result.Content[1].(*mcp.ImageContent)
		if !ok || img.MIMEType != mime {
			t.Fatalf("MCP pose thumbnail: %T, %v", result.Content[1], ok)
		}
		return body, img.Data
	}
	hdri, preview := read(map[string]any{"builtin_id": "studio_softbox@1"}, "image/webp")
	if cfg, err := webp.DecodeConfig(bytes.NewReader(preview)); err != nil || cfg.Width != 512 || cfg.Height != 256 || !strings.Contains(hdri, `"hdri":"studio_softbox@1"`) {
		t.Fatal(hdri)
	}
	body, data := read(map[string]any{"content_revision_id": mine, "offset": 0, "limit": 1}, "image/png")
	var account struct {
		Pose creativecontent.PosePayload `json:"pose"`
	}
	if err := json.Unmarshal([]byte(body), &account); err != nil || !reflect.DeepEqual(account.Pose, pose) {
		t.Fatalf("MCP account payload: %s %v", body, err)
	}
	if cfg, err := png.DecodeConfig(bytes.NewReader(data)); err != nil || cfg.Width != 256 || cfg.Height != 256 {
		t.Fatalf("MCP account thumbnail: %+v %v", cfg, err)
	}
	body, data = read(map[string]any{"builtin_id": "fist_right@1"}, "image/webp")
	var builtin struct {
		Pose creativescene.BuiltinPoseFacts `json:"pose"`
	}
	want, _ := creativescene.BuiltinPoseByID("fist_right@1")
	if err := json.Unmarshal([]byte(body), &builtin); err != nil || !reflect.DeepEqual(builtin.Pose, want) {
		t.Fatalf("MCP builtin payload: %s %v", body, err)
	}
	if cfg, err := webp.DecodeConfig(bytes.NewReader(data)); err != nil || cfg.Width != 256 || cfg.Height != 256 {
		t.Fatalf("MCP builtin thumbnail: %+v %v", cfg, err)
	}
	if result := call("read_asset", map[string]any{"content_revision_id": theirs, "offset": 0, "limit": 1}); !result.IsError ||
		!strings.Contains(toolText(t, result), `"code":"not_found"`) {
		t.Fatalf("foreign pose read: %s", toolText(t, result))
	}

	var connections struct {
		Items []struct {
			ID string `json:"id"`
		} `json:"items"`
	}
	decodeBody(t, f.do(t, http.MethodGet, "/api/v1/creative/agent-connections?active=true", f.web, "", ""), &connections)
	if len(connections.Items) != 1 {
		t.Fatalf("MCP connections: %+v", connections)
	}
	if r := f.do(t, http.MethodPost, "/api/v1/creative/agent-connections/"+connections.Items[0].ID+"/revoke", f.web, "", ""); r.StatusCode != http.StatusOK {
		t.Fatalf("revoke connection: %d", r.StatusCode)
	}
	req := `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"read_asset","arguments":{"builtin_id":"fist_right@1"}}}`
	if r := f.do(t, http.MethodPost, "/mcp", token, "application/json", req); r.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked connection read a builtin pose: %d", r.StatusCode)
	}
}

func seedMCPPose(t *testing.T, f mcpFixture, accountID string, pose creativecontent.PosePayload) string {
	t.Helper()
	ctx := t.Context()
	scope := f.st.ScopeFor(auth.AccountContext{AccountID: accountID})
	pose, err := creativescene.ValidateNormalizePoseAsset(pose)
	if err != nil {
		t.Fatal(err)
	}
	var thumb bytes.Buffer
	if err := png.Encode(&thumb, image.NewGray(image.Rect(0, 0, 256, 256))); err != nil {
		t.Fatal(err)
	}
	id := "ccbl_" + uuid.NewString()
	key, digest := "blobs/"+id, fmt.Sprintf("sha256-%x", sha256.Sum256(thumb.Bytes()))
	version, err := f.objects.PublishVerified(ctx, key, bytes.NewReader(thumb.Bytes()), int64(thumb.Len()), "image/png")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at)
VALUES ($1,$2,'local',$3,$4,$5,$6,'image/png',256,256,'ready',clock_timestamp())`, id, accountID, key, version, digest, thumb.Len()); err != nil {
		t.Fatal(err)
	}
	var revisionID string
	err = scope.WithTxScope(ctx, func(tx store.TxAccountScope) error {
		libraryRev, err := creativelibrary.LockLibraryInTx(ctx, tx)
		if err != nil {
			return err
		}
		_, err = creativecontent.WritePoseAndRetain(ctx, tx,
			creativecontent.Draft{Kind: creativecontent.PoseKind, Payload: creativecontent.Payload{Pose: &pose}}, "",
			[]creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: id}},
			func(r creativecontent.Revision) error {
				revisionID = r.ID
				_, err := creativelibrary.CreateFromPoseRevisionInTx(ctx, tx, r, creativelibrary.ImportTarget{Title: "试姿"}, libraryRev)
				return err
			})
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return revisionID
}
