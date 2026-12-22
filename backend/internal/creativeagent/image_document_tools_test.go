package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func imageTurn(calls ...llmgateway.ToolCall) func(llmgateway.ProviderRequest) llmgateway.Result {
	return func(r llmgateway.ProviderRequest) llmgateway.Result { return scriptedResult(r, calls...) }
}
func imageCall(key, doc, rev string, ops ...map[string]any) llmgateway.ToolCall {
	return sceneCall(key, editImageDocTool, map[string]any{"document_id": doc, "based_on_revision": rev, "operations": ops})
}
func imageRenameLayer(name string) map[string]any {
	return map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": imageHintLayer, "name": name}}}
}
func imageRun(t *testing.T, f *fixture, c Conversation, doc string, s *script) Run {
	t.Helper()
	f.vendor.script = (*localScript)(s).answer
	payload := imageHintPayload(c, doc)
	payload["image_context"].(map[string]any)["revision"] = strconv.Itoa(imageRevision(t, f, doc))
	rec, err := f.service.CreateRun(t.Context(), f.alice, command(t, payload))
	if err != nil {
		t.Fatal(err)
	}
	var run Run
	if err = json.Unmarshal(rec.Outcome.Response, &run); err != nil {
		t.Fatal(err)
	}
	return f.resume(run.ID)
}
func imageRevision(t *testing.T, f *fixture, doc string) int {
	t.Helper()
	var rev int
	if err := f.db.QueryRow("SELECT revision FROM creative_documents WHERE id=$1", doc).Scan(&rev); err != nil {
		t.Fatal(err)
	}
	return rev
}

func TestImageDocumentToolReadEdit(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc, "include_preview": true})
	edit := imageCall("edit", doc, "2", imageRenameLayer("人物"), map[string]any{"op": "rename", "title": "肖像"})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read), imageTurn(edit),
	}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunSucceeded || len(s.seen) != 3 {
		t.Fatalf("run %s %s calls %d", run.State, run.ErrorCode, len(s.seen))
	}
	if got := lastTool(s.request(2)); got["revision"] != "2" || len(got["detail_ids"].([]any)) != 1 {
		t.Fatal(got)
	}
	got := lastTool(s.request(3))
	if got["written_revision"] != "3" || len(got["action_ids"].([]any)) != 1 || imageRevision(t, f, doc) != 3 {
		t.Fatal(got)
	}
	var step string
	if err := f.db.QueryRow("SELECT id FROM creative_agent_steps WHERE run_id=$1 AND tool_key='edit_image_doc'", run.ID).Scan(&step); err != nil {
		t.Fatal(err)
	}
	h := runtimeHandler{scope: f.alice, service: f.service}
	h.held.RunID = run.ID
	tool := imageDocumentTool{&h, editImageDocTool}
	invoke := func(args []byte) (string, error) {
		return tool.InvokableRun(withToolStep(t.Context(), step), string(args))
	}
	result, err := invoke(edit.Arguments)
	var replay creativeimagedoc.AgentEditResult
	if err != nil || json.Unmarshal([]byte(result), &replay) != nil || replay.Written != "3" || len(replay.Actions) != 1 || replay.Actions[0] != got["action_ids"].([]any)[0] {
		t.Fatal(result, err)
	}
	if _, err = invoke(imageCall("edit", doc, "2", imageRenameLayer("改写")).Arguments); err == nil {
		t.Fatal("replayed changed arguments")
	}
	if imageRevision(t, f, doc) != 3 {
		t.Fatal("replay changed document")
	}
	changes, err := creativeimagedoc.RunChanges(t.Context(), f.alice, doc, run.ID, "", "", "")
	if err != nil || len(changes.Entries) != 1 || changes.Entries[0].Key != got["action_ids"].([]any)[0] {
		t.Fatal(changes, err)
	}
}

func TestImageDocumentReadBeforeEdit(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	guessed := imageCall("sibling", doc, "2", imageRenameLayer("不可写"))
	guessed.Index = 1
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read, guessed),
		imageTurn(imageCall("atomic", doc, "2", imageRenameLayer("坏批次"), map[string]any{"op": "rename", "title": "更名", "author": "agent"})),
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("摄影师"))
			return scriptedResult(r, imageCall("stale", doc, "2", imageRenameLayer("覆盖")))
		},
	}}
	run := imageRun(t, f, c, doc, s)
	if len(s.seen) != 4 {
		t.Fatalf("run %s %s calls %d", run.State, run.ErrorCode, len(s.seen))
	}
	if slices.Contains(toolNames(s.request(1)), inspectImageTool) {
		t.Fatal("visual tool leaked")
	}
	if lastTool(s.request(4))["status"] != "conflict" || imageRevision(t, f, doc) != 3 {
		t.Fatal(lastTool(s.request(4)))
	}
	var n int
	if err := f.db.QueryRow("SELECT count(*) FROM creative_agent_steps WHERE run_id=$1 AND tool_key='edit_image_doc' AND state='failed'", run.ID).Scan(&n); err != nil || n != 3 {
		t.Fatal(n, err)
	}
}

