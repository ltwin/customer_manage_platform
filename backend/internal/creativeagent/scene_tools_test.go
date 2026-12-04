package creativeagent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/creativeskill"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const testPillarCode = `export const params = { height: { type: 'number', default: 1, min: 0.5, max: 4 } }
export default function build({ params, THREE, lib }) { return new THREE.Group() }`

var testPillarModule = json.RawMessage(`{"params_schema":{"height":{"type":"number","default":1,"min":0.5,"max":4,"label":"高度"}},"params":{"height":2},"mount":"floor"}`)

func testManifest(t *testing.T) creativeglb.Manifest {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "creativeglb", "testdata", "basic.glb"))
	if err != nil {
		t.Fatal(err)
	}
	m, err := creativeglb.Inspect(raw, creativeglb.DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	return m
}

// stageUpload leaves a staged upload as the media worker would: a model in its
// staged form, or an image.
func (f *fixture) stageUpload(kind string) string {
	f.t.Helper()
	blob, upload := "ccbl_"+uuid.NewString(), "ccup_"+uuid.NewString()
	mime := map[string]string{"model": "model/gltf-binary", "image": "image/png"}[kind]
	if _, err := f.db.Exec(`INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,state,verified_at)
 VALUES($1,$2,'local','creative-v2/'||$2||'/blobs/'||$1,'v1','sha256-'||repeat('1',64),100,$3,'ready',clock_timestamp())`, blob, f.alice.AccountID(), mime); err != nil {
		f.t.Fatal(err)
	}
	draft := creativecontent.Draft{Kind: kind}
	if kind == "model" {
		payload, err := json.Marshal(map[string]any{"format": "glb", "manifest": testManifest(f.t)})
		if err != nil {
			f.t.Fatal(err)
		}
		draft.Payload.Model = payload
	}
	if err := f.alice.WithTxScope(f.t.Context(), func(tx store.TxAccountScope) error {
		_, err := creativecontent.WriteMediaAndRetain(f.t.Context(), tx, draft, []creativecontent.ObjectBinding{{Role: "original", BlobID: blob}}, func(r creativecontent.Revision) error {
			return tx.Insert(f.t.Context(), "creative_upload_candidates", []string{"id", "upload_id", "content_id", "content_revision_id", "state", "reason", "target_snapshot", "original_name", "declared_kind", "expires_at"},
				"ccuc_"+uuid.NewString(), upload, r.ContentID, r.ID, "pending", "staged", json.RawMessage(`{"kind":"staged"}`), "m", kind, "2100-01-01T00:00:00Z")
		})
		return err
	}); err != nil {
		f.t.Fatal(err)
	}
	return upload
}

// hostCompletes is a render host taking the next job and finishing it: a bake
// with staged uploads, a screenshot of the current revision, or the failure
// it is given.
func (f *fixture) hostCompletes(failure ...string) creativescene.CompleteResponse {
	f.t.Helper()
	claimed, err := creativescene.Claim(f.t.Context(), f.alice, creativescene.ClaimInput{EditorSessionID: "tab_0123456789abcdef"})
	if err != nil || claimed == nil {
		f.t.Fatalf("claim %+v %v", claimed, err)
	}
	in := map[string]any{"job_id": claimed.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded"}
	switch {
	case len(failure) == 2:
		in["outcome"], in["error"] = "failed", map[string]any{"code": failure[0], "message": failure[1]}
	case claimed.Kind == string(creativescene.KindBakeModel):
		in["bake"] = map[string]any{"glb_upload_id": f.stageUpload("model"), "thumbnail_upload_id": f.stageUpload("image"), "manifest": testManifest(f.t), "module": testPillarModule}
	default:
		var revision int64
		if err := f.db.QueryRow(`SELECT revision FROM creative_documents WHERE id=$1`, claimed.DocumentID).Scan(&revision); err != nil {
			f.t.Fatal(err)
		}
		if claimed.Kind == string(creativescene.KindExportShots) {
			var req creativescene.ExportRequest
			if err := json.Unmarshal(claimed.Request, &req); err != nil {
				f.t.Fatal(err)
			}
			var shots []any
			rows, key := req.CameraObjectIDs, "camera_object_id"
			if len(req.MarkerIDs) > 0 {
				rows, key = req.MarkerIDs, "marker_id"
			}
			for _, row := range rows {
				var images []any
				for _, pass := range req.Passes {
					images = append(images, map[string]any{"pass": pass, "upload_id": f.stageUpload("image")})
				}
				shotRow := map[string]any{key: row, "images": images}
				if len(req.MarkerIDs) == 0 && req.Frame != nil {
					shotRow["frame"] = *req.Frame
				}
				shots = append(shots, shotRow)
			}
			in["export"] = map[string]any{"scene_revision": strconv.FormatInt(revision, 10), "shots": shots}
			break
		}
		in["render"] = map[string]any{"image_upload_id": f.stageUpload("image"), "scene_revision": strconv.FormatInt(revision, 10)}
	}
	cmd := command(f.t, in)
	receipt, err := creativescene.Complete(f.t.Context(), f.alice, cmd)
	if err != nil {
		f.t.Fatalf("complete %s: %v", claimed.Kind, err)
	}
	var out creativescene.CompleteResponse
	if err := json.Unmarshal(receipt.Outcome.Response, &out); err != nil {
		f.t.Fatal(err)
	}
	return out
}

// visualScene is a fixture whose model sees images, with the scene waiter
// registered, a conversation whose consent lets the canvas and images leave,
// and an empty scene.
func visualScene(t *testing.T, imageInput bool) (*fixture, Conversation, Consent, string) {
	t.Helper()
	f := setup(t)
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	model.Capability.ImageInput = imageInput
	models, err := llmgateway.NewCatalog("scene-test", model.Price.Currency, []llmgateway.ModelConfig{model})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := llmgateway.New(llmgateway.Config{Catalog: models, Providers: map[llmgateway.ProviderKey]llmgateway.Provider{llmgateway.ProviderOpenAICompatible: f.vendor},
		Credential: func(string) (string, bool) { return "test", true }, DefaultBudget: llmgateway.BudgetPolicy{MonthlyLimitMicros: 20_000_000, MonthlyTokenLimit: 5_000_000}})
	if err != nil {
		t.Fatal(err)
	}
	if f.service, err = NewService(gateway, models, f.skills); err != nil {
		t.Fatal(err)
	}
	f.service.SetImageReader(testImageReader{})
	creativescene.SetJobWaiterForTest(t, f.service.SceneJobWaiter())
	f.queue()
	c := f.conversation(f.alice, f.canvasID)
	consent := f.accountConsent(f.alice, false)
	return f, c, consent, f.sceneDocument()
}

func sceneCall(id, name string, args map[string]any) llmgateway.ToolCall {
	raw, _ := json.Marshal(args)
	return llmgateway.ToolCall{ID: id, Name: name, Arguments: raw}
}

// lastTool is the newest tool result the request carries, decoded.
func lastTool(r llmgateway.ProviderRequest) map[string]any {
	messages := r.Chat.Messages
	for i := len(messages) - 1; i >= 0; i-- {
		if messages[i].Role != llmgateway.RoleTool {
			continue
		}
		for _, b := range messages[i].Blocks {
			if b.Kind == llmgateway.BlockText {
				var out map[string]any
				_ = json.Unmarshal([]byte(b.Text), &out)
				return out
			}
		}
	}
	return nil
}

func hasImage(r llmgateway.ProviderRequest) (bool, string) {
	for _, m := range r.Chat.Messages {
		for i, b := range m.Blocks {
			if b.Image != nil && i > 0 {
				return true, m.Blocks[i-1].Text
			}
		}
	}
	return false, ""
}

func toolNames(r llmgateway.ProviderRequest) []string {
	var out []string
	for _, t := range r.Chat.Tools {
		out = append(out, t.Name)
	}
	return out
}

func identityAt(x float64) map[string]any {
	return map[string]any{"position": []float64{x, 0, 0}, "rotation": []float64{0, 0, 0, 1}, "scale": []float64{1, 1, 1}}
}

// script answers model call n with the turn the test wants, and keeps what
// each request carried.
type script struct {
	mu    sync.Mutex
	seen  []llmgateway.ProviderRequest
	turns []func(r llmgateway.ProviderRequest) llmgateway.Result
}

func (s *script) answer(_ context.Context, r llmgateway.ProviderRequest, n int) (llmgateway.Result, error) {
	s.mu.Lock()
	s.seen = append(s.seen, r)
	s.mu.Unlock()
	if n > len(s.turns) {
		return scriptedResult(r), nil
	}
	return s.turns[n-1](r), nil
}

func (s *script) request(n int) llmgateway.ProviderRequest {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seen[n-1]
}

func (f *fixture) objectsOf(doc string) []creativescene.Object {
	f.t.Helper()
	var raw []byte
	if err := f.db.QueryRow(`SELECT r.payload->'scene'->'objects' FROM creative_documents d JOIN creative_content_revisions r ON r.id=d.content_revision_id AND r.account_id=d.account_id WHERE d.id=$1`, doc).Scan(&raw); err != nil {
		f.t.Fatal(err)
	}
	var out []creativescene.Object
	if err := json.Unmarshal(raw, &out); err != nil {
		f.t.Fatal(err)
	}
	return out
}

// AC-1 and AC-3: the assistant reads the scene, bakes a model on the page,
// moves it once written, and looks at a screenshot in its next request.
func TestTheAssistantBuildsASceneAndLooksAtIt(t *testing.T) {
	f, c, consent, doc := visualScene(t, true)
	var placed string
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("b", writeModelTool, map[string]any{"document_id": doc, "based_on_revision": lastTool(r)["revision"],
				"target": map[string]any{"add": map[string]any{"name": "石柱", "transform": identityAt(0)}}, "code": testPillarCode, "params": map[string]any{"height": 3}, "name_hint": "哥特式石柱"}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			placed = lastTool(r)["object_ids"].([]any)[0].(string)
			return scriptedResult(r, sceneCall("c", editSceneTool, map[string]any{"document_id": doc, "based_on_revision": 1,
				"operations": []any{map[string]any{"op": "update_objects", "updates": []any{map[string]any{"object_id": placed, "transform": identityAt(4)}}}}}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("d", renderViewTool, map[string]any{"document_id": doc, "preset": "overview"}))
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "搭一根石柱"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunWaitingClient {
		t.Fatalf("after write_model: %s %s", got.State, got.ErrorCode)
	}
	if resp := f.hostCompletes(); resp.State != creativescene.JobSucceeded {
		t.Fatalf("bake %+v", resp)
	}
	if got := f.resume(run.ID); got.State != RunWaitingClient {
		t.Fatalf("after render_view: %s %s", got.State, got.ErrorCode)
	}
	if resp := f.hostCompletes(); resp.State != creativescene.JobSucceeded {
		t.Fatalf("render %+v", resp)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("finished %s %s", got.State, got.ErrorCode)
	}

	baked := lastTool(s.request(3))
	if baked["status"] != "succeeded" || baked["triangles"] == nil || baked["size_m"] == nil || baked["written_revision"] == nil {
		t.Fatalf("write_model result %v", baked)
	}
	shot := lastTool(s.request(5))
	// A clay screenshot has no exposure to report.
	if shot["image_revision_id"] == nil || shot["scene_revision"] == nil || shot["exposure"] != nil {
		t.Fatalf("render_view result %v", shot)
	}
	if ok, label := hasImage(s.request(5)); !ok || !strings.Contains(label, "render_view 截图") {
		t.Fatalf("screenshot not in the next request (label %q)", label)
	}
	var moved bool
	for _, o := range f.objectsOf(doc) {
		if o.ID == placed {
			moved = o.Kind == creativescene.KindModelInstance && o.Transform.Position[0] == 4
		}
	}
	if !moved {
		t.Fatalf("model %s not placed and moved: %+v", placed, f.objectsOf(doc))
	}
	if n := f.count("creative_document_revisions", "document_id=$1 AND run_id=$2 AND actor_kind='agent'", doc, run.ID); n != 2 {
		t.Fatalf("revisions written by the run: %d", n)
	}

	// AC-3: a later run whose screenshot can no longer be read is told so in
	// words and carries on.
	f.service.SetImageReader(&unreadableImages{})
	f.vendor.script = s.answer
	next, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "再看看"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(next.ID); got.State != RunSucceeded {
		t.Fatalf("later run %s %s", got.State, got.ErrorCode)
	}
	last := s.request(len(s.seen))
	if ok, _ := hasImage(last); ok || !strings.Contains(f.vendor.sentText(len(s.seen)-1), "这张图片已无法读取") {
		t.Fatalf("reclaimed screenshot:\n%s", f.vendor.sentText(len(s.seen)-1))
	}
}

// AC-2: a compile error comes back as the call's failure with the page's
// message, nothing is written, and the assistant tries again.
func TestACompileErrorIsTheAssistantsToFix(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	add := func(id, code string) func(llmgateway.ProviderRequest) llmgateway.Result {
		return func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall(id, writeModelTool, map[string]any{"document_id": doc, "based_on_revision": 1,
				"target": map[string]any{"add": map[string]any{"name": "柱", "transform": identityAt(0)}}, "code": code}))
		}
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{add("a", "export default 1 +"), add("b", testPillarCode)}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "搭一根柱子"})
	if err != nil {
		t.Fatal(err)
	}
	f.resume(run.ID)
	if resp := f.hostCompletes("compile_error", "第 1 行：Unexpected end of input"); resp.State != creativescene.JobFailed {
		t.Fatalf("failed bake %+v", resp)
	}
	if n := f.count("creative_document_revisions", "document_id=$1 AND run_id=$2", doc, run.ID); n != 0 {
		t.Fatalf("a failed bake wrote %d revisions", n)
	}
	f.resume(run.ID)
	failed := lastTool(s.request(2))
	if failed["status"] != "failed" || !strings.Contains(failed["error"].(map[string]any)["message"].(string), "第 1 行") || failed["error"].(map[string]any)["code"] != "compile_error" {
		t.Fatalf("compile error result %v", failed)
	}
	var state string
	if err := f.db.QueryRow(`SELECT state FROM creative_agent_steps WHERE run_id=$1 AND kind='tool' ORDER BY ordinal LIMIT 1`, run.ID).Scan(&state); err != nil || state != "failed" {
		t.Fatalf("failed call's step %s %v", state, err)
	}
	f.hostCompletes()
	if got := f.resume(run.ID); got.State != RunSucceeded || lastTool(s.request(3))["status"] != "succeeded" {
		t.Fatalf("repaired run %s, result %v", got.State, lastTool(s.request(3)))
	}
}

// B1 at the tool: a write based on an old read conflicts with what the
// photographer did since, even after another write of the run succeeded.
func TestEditSceneConflictsWithAMoveItNeverSaw(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	p, q := sceneObjectID("pillarP"), sceneObjectID("pillarQ")
	f.addPillar(creativedocument.Photographer, doc, p, "柱 P", 10)
	move := func(id string, x float64, base any) map[string]any {
		return map[string]any{"document_id": doc, "based_on_revision": base,
			"operations": []any{map[string]any{"op": "update_objects", "updates": []any{map[string]any{"object_id": id, "transform": identityAt(x)}}}}}
	}
	var read any
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			read = lastTool(r)["revision"]
			f.movePillar(creativedocument.Photographer, doc, p, 3)
			return scriptedResult(r, sceneCall("b", editSceneTool, map[string]any{"document_id": doc, "based_on_revision": read,
				"operations": []any{map[string]any{"op": "add_objects", "objects": []any{map[string]any{"id": q, "kind": "primitive", "name": "柱 Q", "parent_id": nil, "order": 11,
					"transform": identityAt(1), "visible": true, "locked": false, "primitive": map[string]any{"builtin": "box@1"}}}}}}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("c", editSceneTool, move(p, 9, read)))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("d", editSceneTool, move(p, 9, lastTool(r)["revision"])))
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "把柱 P 挪到 9 米"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run %s %s", got.State, got.ErrorCode)
	}
	if added := lastTool(s.request(3)); added["written_revision"] == nil {
		t.Fatalf("add Q %v", added)
	}
	conflict := lastTool(s.request(4))
	entries, _ := conflict["conflicts"].([]any)
	if conflict["status"] != "conflict" || len(entries) != 1 || entries[0].(map[string]any)["changed_by"] != "创作者" || conflict["changes_since"] == nil || conflict["revision"] == nil {
		t.Fatalf("conflict %v", conflict)
	}
	var states []string
	rows, err := f.db.Query(`SELECT state FROM creative_agent_steps WHERE run_id=$1 AND kind='tool' ORDER BY ordinal`, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var st string
		if err := rows.Scan(&st); err != nil {
			t.Fatal(err)
		}
		states = append(states, st)
	}
	_ = rows.Close()
	if !slices.Equal(states, []string{"succeeded", "succeeded", "failed", "succeeded"}) {
		t.Fatalf("steps %v", states)
	}
	for _, o := range f.objectsOf(doc) {
		if o.ID == p && o.Transform.Position[0] != 9 {
			t.Fatalf("P at %v", o.Transform.Position)
		}
	}
}

// AC-7: a bake that conflicted is written by retry_job_id without baking
// again; two retries of it in one turn write once.
func TestRetryJobIDWritesTheConflictedBakeOnce(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	var placed string
	var retryJob, head any
	retry := func(id string) llmgateway.ToolCall {
		return sceneCall(id, writeModelTool, map[string]any{"document_id": doc, "based_on_revision": head, "retry_job_id": retryJob,
			"target": map[string]any{"replace": map[string]any{"object_id": placed}}})
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", writeModelTool, map[string]any{"document_id": doc, "based_on_revision": 1,
				"target": map[string]any{"add": map[string]any{"name": "柱", "transform": identityAt(0)}}, "code": testPillarCode}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			placed = lastTool(r)["object_ids"].([]any)[0].(string)
			return scriptedResult(r, sceneCall("b", writeModelTool, map[string]any{"document_id": doc, "based_on_revision": lastTool(r)["written_revision"],
				"target": map[string]any{"replace": map[string]any{"object_id": placed}}, "code": testPillarCode, "params": map[string]any{"height": 4}}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			conflict := lastTool(r)
			retryJob, head = conflict["retry_job_id"], conflict["revision"]
			return scriptedResult(r, retry("c"), retry("d"))
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "搭一根柱子再加高"})
	if err != nil {
		t.Fatal(err)
	}
	f.resume(run.ID)
	f.hostCompletes()
	f.resume(run.ID)
	// While it bakes, the photographer gives the instance a material.
	f.writeScene(creativedocument.Photographer, doc, []string{"object:" + placed + ":content"}, map[string]any{"op": "update_objects",
		"updates": []any{map[string]any{"object_id": placed, "material_slots": map[string]any{"body": map[string]any{"preset": "stone@1", "params": map[string]any{}}}}}})
	if resp := f.hostCompletes(); resp.State != creativescene.JobFailed {
		t.Fatalf("conflicting bake %+v", resp)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run %s %s", got.State, got.ErrorCode)
	}
	conflict := lastTool(s.request(3))
	if conflict["status"] != "conflict" || conflict["retry_job_id"] == nil || conflict["changes_since"] == nil {
		t.Fatalf("bake conflict %v", conflict)
	}
	if n := f.count("creative_scene_jobs", "run_id=$1", run.ID); n != 2 {
		t.Fatalf("a retry made a job: %d jobs", n)
	}
	var results []string
	rows, err := f.db.Query(`SELECT state, output->>'result' FROM creative_agent_steps WHERE run_id=$1 AND kind='tool' ORDER BY ordinal OFFSET 2`, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var st, out string
		if err := rows.Scan(&st, &out); err != nil {
			t.Fatal(err)
		}
		results = append(results, st+" "+out)
	}
	_ = rows.Close()
	slices.Sort(results)
	if len(results) != 2 || !strings.HasPrefix(results[0], "failed") || !strings.Contains(results[0], "已被使用") || !strings.HasPrefix(results[1], "succeeded") {
		t.Fatalf("two retries: %v", results)
	}
}

// render_view is offered only to a model that can see images.
func TestRenderViewNeedsAModelThatSeesImages(t *testing.T) {
	for _, imageInput := range []bool{false, true} {
		f, c, consent, _ := visualScene(t, imageInput)
		s := &script{}
		f.vendor.script = s.answer
		run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "看看场景"})
		if err != nil {
			t.Fatal(err)
		}
		f.resume(run.ID)
		names := toolNames(s.request(1))
		if !slices.Contains(names, readSceneTool) || !slices.Contains(names, editSceneTool) || !slices.Contains(names, writeModelTool) || slices.Contains(names, renderViewTool) != imageInput {
			t.Fatalf("image input %v: tools %v", imageInput, names)
		}
	}
}

// A write recovered after it committed, before its result was recorded,
// answers from its receipt instead of writing twice.
func TestSceneWritesReplayTheirReceipt(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	f.vendor.script = (&script{}).answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "加一根柱子"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	execution, err := f.service.newRunExecution(t.Context(), f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	args, _ := json.Marshal(map[string]any{"document_id": doc, "based_on_revision": 1, "operations": []any{map[string]any{"op": "add_objects", "objects": []any{map[string]any{
		"kind": "primitive", "name": "柱", "primitive": map[string]any{"builtin": "box@1"}}}}}})
	first, err := execution.runtime.editScene(t.Context(), "step-replayed", string(args))
	if err != nil {
		t.Fatal(err)
	}
	again, err := execution.runtime.editScene(t.Context(), "step-replayed", string(args))
	if err != nil {
		t.Fatal(err)
	}
	var a, b map[string]any
	if json.Unmarshal(first.(json.RawMessage), &a) != nil || json.Unmarshal(again.(json.RawMessage), &b) != nil || fmt.Sprint(a) != fmt.Sprint(b) {
		t.Fatalf("replay answered %s, first %s", again, first)
	}
	ids, _ := a["added_object_ids"].([]any)
	if len(ids) != 1 || len(f.objectsOf(doc)) != 2 {
		t.Fatalf("generated object not preserved by replay: %v", a)
	}
	if n := f.count("creative_document_revisions", "document_id=$1 AND run_id=$2", doc, run.ID); n != 1 {
		t.Fatalf("revisions after a replay: %d", n)
	}
	// Pre-upgrade legacy payload (with removed shot key) replays stored receipt before strictArguments.
	legacyArgs, _ := json.Marshal(map[string]any{"document_id": doc, "based_on_revision": 1, "shot": "smk_000000000000000000001", "operations": []any{}})
	replayedLegacy, err := execution.runtime.editScene(t.Context(), "step-replayed", string(legacyArgs))
	if err != nil {
		t.Fatalf("legacy receipt replay failed: %v", err)
	}
	var replayedMap map[string]any
	if json.Unmarshal(replayedLegacy.(json.RawMessage), &replayedMap) != nil || fmt.Sprint(a) != fmt.Sprint(replayedMap) {
		t.Fatalf("legacy receipt replay mismatch: %s vs %s", replayedLegacy, first)
	}
}

func TestSceneToolsRejectRemovedShotAndNullFrame(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	f.vendor.script = (&script{}).answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "检查参数校验"})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	execution, err := f.service.newRunExecution(t.Context(), f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := execution.runtime.readScene(t.Context(), `{"document_id":"`+doc+`","shot":"smk_000000000000000000001"}`); err == nil || !strings.Contains(err.Error(), "shot 参数已移除") {
		t.Fatalf("read_scene with shot = %v", err)
	}
	if _, err := execution.runtime.readScene(t.Context(), `{"document_id":"`+doc+`","frame":null}`); err == nil || !strings.Contains(err.Error(), "不能为 null") {
		t.Fatalf("read_scene with null frame = %v", err)
	}
	if _, err := execution.runtime.editScene(t.Context(), "step-bad-shot", `{"document_id":"`+doc+`","based_on_revision":1,"shot":"smk_000000000000000000001","operations":[]}`); err == nil || !strings.Contains(err.Error(), "shot 参数已移除") {
		t.Fatalf("edit_scene with shot = %v", err)
	}
	if _, err := execution.runtime.editScene(t.Context(), "step-null-frame", `{"document_id":"`+doc+`","based_on_revision":1,"frame":null,"operations":[]}`); err == nil || !strings.Contains(err.Error(), "frame 不能为 null") {
		t.Fatalf("edit_scene with null frame = %v", err)
	}
	if _, err := execution.runtime.editScene(t.Context(), "step-null-preserve", `{"document_id":"`+doc+`","based_on_revision":1,"frame":10,"preserve_frames":null,"operations":[]}`); err == nil || !strings.Contains(err.Error(), "preserve_frames 不能为 null") {
		t.Fatalf("edit_scene with null preserve_frames = %v", err)
	}
	beforeRead, err := execution.runtime.readScene(t.Context(), `{"document_id":"`+doc+`"}`)
	if err != nil {
		t.Fatal(err)
	}
	beforeRev := beforeRead.(creativescene.SceneRead).Revision
	nullElemArgs := fmt.Sprintf(`{"document_id":%q,"based_on_revision":%d,"frame":10,"preserve_frames":[null],"operations":[{"op":"set_render","render":{"exposure_ev":1.5}}]}`, doc, beforeRev)
	if _, err := execution.runtime.editScene(t.Context(), "step-null-preserve-elem", nullElemArgs); err == nil || !strings.Contains(err.Error(), "preserve_frames 不能包含 null") {
		t.Fatalf("edit_scene with [null] preserve_frames = %v", err)
	}
	afterRead, err := execution.runtime.readScene(t.Context(), `{"document_id":"`+doc+`"}`)
	if err != nil {
		t.Fatal(err)
	}
	if afterRev := afterRead.(creativescene.SceneRead).Revision; afterRev != beforeRev {
		t.Fatalf("refused preserve_frames:[null] advanced revision from %d to %d", beforeRev, afterRev)
	}
	if _, err := execution.runtime.exportShots(t.Context(), "step-null-exp-frame", `{"document_id":"`+doc+`","frame":null}`); !errors.Is(err, errToolArguments) {
		t.Fatalf("export_shots with null frame = %v, want errToolArguments", err)
	}
}

// A scene call that does not decode is answered with the field to fix, never
// with the generation tool's words about image references (a light written
// with fields the format lacked was told it had too many images). Names from
// before v7 are such fields now.
func TestABadSceneCallSaysWhatToFix(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	lantern := map[string]any{"id": sceneObjectID("lantern"), "kind": "light", "name": "灯笼暖光", "parent_id": nil, "order": 2, "visible": true, "locked": false,
		"transform": identityAt(0), "light": map[string]any{"type": "point", "color": "#ffaa55", "intensity": 35, "range_m": 20}}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("b", editSceneTool, map[string]any{"document_id": doc, "based_on_revision": lastTool(r)["revision"],
				"operations": []any{map[string]any{"op": "add_objects", "objects": []any{lantern}}}}))
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "加一盏灯笼的暖光"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run %s %s", got.State, got.ErrorCode)
	}
	refused := lastTool(s.request(3))
	if message, _ := refused["message"].(string); refused["code"] != "creative_tool_refused" || !strings.Contains(message, "objects[0].light 没有字段 range_m") || strings.Contains(message, "图片") {
		t.Fatalf("refusal %v", refused)
	}
}

// AC-7: the assistant reads the three.js fields, their defaults, the local
// −Z facing and merge-by-key in edit_scene, and none of the old names.
func TestEditSceneDescribesThreejsFields(t *testing.T) {
	info, err := (&sceneTool{name: editSceneTool}).Info(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"light 字段同 three.js", "distance", "decay（默认 2）", "angle（弧度，光锥半角，≤π/2，默认 π/3）", "penumbra", "radius_m（发光球半径，0…10 米，默认 0.1", "angular_diameter_deg（角直径，0…30 度，默认 0.545）", "type:directional|point|spot|area", "shape:rectangle|ellipse", "width、height（0.01…20 米，默认 0.25，随物件的世界缩放变化", "亮度 cd/m²（默认 10000）", "按等效发光强度换算", "只有 type 必填",
		"坎德拉", "局部 −Z", "near, far, label, ", "focus_object_id", "均可省略（默认 35、[36,24]、3:2、0.1、1000", "look_at:[x,y,z]", "视场角按画面长边", "fog:{color, near, far}", "0 朝 +Z、90 朝 +X", "light、camera、volume 按键合并",
		"material_slots 按槽位合并，写 null 清除", "仅 roughness/metalness/ao 可加 channel?:r|g|b|a 默认 r", "stone_brick@1 石砖(brick_size 0.05–2m", "暂无内置 HDRI", "exposure_ev?:-10…10（物理天空以外的曝光补偿）", "engine?:workbench|realtime_gi, resolution?:1k|2k|4k|8k}}（按键合并）", "mode:lit 回看"} {
		if !strings.Contains(info.Desc, want) {
			t.Errorf("edit_scene does not say %q", want)
		}
	}
	for _, old := range []string{"range_m", "angle_deg", "near_m", "far_m", "整体替换", "七个字段", "暂不显示", "先别花调用打光", "{kind:hdri", "屏幕空间的间接光", "约 2.2", "load_skill"} {
		if strings.Contains(info.Desc, old) {
			t.Errorf("edit_scene still says %q", old)
		}
	}
}

func TestRenderAndExportOfferTheLitLook(t *testing.T) {
	render, err := (&sceneTool{name: renderViewTool}).Info(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	export, err := (&sceneTool{name: exportShotsTool}).Info(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	js, err := render.ToJSONSchema()
	if err != nil {
		t.Fatal(err)
	}
	renderParams, err := json.Marshal(js)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(renderParams), `"mode":{"enum":["clay","lit"]`) || !strings.Contains(render.Desc, "mode:lit") || strings.Contains(render.Desc, "暂不渲染") {
		t.Errorf("render_view: %s %s", render.Desc, renderParams)
	}
	if !strings.Contains(export.Desc, "lit（材质光照") {
		t.Errorf("export_shots: %s", export.Desc)
	}
}

// AC-R2-7: the assistant reads how to pick the renderer and the output
// resolution in set_render, and that render_view and export_shots follow them.
func TestSceneToolsDescribeRendererAndResolution(t *testing.T) {
	descs := map[string][]string{
		editSceneTool: {"engine?:workbench|realtime_gi", "resolution?:1k|2k|4k|8k", "只作用于材质光照", "realtime_gi 是实时 GI", "更慢", "path_tracing 还不能选",
			"只决定 export_shots 导出图的长边", "4k 4096", "由创作者决定是否调整分辨率"},
		renderViewTool:  {"mode:lit 按场景的渲染器（render.engine）画", "素模按工作台", "长边 1024", "比工作台慢"},
		exportShotsTool: {"材质光照按场景的渲染器，白模和线稿按工作台", "长边按 render.resolution（缺省 2k 即 2048）", "透明背景的白模、材质光照以及线稿在 1K 至 8K 均为无损 PNG", "4K、8K 的不透明白模和材质光照为 JPEG"},
	}
	for name, wants := range descs {
		info, err := (&sceneTool{name: name}).Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range wants {
			if !strings.Contains(info.Desc, want) {
				t.Errorf("%s does not say %q", name, want)
			}
		}
		if strings.Contains(info.Desc, "（长边 2048）") {
			t.Errorf("%s still fixes the long side at 2048", name)
		}
	}
}

// AC-W1-5: clay is the fixed studio light whatever the environment; the
// sky, sun, ambient, fog and lights only light lit (W1 scene-display-look).
func TestSceneToolsSayClayIsTheStudioLight(t *testing.T) {
	descs := map[string][]string{
		editSceneTool:   {"clay 是素模，用固定的工作室光", "不受天空、太阳、环境光、雾和灯光物件影响", "环境只作用于 lit"},
		renderViewTool:  {"mode:clay 素模（固定的工作室光，不受环境和灯光影响）"},
		exportShotsTool: {"clay（白模：固定的工作室光，不受环境和灯光影响"},
	}
	for name, wants := range descs {
		info, err := (&sceneTool{name: name}).Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range wants {
			if !strings.Contains(info.Desc, want) {
				t.Errorf("%s does not say %q", name, want)
			}
		}
		if strings.Contains(info.Desc, "只有程序天空的太阳、纯色天空、环境光和雾生效") {
			t.Errorf("%s still says clay follows the environment", name)
		}
	}
}

// W2 scene-physical-sky (AC-W2-10): the physical sky, the exposure and the
// sun reference as the assistant is told them (hard contracts in tools;
// atmosphere presets and EV100 reference tables live in scene-fundamentals).
func TestSceneToolsDescribeThePhysicalSky(t *testing.T) {
	descs := map[string][]string{
		editSceneTool: {
			"kind:physical", "sun_mode:location", "地点三项（latitude_deg、longitude_deg、timezone）一起写或都不写", "IANA 时区名，大小写与时区库一致", "date:\"YYYY-MM-DD\"（必填）", "local_time:\"HH:MM\"",
			"north_azimuth_deg", "不能带 turbidity、color",
			"sun_strength:0…10", "sun_temperature_k:2000…12000", "物理天空下天空光由大气算出，环境光不生效",
			"exposure_ev100?:-10…20", "iso:25…102400", "shutter_s:1/8000…30",
			"太阳参考", "scene_azimuth_deg",
		},
		readSceneTool:  {"带 sun（太阳参考"},
		renderViewTool: {"临时视点和预设取景按 render 的曝光设置"},
	}
	for name, wants := range descs {
		info, err := (&sceneTool{name: name}).Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range wants {
			if !strings.Contains(info.Desc, want) {
				t.Errorf("%s does not say %q", name, want)
			}
		}
	}
}

// W3: the night sky's fields, the moon reference and, from Epic revision v5,
// the automatic exposure that makes a night need no exposure change (hard
// contracts stay in tools; recipes live in scene-fundamentals).
func TestSceneToolsDescribeTheNightAndTheExposure(t *testing.T) {
	descs := map[string][]string{
		editSceneTool: {
			"night:{moon:bool", "milky_way:bool", "moon_strength:0…10", "moon_temperature_k:2000…12000", "stars_strength:0…10", "stars_temperature_k:2000…12000", "night_look:0…1",
			"夜空只在 sun_mode:location 下画", "night_look 照常生效",
			"aerial_perspective:{enabled:bool, distance_scale:0.1…1000}", "天空背景不受影响",
			"月亮参考",
			"exposure_mode:ambient|manual", "ambient 环境测光", "exposure_compensation:-5…5", "exposure_mode?:ambient|manual", "exposure_compensation?:-5…5",
			"默认环境测光", "不看画面",
		},
		readSceneTool:  {"moon（月亮参考）"},
		renderViewTool: {"摄像机按自己的曝光", "要按那台摄像机回看", "结果的 exposure"},
	}
	for name, wants := range descs {
		info, err := (&sceneTool{name: name}).Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range wants {
			if !strings.Contains(info.Desc, want) {
				t.Errorf("%s does not say %q", name, want)
			}
		}
	}
}

func TestSceneRefusalNeverSpeaksOfGeneration(t *testing.T) {
	var refused *toolRefusal
	if err := sceneRefusal(fmt.Errorf("%w: trailing data", creativeops.ErrValidation)); !errors.As(err, &refused) || strings.Contains(refused.message, "图片") {
		t.Fatalf("unexplained validation: %v", err)
	}
	explained := creativeops.Explain(creativeops.ErrValidation, "缺少字段 order")
	if err := sceneRefusal(explained); err != explained {
		t.Fatalf("explained validation: %v", err)
	}
	if err := sceneRefusal(errToolArguments); !errors.As(err, &refused) || !strings.Contains(refused.message, "参数不符合工具说明") {
		t.Fatalf("arguments: %v", err)
	}
	if err := sceneRefusal(fmt.Errorf("%w: %w", creativescene.ErrUnreadable, explained)); !errors.As(err, &refused) || !strings.Contains(refused.message, "不是这次调用写错了") {
		t.Fatalf("unreadable scene: %v", err)
	}
}

// A scene this server cannot read (here: a field from a newer version) is
// not the call's fault: read and edit both say so instead of asking for a
// rewrite, and the detail goes to the log.
func TestAnUnreadableSceneIsNotTheCallsFault(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	var logs bytes.Buffer
	f.service.SetLogger(slog.New(slog.NewTextHandler(&logs, nil)))
	if _, err := f.db.Exec(`UPDATE creative_content_revisions SET payload = jsonb_set(payload, '{scene,render,from_a_newer_version}', 'true')
		WHERE id = (SELECT content_revision_id FROM creative_document_revisions WHERE document_id=$1 ORDER BY revision DESC LIMIT 1)`, doc); err != nil {
		t.Fatal(err)
	}
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", readSceneTool, map[string]any{"document_id": doc}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("b", editSceneTool, map[string]any{"document_id": doc, "based_on_revision": 1,
				"operations": []any{map[string]any{"op": "set_render", "render": map[string]any{"mode": "lit"}}}}))
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "改成最终渲染"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run %s %s", got.State, got.ErrorCode)
	}
	for i, tool := range []string{readSceneTool, editSceneTool} {
		if got := lastTool(s.request(i + 2)); got["code"] != "creative_tool_refused" || !strings.Contains(got["message"].(string), "不是这次调用写错了") {
			t.Errorf("%s answered %v", tool, got)
		}
	}
	if n := strings.Count(logs.String(), "creative scene unreadable"); n != 2 || !strings.Contains(logs.String(), "from_a_newer_version") {
		t.Errorf("logged %d times:\n%s", n, logs.String())
	}
}

// The assistant can start a scene on the canvas: the node's document is
// written by the run and comes back for the scene tools to use.
func TestTheAssistantCreatesASceneOnTheCanvas(t *testing.T) {
	f, c, consent, _ := visualScene(t, false)
	var doc string
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			return scriptedResult(r, sceneCall("a", editCanvasTool, map[string]any{"actions": []any{map[string]any{"type": "add_node", "key": "s", "node_type": "scene", "title": "哥特教堂"}}}))
		},
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			documents, _ := lastTool(r)["documents"].(map[string]any)
			doc, _ = documents["s"].(string)
			return scriptedResult(r, sceneCall("b", readSceneTool, map[string]any{"document_id": doc}))
		},
	}}
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "新建一个场景"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run %s %s", got.State, got.ErrorCode)
	}
	created := lastTool(s.request(2))
	if created["success"] != true || created["created"].(map[string]any)["s"] == nil || doc == "" {
		t.Fatalf("edit_canvas result %v", created)
	}
	if read := lastTool(s.request(3)); read["title"] != "哥特教堂" || read["revision"] != 1.0 {
		t.Fatalf("read_scene of the new scene %v", read)
	}
	var actor, runID string
	if err := f.db.QueryRow(`SELECT actor_kind, run_id FROM creative_document_revisions WHERE document_id=$1 AND revision=1`, doc).Scan(&actor, &runID); err != nil || actor != "agent" || runID != run.ID {
		t.Fatalf("first revision written by %s %s %v", actor, runID, err)
	}
	if n := f.count("creative_nodes", "canvas_id=$1 AND type_key='core.scene' AND document_id=$2", f.canvasID, doc); n != 1 {
		t.Fatalf("scene nodes %d", n)
	}
}

// W5: the volume object's fields, ranges and limit stay in edit_scene; density
// heuristics and sample recipes live in scene-fundamentals.
func TestSceneToolsDescribeVolumes(t *testing.T) {
	info, err := (&sceneTool{name: editSceneTool}).Info(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"kind:primitive|light|camera|group|model_instance|volume", "volume{shape:box|sphere", "scatter_density:0…100", "anisotropy:-0.95…0.95",
		"absorption_color", "edge_falloff:0…1", "cast_shadow", "每个场景最多 8 个", "light、camera、volume 按键合并",
	} {
		if !strings.Contains(info.Desc, want) {
			t.Errorf("edit_scene does not say %q", want)
		}
	}
	readInfo, err := (&sceneTool{name: readSceneTool}).Info(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(readInfo.Desc, "volume") {
		t.Errorf("read_scene does not mention volume: %s", readInfo.Desc)
	}
}

// Migrated heuristic recipes from scene_tools.go must remain intact inside the
// parsed scene-fundamentals.v1 built-in Skill package.
func TestSceneFundamentalsCarriesMigratedRecipes(t *testing.T) {
	sub := os.DirFS("../../../deploy/creative-skills/scene-fundamentals.v1")
	pkg, err := creativeskill.ReadPackage(sub)
	if err != nil {
		t.Fatal(err)
	}
	byPath := map[string]string{"SKILL.md": pkg.Instructions}
	for _, r := range pkg.Resources {
		raw, err := fs.ReadFile(sub, r.Path)
		if err != nil {
			t.Fatal(err)
		}
		byPath[r.Path] = string(raw)
	}
	checks := map[string][]string{
		"references/render-and-output.md": {
			"workbench", "realtime_gi", "ready_full", "ready_proxy", "off_compatibility", "too_large", "maps_over", "1k", "2k", "4k", "8k", "屏幕外反射使用原始几何",
		},
		"references/environment-and-volumes.md": {
			"color", "procedural", "physical", "雾霾", "12", "4000", "0.2", "40", "50–200",
			"黄金时刻", "蓝调时刻", "previous_full_moon", "next_new_moon", "phase", "illumination",
			"密度 0.05–0.3 是薄雾", "2 以上是浓烟", "例（窗前的雾）",
		},
		"references/lighting-and-exposure.md": {
			"点光 20–80 cd", "柔光箱用面光源", "3.2", "over_budget", "入夜不必改曝光", "只比正午暗 2–4 档",
			"EV100 = log2(f_stop²/shutter_s) − log2(iso/100)",
			"晴天 15、阴天 12–13、日落 9–12、蓝调时刻 5–8、城市夜景 3–5、月光 −3、银河 −7",
		},
		"references/camera-materials-workflow.md": {
			"render_view", "纯文本模型", "depth_of_field", "focus_object_name", "export_source", "stale",
		},
	}
	for p, wants := range checks {
		body, ok := byPath[p]
		if !ok {
			t.Fatalf("missing resource %s", p)
		}
		for _, want := range wants {
			if !strings.Contains(body, want) {
				t.Errorf("%s missing migrated guidance %q", p, want)
			}
		}
	}
}

// scene-performance P1: the cost model is the number of objects and slots,
// not triangles; parts of one slot are merged when drawn.
func TestSceneToolsDescribeTheCostModel(t *testing.T) {
	for tool, want := range map[string]string{
		writeModelTool: "视口流畅度取决于场景里的物件数和每个模型的材质槽数，与三角面关系不大：同一槽位的零件渲染时会自动合并，不必为了性能减少分段数或零件。",
		editSceneTool:  "成批的相同小件（栅栏、砖、书本）写成一个代码模型（lib.array/radial），比逐个加基础体流畅得多；重复出现的东西放同一模型的多个实例。",
	} {
		info, err := (&sceneTool{name: tool}).Info(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(info.Desc, want) {
			t.Errorf("%s does not say %q", tool, want)
		}
	}
}

func TestSceneToolRefusalsTellTheAssistantHowToFixTheCall(t *testing.T) {
	f, c, consent, doc := visualScene(t, false)
	add := func(callID string, object map[string]any) llmgateway.ToolCall {
		object["kind"], object["name"] = "camera", "主机位"
		if _, ok := object["camera"]; !ok {
			object["camera"] = map[string]any{}
		}
		return sceneCall(callID, editSceneTool, map[string]any{
			"document_id": doc, "based_on_revision": 1,
			"operations": []any{map[string]any{"op": "add_objects", "objects": []any{object}}},
		})
	}
	model := func(callID string, args map[string]any) llmgateway.ToolCall {
		args["document_id"] = doc
		args["target"] = map[string]any{"add": map[string]any{"name": "模型", "transform": identityAt(0)}}
		return sceneCall(callID, writeModelTool, args)
	}
	cases := []struct {
		call llmgateway.ToolCall
		want string
	}{
		{add("nested", map[string]any{"camera": map[string]any{"look_at": []int{0, 0, 0}}}), "把 objects[0].camera.look_at 移到 objects[0].look_at"},
		{add("orient", map[string]any{"look_at": []int{0, 0, 0}, "transform": identityAt(1)}), "省略 rotation"},
		{add("aim", map[string]any{"look_at": []int{0, 0, 0}}), "objects[0] 用 look_at 时须写 transform.position"},
		{add("quaternion", map[string]any{"transform": map[string]any{"rotation": []int{1, 1, 1, 1}}}), "旋转须为单位四元数"},
		{add("id", map[string]any{"id": "sobj_vol_cloud_ceiling_00001"}), "新增时可省略"},
		{add("order", map[string]any{"order": f.objectsOf(doc)[0].Order}), "顺序重复"},
		{model("baseline", map[string]any{"code": testPillarCode}), "先用 read_scene"},
		{model("source", map[string]any{"based_on_revision": 1}), "缺少模型来源"},
		{model("multiple", map[string]any{"based_on_revision": 1, "code": testPillarCode, "base_content_revision_id": "ccrv_example"}), "code 和 base_content_revision_id 互斥"},
	}
	s := &script{}
	for _, tc := range cases {
		s.turns = append(s.turns, func(r llmgateway.ProviderRequest) llmgateway.Result { return scriptedResult(r, tc.call) })
	}
	s.turns = append(s.turns, func(r llmgateway.ProviderRequest) llmgateway.Result {
		return scriptedResult(r, add("fixed", map[string]any{
			"transform": map[string]any{"position": []int{3, 2, 4}}, "look_at": []int{0, 1, 0},
		}))
	})
	f.vendor.script = s.answer
	run, err := f.startRun(f.alice, c.ID, consent.ID, InstructionSegment{Type: "text", Text: "搭建机位"})
	if err != nil {
		t.Fatal(err)
	}
	if got := f.resume(run.ID); got.State != RunSucceeded {
		t.Fatalf("run %s %s", got.State, got.ErrorCode)
	}
	for i, tc := range cases {
		got := lastTool(s.request(i + 2))
		if got["code"] != "creative_tool_refused" || !strings.Contains(fmt.Sprint(got["message"]), tc.want) {
			t.Errorf("%s: got %v, want %q", tc.call.ID, got, tc.want)
		}
	}
	fixed := lastTool(s.request(len(cases) + 2))
	ids, _ := fixed["added_object_ids"].([]any)
	if len(ids) != 1 || fixed["written_revision"] != 2.0 {
		t.Fatalf("the corrected call did not write exactly one object: %v", fixed)
	}
	if n := f.count("creative_scene_jobs", "run_id=$1", run.ID); n != 0 {
		t.Fatalf("bad calls queued %d jobs", n)
	}
}
