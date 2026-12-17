package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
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
	for _, extra := range []string{`"scope":"account",`, `"scope":"all",`, `"scope":null,`} {
		test("image-jobs/claim", f.web, "{"+extra+claim[1:], 400, "validation_failed")
	}
	test("image-jobs/claim", f.otherWeb, claim, 404, "文档不存在")
	test("image-jobs/claim", f.web, strings.Replace(claim, "inspect_image", "refresh_preview", 1), 200, `"job":null`)
	test("image-jobs/cipreview_unknown/lease", f.web, `{"session_id":"p","lease_token":"dummy","generation":1}`, 404, "文档不存在")
	test("image-jobs/cipreview_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{"upload_id":"x"}}`, 404, "文档不存在")
	test("image-jobs/cipreview_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{"upload_id":"x","rendered_revision":"8"}}`, 400, "validation_failed")
	source := "documents/" + doc + "/paint-source?layer_id=lyr_aaaaaaaaaaaaaaaaaaaaa&revision=1&image_render="
	test(source+"paint-v1", f.web, "", 404, "文档不存在")
	test(source+"paint-v1", f.otherWeb, "", 404, "文档不存在")
	test(source+"adjustments-v2", f.web, "", 426, "image_reader_upgrade")
	test("documents/"+doc+"/image-jobs", f.web, "", 200, `"jobs":[]`)
	test("documents/"+doc+"/image-jobs", f.otherWeb, "", 404, "文档不存在")
	test("image-jobs/cijob_unknown/lease", f.web, `{"session_id":"p","lease_token":"dummy","generation":1}`, 404, "文档不存在")
	test("image-jobs/cijob_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{}}`, 404, "文档不存在")
	test("image-jobs/cijob_unknown/complete", f.web, `{"session_id":"p","lease_token":"dummy","generation":1,"result":{},"error":null}`, 400, "validation_failed")
}