func TestImageDestructivePlan(t *testing.T) {
	for _, mode := range []string{"approve", "revoke", "expire", "stale", "seal", "cancel", "deny"} {
		t.Run(mode, func(t *testing.T) {
			f, c, doc, _ := setupImageHint(t, false)
			ctx := t.Context()
			read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
			remove := imageCall("erase", doc, "2", map[string]any{"op": "remove_layers", "ids": []string{imageHintLayer}})
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(remove)}}
			run := imageRun(t, f, c, doc, s)
			if run.State != RunWaitingClient || imageRevision(t, f, doc) != 2 {
				t.Fatalf("%s %s calls=%d last=%v", run.State, run.ErrorCode, len(s.seen), lastTool(s.request(len(s.seen))))
			}
			snap, err := f.service.ReadRunSnapshot(ctx, f.alice, run.ID)
			if err != nil {
				t.Fatal(err)
			}
			var plan *creativeimagedoc.EditPlanSummary
			for _, b := range snap.Blocks {
				var p toolPayload
				if b.Type == BlockTool && json.Unmarshal(b.Payload, &p) == nil && p.ImagePlan != nil && p.DocumentID == doc {
					plan = p.ImagePlan
				}
			}
			if plan == nil || plan.At != "2" || len(plan.Targets) != 1 || plan.Run != run.ID {
				t.Fatalf("plan %+v", plan)
			}
			decide := func(action, grant string) error {
				payload := map[string]any{"document_id": doc, "at_revision": "2", "resolution_id": plan.ID, "action": action}
				if action == "delegate" {
					payload["strategy"] = "apply_destructive"
					payload["run_id"] = grant
				}
				_, err := (creativeimagedoc.TileUploads{}).DecideResolution(ctx, f.alice, command(t, payload))
				return err
			}
			if err = decide("delegate", "forged"); err == nil {
				t.Fatal("wrong grantee")
			}
			if mode == "deny" {
				if err = decide("revoke", ""); err != nil {
					t.Fatal(err)
				}
			} else if err = decide("delegate", run.ID); err != nil {
				t.Fatal(err)
			}
			if mode != "deny" {
				view, err := f.service.ReadRunSnapshot(ctx, f.alice, run.ID)
				if err != nil || !slices.ContainsFunc(view.Blocks, func(b RunBlock) bool {
					var p toolPayload
					return b.Type == BlockTool && json.Unmarshal(b.Payload, &p) == nil && p.ImagePlan != nil && p.ImagePlan.State == "delegated"
				}) {
					t.Fatal("lost grant on refresh", err)
				}
			}
			want := 2
			switch mode {
			case "cancel":
				if _, err = f.service.CancelRun(ctx, f.alice, command(t, map[string]any{"run_id": run.ID})); err != nil {
					t.Fatal(err)
				}
				if imageRevision(t, f, doc) != 2 || f.count("creative_image_run_steps", "run_id=$1 AND state='pending'", run.ID) != 0 {
					t.Fatal("pending grant after cancel")
				}
				return
			case "approve":
				want = 3
			case "revoke":
				err = decide("revoke", "")
			case "expire":
				_, err = f.db.Exec("UPDATE creative_image_edit_plans SET expires_at=now() WHERE id=$1", plan.ID)
			case "stale":
				f.writeScene(creativedocument.Photographer, doc, []string{"meta"}, map[string]any{"op": "rename", "title": "新版本"})
				want = 3
			case "seal":
				_, err = f.db.Exec("UPDATE creative_image_run_steps SET state='revoked' WHERE run_id=$1", run.ID)
			}
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 2; i++ {
				if err = f.service.sweepRun(ctx, f.alice, run.ID); err != nil {
					t.Fatal(err)
				}
			}
			if got := f.resume(run.ID); got.State == RunWaitingClient {
				t.Fatal("still parked")
			}
			if imageRevision(t, f, doc) != want {
				t.Fatalf("revision %d, want %d", imageRevision(t, f, doc), want)
			}
			if len(s.seen) != 3 {
				t.Fatal(len(s.seen))
			}
			got := lastTool(s.request(3))
			if (got["written_revision"] == "3") != (mode == "approve") {
				t.Fatalf("unexpected receipt %v", got)
			}
			if err = decide("delegate", run.ID); !errors.Is(err, creativeimagedoc.ErrResolutionStale) {
				t.Fatal(err)
			}
		})
	}
}

