package httpapi_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/creativemedia"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

type selectionJSON = map[string]any

func TestImageSelectionInputHTTP(t *testing.T) {
	ctx := t.Context()
	var project creativecanvas.ProjectResult
	var account store.AccountScope
	var media *creativemedia.Service
	node := "cwnode_" + uuid.NewString()
	var doc string
	router, other, token := newImageHTTP(t, func(scope store.AccountScope, service *creativemedia.Service) {
		media = service
		account = scope
		r, err := creativecanvas.CreateProject(ctx, scope, creativeCommand(t, creativecanvas.CreateProjectInput{Name: "共享选区"}))
		if err != nil {
			t.Fatal(err)
		}
		if err = json.Unmarshal(r.Outcome.Response, &project); err != nil {
			t.Fatal(err)
		}
		if _, err = creativecanvas.AddNode(ctx, scope, creativeCommand(t, creativecanvas.AddNodeInput{
			CanvasID: project.CanvasID, NodeID: node, TypeKey: creativeimagedoc.NodeTypeKey, Title: "底图", ExpectedTopologyRevision: 1,
		})); err != nil {
			t.Fatal(err)
		}
		c, err := creativecanvas.GetCanvas(ctx, scope, project.CanvasID)
		if err != nil {
			t.Fatal(err)
		}
		for _, n := range c.Nodes {
			if n.ID == node && n.DocumentID != nil {
				doc = *n.DocumentID
			}
		}
	})
	if doc == "" {
		t.Fatal("missing image document")
	}
	post := selectionPoster(t, router, token)
	prefix := "documents/" + doc
	const reader = "?image_render=adjustments-v2"
	const id = "lyr_0123456789ABCDEFGHIJK"
	layer := creativeimagedoc.Layer{ID: id, Name: "底片", Kind: "pixel", Visible: true, Color: "none", Blend: "normal", Opacity: 1, Fill: 1}
	post(prefix+"/commands"+reader, selectionJSON{"expected": selectionJSON{"canvas": "1"}, "operations": []selectionJSON{
		{"op": "resize_canvas", "canvas": selectionJSON{"width": 2, "height": 1, "ppi": 72, "color_space": "srgb8"}},
	}}, true, 200)
	post(prefix+"/commands"+reader, selectionJSON{"expected": selectionJSON{"layers": "1"}, "operations": []selectionJSON{
		{"op": "add_layers", "layers": []creativeimagedoc.Layer{layer}},
	}}, true, 200)
	tile := selectionTile(t, router, doc, post)
	manifest := func(format string, width int) any {
		req := selectionJSON{"document_id": doc, "pixel_format": format, "bounds": creativeimagedoc.Bounds{Width: width, Height: 1}}
		if format == "r8" && width == 2 {
			req["put"] = []selectionJSON{{"tx": 0, "ty": 0, "tile_id": tile}}
		}
		return post("image-manifests", req, false, 200)["manifest_id"]
	}
	root := manifest("r8", 2)
	payload := selectionJSON{"kind": "selection", "revision": "3", "canvas_id": project.CanvasID, "document_node_id": node,
		"upload_id": root, "width": 2, "height": 1, "layer_id": id, "face": "image", "session_id": uuid.NewString(), "usage": "limited"}
	path := prefix + "/image-inputs" + reader
	reply := post(path, payload, true, 200)
	input, ok := reply["input_id"].(string)
	if !ok || input == "" || reply["expires_at"] == nil || len(reply) != 2 {
		t.Fatal(reply)
	}
	var actual, usage, session string
	var expires time.Time
	err := account.QueryRow(ctx, "creative_image_edit_inputs", "manifest_id,usage,session_id,expires_at", "id=$2", input).Scan(&actual, &usage, &session, &expires)
	if err != nil || time.Until(expires) < 29*time.Minute || time.Until(expires) > 31*time.Minute || actual != root || usage != "limited" || session != payload["session_id"] {
		t.Fatal(reply, err, actual, usage, session)
	}
	for _, v := range []struct {
		key    string
		value  any
		status int
	}{
		{"revision", "2", 409}, {"face", "mask", 409}, {"width", 1, 409}, {"kind", "asset", 400}, {"usage", "unlimited", 400},
		{"upload_id", manifest("rgba8", 2), 400}, {"upload_id", manifest("r8", 1), 400}, {"session_id", "", 400},
		{"document_node_id", "other", 404}, {"document_id", doc, 400}, {"run_id", "untrusted", 400},
	} {
		invalid := maps.Clone(payload)
		invalid[v.key] = v.value
		post(path, invalid, true, v.status)
	}
	post("documents/"+other.ID+"/image-inputs"+reader, payload, true, 404)
	ref := maps.Clone(payload)
	ref["usage"] = "reference"
	otherInput := post(path, ref, true, 200)["input_id"]
	if otherInput == input {
		t.Fatal("reference and limited inputs must differ")
	}
	testStrokeProtection(t, router, token, doc, id, account)
	post(prefix+"/commands"+reader, selectionJSON{"expected": selectionJSON{"layer:" + id: "3"}, "operations": []selectionJSON{
		{"op": "update_layers", "layers": []selectionJSON{{"id": id, "offset_x": 1}}},
	}}, true, 200)
	post(path, payload, true, 409)
	post(prefix+"/commands"+reader, selectionJSON{"expected": selectionJSON{"layer:" + id: "4", "canvas": "2", "layers": "3"}, "operations": []selectionJSON{{"op": "set_layer_mask", "id": id, "mask": creativeimagedoc.LayerMask{Default: "white", Enabled: true, Density: 1}}}}, true, 200)
	key := uuid.NewString()
	spans := []byte{1, 0, 0, 0, 1, 0}
	digest := sha256.Sum256(spans)
	proof := post(path, selectionJSON{"kind": "evidence", "revision": "5", "read_revision": "4", "sample_revision": "2", "layer_id": id, "face": "mask", "session_id": "tab1", "target_operation_id": key, "coverage": spans, "upload_id": "cov_" + hex.EncodeToString(digest[:])}, true, 200)["input_id"]
	write := selectionJSON{"expected": selectionJSON{"layer:" + id: "5", "canvas": "2", "layer:" + id + ":mask": "5"}, "operations": []selectionJSON{{"op": "set_mask_pixels", "id": id, "manifest_root_id": root, "evidence_id": proof}}}
	post(prefix+"/commands"+reader, write, true, 409)
	saved := selectionPosterKey(t, router, token, key)(prefix+"/commands"+reader, write, true, 200)
	if saved["revision"] != "6" {
		t.Fatal(saved)
	}
	if _, err = account.Update(ctx, "creative_image_edit_inputs", "expires_at=clock_timestamp()-interval '1 second'", "id=$2", input); err != nil {
		t.Fatal(err)
	}
	if _, err = media.CollectGarbage(ctx, account, creativemedia.GCDelete); err != nil {
		t.Fatal(err)
	}
	var seq int64
	if err := account.QueryRow(ctx, "creative_image_evidence", "event_seq", "id=$2 AND expires_at IS NULL AND read_revision=4 AND sample_revision IS NULL", proof).Scan(&seq); err != nil || seq != 7 {
		t.Fatal(err, seq)
	}
	for key, want := range map[any]bool{input: false, otherInput: true} {
		found, err := account.Exists(ctx, "creative_image_edit_inputs", "id=$2", key)
		if err != nil || found != want {
			t.Fatal("selection expiration", key, found, err)
		}
	}

	// The mask is translated one pixel to the right. A mark at canvas
	// x=0 misses the inverse, x=1 protects the actual first byte. Both
	// checks cross a real tile decode outside the database transaction.
	protect := func(at, face string, x byte) {
		t.Helper()
		spans := []byte{x, 0, 0, 0, 1, 0}
		hash := sha256.Sum256(spans)
		key := uuid.NewString()
		proof := post(path, selectionJSON{"kind": "evidence", "revision": at, "read_revision": at,
			"layer_id": id, "face": face, "session_id": "other", "target_operation_id": key, "coverage": spans,
			"upload_id": "cov_" + hex.EncodeToString(hash[:])}, true, 200)["input_id"]
		selectionPosterKey(t, router, token, key)(prefix+"/image-protections"+reader, selectionJSON{
			"layer_id": id, "face": face, "revision": at, "evidence_id": proof}, true, 200)
	}
	history := func(at string, target any, status int) {
		t.Helper()
		body := selectionJSON{"history_source_revision": at,
			"expected":   selectionJSON{"layer:" + id: "5", "canvas": "2", "layer:" + id + ":mask": at},
			"operations": []selectionJSON{{"op": "set_mask_pixels", "id": id, "manifest_root_id": target}}}
		post(prefix+"/commands"+reader, body, true, status)
	}
	protect("6", "image", 1)
	protect("6", "mask", 0)
	history("6", "", 200)
	protect("7", "mask", 1)
	history("7", root, 409)
}

