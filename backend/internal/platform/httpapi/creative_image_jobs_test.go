package httpapi_test

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/auth"
)

func TestImageJobsHTTP(t *testing.T) {
	f := newMCPFixture(t, false)
	scope := f.st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	node := "cwnode_" + uuid.NewString()
	_, err := creativecanvas.AddNode(t.Context(), scope, creativeCommand(t, creativecanvas.AddNodeInput{CanvasID: f.canvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, Title: "待办", ExpectedTopologyRevision: 1}))
	if err != nil {
		t.Fatal(err)
	}
	var doc string
	if err = scope.QueryRow(t.Context(), "creative_nodes", "document_id", "id=$2", node).Scan(&doc); err != nil {
		t.Fatal(err)
	}
	test := func(path, token, body string, code int, want string) {
		t.Helper()
		method := http.MethodPost
		if body == "" {
			method = http.MethodGet
		}
		req, err := http.NewRequestWithContext(t.Context(), method, f.server.URL+"/api/v1/creative/"+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		resp, err := f.server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		out, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != code || !json.Valid(out) || !strings.Contains(string(out), want) {
			t.Fatalf("%s %d %s %v", path, resp.StatusCode, out, err)
		}
	}
	claim := fmt.Sprintf(`{"canvas_id":%q,"session_id":"p","kinds":["inspect_image"],"image_render":"paint-v1"}`, f.canvasID)
	test("image-jobs/claim", f.web, claim, 200, `"job":null`)
	test("image-jobs/claim", f.web, `{"scope":"account","session_id":"p","kinds":["paint_image"],"image_render":"paint-v1"}`, 200, `"job":null`)
	for _, features := range []string{`[]`, `["fine-v1"]`, `["fine-v1","studio-v1"]`, `["studio-v1","fine-v1"]`, `["contour-v1","studio-v1","fine-v1"]`} {
		test("image-jobs/claim", f.web, `{"brush_features":`+features+","+claim[1:], 200, `"job":null`)
	}
	for _, extra := range []string{`"brush_features":null,`, `"brush_features":["fine-v1","fine-v1"],`, `"brush_features":["future"],`, `"brush_features":["studio-v1"],`, `"brush_features":["studio-v1","contour-v1"],`, `"brush_features":"fine-v1",`, `"scope":"account",`, `"scope":"all",`, `"scope":null,`} {
		test("image-jobs/claim", f.web, "{"+extra+claim[1:], 400, "validation_failed")
	}
	test("image-jobs/claim", f.otherWeb, claim, 404, "文档不存在")
	test("image-jobs/claim", f.web, strings.Replace(claim, "inspect_image", "refresh_preview", 1), 200, `"job":null`)
	test("image-jobs/cipreview_unknown/lease", f.web, `{"session_id":"p","lease_token":"dummy","generation":1}`, 404, "文档不存在")
	test("image-jobs/cipreview_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{"upload_id":"x"}}`, 404, "文档不存在")
	test("image-jobs/cipreview_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{"upload_id":"x","rendered_revision":"8"}}`, 400, "validation_failed")
	source := "documents/" + doc + "/paint-source?layer_id=lyr_aaaaaaaaaaaaaaaaaaaaa&revision=1&image_render="
	test(source+"paint-v1", f.web, "", 404, "文档不存在")
	test(source+"paint-v1&brush_features=fine-v1", f.web, "", 404, "文档不存在")
	for _, value := range []string{"", "fine-v1,fine-v1", "studio-v1", "fine-v1,studio-v1,studio-v1", "fine-v1&brush_features=fine-v1", "unknown", "fine-v1,"} {
		test(source+"composite-v1&brush_features="+value, f.web, "", 400, "validation_failed")
	}
	test(source+"paint-v1", f.otherWeb, "", 404, "文档不存在")
	test(source+"adjustments-v2", f.web, "", 426, "image_reader_upgrade")
	fine := strings.Replace(source, "revision=1", "revision=2", 1) + "composite-v1"
	seedFineSource(t, f, doc)
	test(fine, f.otherWeb, "", 404, "not_found")
	test(fine, f.web, "", 426, "image_reader_upgrade")
	test(fine+"&brush_features=fine-v1", f.web, "", 200, `"brush_features":["fine-v1"]`)
	test(fine+"&brush_features=fine-v1,studio-v1,contour-v1", f.web, "", 200, `"brush_features":["fine-v1"]`)
	test(fine+"&brush_features=fine-v1,studio-v1", f.web, "", 200, `"brush_features":["fine-v1"]`)
	test(fine+"&brush_features=fine-v1&face=mask", f.web, "", 404, "not_found")
	test(source+"composite-v1&brush_features=fine-v1", f.web, "", 404, "not_found")
	test("documents/"+doc+"/image-jobs", f.web, "", 200, `"jobs":[]`)
	test("documents/"+doc+"/image-jobs", f.otherWeb, "", 404, "文档不存在")
	test("image-jobs/cijob_unknown/lease", f.web, `{"session_id":"p","lease_token":"dummy","generation":1}`, 404, "文档不存在")
	test("image-jobs/cijob_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{},"brush_hints":[{"tool":"brush","settings":{"preset":{"id":"round-soft","version":2},"size":20,"hardness":10,"opacity":70,"flow":25,"spacing":1,"smoothing":40,"pressureSize":true,"pressureOpacity":false},"color":"#30454A"}]}`, 404, "文档不存在")
	test("image-jobs/cijob_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{},"brush_hints":[{"tool":"erase","settings":{"url":"x"}}]}`, 400, "validation_failed")
	test("image-jobs/cijob_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{}}`, 404, "文档不存在")
	test("image-jobs/cijob_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{},"error":null}`, 400, "validation_failed")
}

// Reproduce a retained source without running an agent in the HTTP fixture.
// The agent integration tests cover creation and restoration of these rows.
func seedFineSource(t *testing.T, f mcpFixture, doc string) {
	t.Helper()
	scope := f.st.ScopeFor(auth.AccountContext{AccountID: testAcctID})
	layer := creativeimagedoc.Layer{ID: "lyr_aaaaaaaaaaaaaaaaaaaaa", Kind: "pixel", Name: "底图", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}
	if _, err := creativedocument.Command(t.Context(), scope, creativeCommand(t, map[string]any{"document_id": doc, "expected": map[string]string{"layers": "1"}, "operations": []any{map[string]any{"op": "add_layers", "layers": []creativeimagedoc.Layer{layer}}}})); err != nil {
		t.Fatal(err)
	}
	id := "pnt_" + uuid.NewString()
	const code = "export default () => []"
	def := fmt.Sprintf(`{"version":3,"brush_features":["fine-v1"],"rng_version":1,"code":%q,"seed":1,"params_schema":{},"initial_params":{},"brushes":[{"id":"hard","version":2,"hardness":100,"spacing":25},{"id":"soft","version":2,"hardness":0,"spacing":25}],"canvas":{"width":1920,"height":1080,"ppi":72,"color_space":"srgb8"},"base":{"x":0,"y":0},"face":"image","output_group_id":"group","output_key":"default","outputs":[{"key":"default","layer_id":%q,"mask":false}]}`, code, layer.ID)
	_, err := f.db.Exec(`INSERT INTO creative_image_paint_sources(account_id,id,document_id,face,code_sha256,definition)
    VALUES ($1,$2,$3,'image',$4,$5)`, testAcctID, id, doc, fmt.Sprintf("%x", sha256.Sum256([]byte(code))), def)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.db.Exec(`INSERT INTO creative_image_document_paint(account_id,document_id,revision,layer_id,face,source_id)
    VALUES ($1,$2,2,$3,'image',$4)`, testAcctID, doc, layer.ID, id)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.db.Exec(`UPDATE creative_content_revisions SET payload=jsonb_set(payload,'{layered_image,layers,0,paint_source}',jsonb_build_object('source_id',$3::text,'params','{}'::jsonb,'clean',true))
    WHERE account_id=$1 AND id=(SELECT content_revision_id FROM creative_document_revisions WHERE account_id=$1 AND document_id=$2 AND revision=2)`, testAcctID, doc, id)
	if err != nil {
		t.Fatal(err)
	}
}