func TestImageToolArgumentsAndResources(t *testing.T) {
	for _, key := range []string{readImageDocTool, editImageDocTool, transformImageTool, getImageSelectionTool, inspectImageTool, exportImageTool, paintImageTool} {
		tool := imageDocumentTool{name: key}
		info, err := tool.Info(context.Background())
		if err != nil || info.Name != key || runtimeToolVersion(key) != 1 {
			t.Fatal(key, err)
		}
		resources := toolResources(key, `{"document_id":"d"}`, nil, false)
		if resources[0].key != "image:d" || !slices.Equal(toolResources(key, "{}", nil, false), wholeRun()) {
			t.Fatal(resources)
		}
	}
	var in creativeimagedoc.AgentEdit
	if err := creativeops.Decode([]byte(`{"document_id":"d","resolution_id":"forged"}`), &in); err == nil {
		t.Fatal("caller chose grant")
	}
}

func TestImageOldCheckpointDoesNotGainTools(t *testing.T) {
	f := setup(t)
	run, generator, _ := startParkedGeneration(t, f)
	var current string
	if err := f.db.QueryRow("SELECT registry_digest FROM creative_agent_checkpoints WHERE run_id=$1", run.ID).Scan(&current); err != nil {
		t.Fatal(err)
	}
	model, err := f.service.models.Model(testModelKey)
	if err != nil {
		t.Fatal(err)
	}
	var old string
	for _, library := range []bool{false, true} {
		h := &runtimeHandler{service: f.service, held: claim{Model: model}, libraryEnabled: library}
		got, err := registryDigest(h)
		if err != nil {
			t.Fatal(err)
		}
		if got != current {
			continue
		}
		h.preImageTools = true
		old, err = registryDigest(h)
		if err != nil {
			t.Fatal(err)
		}
	}
	if old == "" || current == old {
		t.Fatal("not a distinct registry")
	}
	if _, err = f.db.Exec("UPDATE creative_agent_checkpoints SET registry_digest=$2 WHERE run_id=$1", run.ID, old); err != nil {
		t.Fatal(err)
	}
	var names []string
	f.vendor.script = func(_ context.Context, r llmgateway.ProviderRequest, _ int) (llmgateway.Result, error) {
		names = toolNames(r)
		return scriptedResult(r), nil
	}
	generator.mu.Lock()
	generator.pending = false
	generator.mu.Unlock()
	f.markDue(f.sceneTasks(run.ID)[0].ID)
	if _, err = f.service.FinishDueToolTasks(t.Context(), f.st, 10); err != nil {
		t.Fatal(err)
	}
	got := f.resume(run.ID)
	if got.State != RunSucceeded || !slices.Contains(names, readSceneTool) || slices.ContainsFunc(names, imageDocumentKey) {
		t.Fatal(got.State, got.ErrorCode, names)
	}
}

func TestImageDocumentReadScope(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	second := "lyr_000000000000000000000"
	layer := creativeimagedoc.Layer{ID: second, Kind: "pixel", Name: "背景", Order: 1, Visible: true, Color: "none", Blend: "normal", Fill: 1, Opacity: 1}
	f.writeScene(creativedocument.Photographer, doc, []string{"layers"}, map[string]any{"op": "add_layers", "layers": []creativeimagedoc.Layer{layer}})
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc, "layer_ids": []string{second}})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{
		imageTurn(read),
		imageTurn(imageCall("unread", doc, "3", imageRenameLayer("未读取"))),
		func(r llmgateway.ProviderRequest) llmgateway.Result {
			f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer}, imageRenameLayer("手工更名"))
			return scriptedResult(r, imageCall("read_target", doc, "3", map[string]any{"op": "update_layers", "layers": []any{map[string]any{"id": second, "opacity": 0.4}}}))
		},
	}}
	run := imageRun(t, f, c, doc, s)
	if len(s.seen) != 4 || lastTool(s.request(3))["success"] != false || lastTool(s.request(4))["written_revision"] != "5" {
		t.Fatal(run.State, len(s.seen), lastTool(s.request(len(s.seen))))
	}
	if f.count("creative_image_agent_reads", "run_id=$1 AND layer_ids=ARRAY[$2]::text[]", run.ID, second) != 1 {
		t.Fatal("unexpected grant")
	}
	if n, err := f.bob.Count(t.Context(), "creative_image_agent_reads", "run_id=$2", run.ID); err != nil || n != 0 {
		t.Fatal(n, err)
	}
}