type selectionPost func(string, selectionJSON, bool, int) selectionJSON

func selectionPoster(t *testing.T, router http.Handler, token string) selectionPost {
	return selectionPosterKey(t, router, token, "")
}
func selectionPosterKey(t *testing.T, router http.Handler, token, fixed string) selectionPost {
	return func(path string, payload selectionJSON, command bool, status int) selectionJSON {
		t.Helper()
		key := ""
		if command {
			key = fixed
			if key == "" {
				key = uuid.NewString()
			}
			payload = selectionJSON{"operation_id": key, "client_created_at": time.Now().UTC(), "payload": payload}
		}
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		request := func() selectionJSON {
			t.Helper()
			res := shootPlanningRequest(t, router, "POST", "/api/v1/creative/"+path, token, key, string(body))
			if res.Code != status {
				t.Fatalf("%s expected %d got %d %s", path, status, res.Code, res.Body)
			}
			var reply selectionJSON
			if err := json.Unmarshal(res.Body.Bytes(), &reply); err != nil {
				t.Fatal(err)
			}
			return reply
		}
		reply := request()
		if command && (strings.Contains(path, "/image-inputs") || strings.Contains(path, "/image-protections") || strings.Contains(path, "/image-run-decisions") || strings.Contains(path, "/image-resolutions")) && status == 200 && !reflect.DeepEqual(reply, request()) {
			t.Fatal("replay mismatch", path)
		}
		return reply
	}
}

func selectionTile(t *testing.T, router http.Handler, doc string, post selectionPost) any {
	t.Helper()
	raw, err := os.ReadFile("../../creativeimagedoc/testdata/lti1_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v []struct {
		Hash string `json:"sha256"`
		Wire string `json:"wire_hex"`
	}
	if err = json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	wire, err := hex.DecodeString(v[1].Wire)
	if err != nil {
		t.Fatal(err)
	}
	item := selectionJSON{"pixel_format": "r8", "width": 2, "height": 1, "declared_size": len(wire), "tile_hash": v[1].Hash}
	first := func(r selectionJSON) selectionJSON { return r["items"].([]any)[0].(selectionJSON) }
	upload := first(post("image-tiles/uploads", selectionJSON{"document_id": doc, "items": []selectionJSON{item}}, true, 200))
	res := httptest.NewRecorder()
	router.ServeHTTP(res, httptest.NewRequest("PUT", upload["part"].(selectionJSON)["url"].(string), bytes.NewReader(wire)))
	if res.Code != 200 {
		t.Fatal(res.Code, res.Body)
	}
	return first(post("image-tiles/uploads/complete", selectionJSON{"upload_ids": []any{upload["upload_id"]}}, true, 200))["tile_id"]
}

func testStrokeProtection(t *testing.T, router http.Handler, token, doc, layer string, account store.AccountScope) {
	t.Helper()
	ctx := t.Context()
	prefix := "documents/" + doc + "/"
	const reader = "?image_render=adjustments-v2"
	post := selectionPoster(t, router, token)
	stage := func(key string, spans []byte, status int) any {
		hash := sha256.Sum256(spans)
		return post(prefix+"image-inputs"+reader, selectionJSON{"kind": "evidence", "revision": "3", "read_revision": "3",
			"layer_id": layer, "face": "image", "session_id": "tab1", "target_operation_id": key, "coverage": spans,
			"upload_id": "cov_" + hex.EncodeToString(hash[:])}, true, status)["input_id"]
	}
	valid := []byte{0, 0, 0, 0, 1, 0}
	key := uuid.NewString()
	for _, invalid := range [][]byte{{}, {0, 0, 0, 0, 0, 0}, {1, 0, 0, 0, 2, 0}, append(append([]byte{}, valid...), valid...)} {
		stage(key, invalid, 400)
	}
	ref := stage(key, valid, 200)
	protect := prefix + "image-protections" + reader
	body := selectionJSON{"layer_id": layer, "face": "image", "revision": "3", "evidence_id": ref}
	post(protect, body, true, 409)
	fixed := selectionPosterKey(t, router, token, key)
	mismatch := maps.Clone(body)
	mismatch["face"] = "mask"
	fixed(protect, mismatch, true, 409)
	expired := stage(key, valid, 200)
	if _, err := account.Update(ctx, "creative_image_evidence", "expires_at=clock_timestamp()-interval '1 second'", "id=$2", expired); err != nil {
		t.Fatal(err)
	}
	mismatch = maps.Clone(body)
	mismatch["evidence_id"] = expired
	for _, collected := range []bool{false, true} {
		if collected {
			if _, err := account.Delete(ctx, "creative_image_evidence", "id=$2", expired); err != nil {
				t.Fatal(err)
			}
		}
		reply := fixed(protect, mismatch, true, 409)
		problem, _ := reply["error"].(selectionJSON)
		details, _ := problem["details"].(selectionJSON)
		if problem["code"] != "image_resolution_stale" || details["evidence_expired"] != true {
			t.Errorf("expired proof after GC=%v: %v", collected, reply)
		}
	}
	nextKey := uuid.NewString()
	stale := stage(nextKey, valid, 200)
	result := fixed(protect, body, true, 200)
	if result["seq"] != "4" || result["revision"] != "3" {
		t.Fatal(result)
	}
	mismatch["evidence_id"] = stale
	selectionPosterKey(t, router, token, nextKey)(protect, mismatch, true, 409)
	fixed(prefix+"commands"+reader, selectionJSON{"expected": selectionJSON{"layer:" + layer: "3"}, "operations": []selectionJSON{{"op": "update_layers", "layers": []selectionJSON{{"id": layer, "name": "错误写入"}}}}}, true, 409)
	var seq int64
	if err := account.QueryRow(ctx, "creative_image_evidence", "event_seq", "id=$2 AND expires_at IS NULL", ref).Scan(&seq); err != nil || seq != 4 {
		t.Fatal(err, seq)
	}
}
