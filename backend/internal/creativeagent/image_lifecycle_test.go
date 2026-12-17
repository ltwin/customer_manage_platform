package creativeagent

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	img "github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func TestImagePageReferenceLost(t *testing.T) {
	for _, mode := range []string{"completion", "sweep", "detach"} {
		t.Run(mode, func(t *testing.T) {
			ctx := t.Context()
			f, c, doc, _ := setupImageHint(t, false)
			f.service.EnableImagePages()
			node := "cwnode_" + uuid.NewString()
			_, err := creativecanvas.AddNode(ctx, f.alice, command(t, creativecanvas.AddNodeInput{CanvasID: f.canvasID, NodeID: node, TypeKey: img.NodeTypeKey, Title: "第二张", ExpectedTopologyRevision: 2}))
			if err != nil {
				t.Fatal(err)
			}
			var other string
			if err = f.alice.QueryRow(ctx, "creative_nodes", "document_id", "id=$2", node).Scan(&other); err != nil {
				t.Fatal(err)
			}
			f.writeScene(creativedocument.Photographer, other, []string{"meta"}, map[string]any{"op": "rename", "title": "重命名"})
			read := func(d string) llmgateway.ToolCall {
				return sceneCall(d, readImageDocTool, map[string]any{"document_id": d})
			}
			operation := imageCall("a", doc, "2", cropOp(false))
			claim := imageClaim
			if mode == "detach" {
				operation, claim = appendCall(doc, "paint", 1), claimPainting
			}
			s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read(doc), read(other)), imageTurn(operation)}}
			run := imageRun(t, f, c, doc, s)
			if run.State != RunWaitingClient {
				t.Fatal(run.State)
			}
			p := claim(t, f, doc, "s1")
			if p == nil {
				t.Fatal("no claim")
			}
			if _, err = creativedocument.Trash(ctx, f.alice, command(t, map[string]any{"document_id": other})); err != nil {
				t.Fatal(err)
			}

			if mode == "detach" {
				handle := f.sceneTasks(run.ID)[0].ID
				_, _, err = f.detach(handle)
				if current := f.sceneTasks(run.ID)[0]; !errors.Is(err, ErrRunState) || current.Mode != modeForeground {
					t.Fatalf("detach after reference loss: err=%v mode=%s", err, current.Mode)
				}
			}
			if mode == "completion" {
				_, err = f.service.CompleteImagePage(ctx, f.alice, img.TileUploads{}, p.ID, pageAnswer(p, "s1", cropAnswer))
				if !errors.Is(err, ErrEgressRequired) {
					t.Fatal(err)
				}
			} else {
				if _, err = f.db.Exec("UPDATE creative_image_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", p.ID); err != nil {
					t.Fatal(err)
				}
				if _, err = f.db.Exec("UPDATE creative_agent_tool_tasks SET next_check_at=now()-interval '1 second' WHERE source_run_id=$1", run.ID); err != nil {
					t.Fatal(err)
				}
				if _, err = f.service.FinishDueToolTasks(ctx, f.st, 5); err != nil {
					t.Fatal(err)
				}
			}
			got, err := f.service.ReadRun(ctx, f.alice, run.ID)
			if err != nil || got.State != RunFailed || imageClaim(t, f, doc, "retry") != nil || imageRevision(t, f, doc) != 2 ||
				f.count("creative_image_jobs", "run_id=$1 AND state='cancelled'", run.ID) != 1 {
				t.Fatal("lost reference was requeued", got.State, err)
			}
		})
	}
}

func TestImageCheckpointFailureCleansPendingRights(t *testing.T) {
	for _, withApproval := range []bool{false, true} {
		f, c, doc, _ := setupImageHint(t, false)
		f.service.EnableImagePages()
		_, err := f.db.Exec(`CREATE FUNCTION test_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF EXISTS(SELECT 1 FROM creative_image_run_steps WHERE run_id=NEW.run_id AND state='pending') THEN RAISE EXCEPTION 'Injected'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER reject_park BEFORE INSERT OR UPDATE OF payload ON creative_agent_checkpoints FOR EACH ROW EXECUTE FUNCTION test_checkpoint();`)
		if err != nil {
			t.Fatal(err)
		}
		read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
		edit := imageCall("op", doc, "2", cropOp(false))
		if withApproval {
			edit = imageCall("op", doc, "2", map[string]any{"op": "remove_layers", "ids": []string{imageHintLayer}})
		}
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(edit)}}
		run := imageRun(t, f, c, doc, s)

		if run.State != RunFailed || f.count("creative_image_run_steps", "run_id=$1 AND state='revoked'", run.ID) != 1 ||
			f.count("creative_image_jobs", "run_id=$1 AND state IN ('running','queued')", run.ID) != 0 ||
			f.count("creative_image_edit_plans", "run_id=$1 AND state IN ('open','delegated')", run.ID) != 0 {
			t.Fatal("failed checkpoint retained work", run.State, withApproval)
		}
	}
}

func TestImageExportSnapshot(t *testing.T) {
	t.Run("cancelled", func(t *testing.T) { checkImageExportSnapshot(t, false) })
	t.Run("applied", func(t *testing.T) { checkImageExportSnapshot(t, true) })
}

func checkImageExportSnapshot(t *testing.T, approve bool) {
	t.Helper()
	ctx := t.Context()
	f, c, doc, node := setupImageHint(t, false)
	f.service.EnableImagePages()
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	export := sceneCall("ex", exportImageTool, map[string]any{"document_id": doc, "based_on_revision": "2", "run_in_background": true, "format": "jpeg", "mode": "new_node", "matte_color": "#ffffff"})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(export, appendCall(doc, "paint1", 1))}}
	run := imageRun(t, f, c, doc, s)
	if run.State != RunWaitingClient {
		t.Fatal(run.State)
	}
	get := func(task, plan string) string {
		t.Helper()
		snap, err := f.service.ReadRunSnapshot(ctx, f.alice, run.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range snap.Blocks {
			var p toolPayload
			if b.Type == BlockTool && json.Unmarshal(b.Payload, &p) == nil && p.ImagePlan != nil {
				if p.Task == nil || p.Task.State != task || p.ImagePlan.State != plan {
					t.Fatal("inconsistent card", p.Task, p.ImagePlan)
				}
				return p.ImagePlan.ID
			}
		}
		t.Fatal("no plan")
		return ""
	}
	plan := get(taskRunning, "open")
	in := map[string]any{"resolution_id": plan, "document_id": doc, "at_revision": "2", "action": "revoke"}
	taskState, planState := taskCancelled, "revoked"
	if approve {
		in["action"], in["run_id"], in["strategy"] = "delegate", run.ID, "apply_destructive"
		taskState, planState = taskSucceeded, "applied"
	}
	if _, err := (img.TileUploads{}).DecideResolution(ctx, f.alice, command(t, in)); err != nil {
		t.Fatal(err)
	}
	if approve {
		p := imageClaim(t, f, doc, "export")
		if p == nil || p.Kind != exportImageTool {
			t.Fatal("export not leased")
		}
		_, upload := stagePageMedia(t, f, doc, node, p, 1920, 1080, "image/jpeg")
		result, err := f.service.CompleteImagePage(ctx, f.alice, img.TileUploads{}, p.ID, pageAnswer(p, "export", `{"upload_id":"`+upload+`"}`))
		if err != nil || result.State != taskSucceeded {
			t.Fatal(err, result.State, string(result.Result))
		}
		get(taskRunning, "applied")
	}
	if _, err := f.service.FinishDueToolTasks(ctx, f.st, 5); err != nil {
		t.Fatal(err)
	}
	get(taskState, planState)
	if f.count("creative_agent_blocks", "run_id=$1 AND payload->'task'->>'state'=$2 AND payload->'image_plan'->>'state'=$3", run.ID, taskState, planState) != 1 {
		t.Fatal("stale event payload")
	}
}

func TestImageAdjustmentVetoCanonicalZero(t *testing.T) {
	f, c, doc, _ := setupImageHint(t, false)
	apply := func(n, rev string) Run {
		read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
		add := map[string]any{"op": "add_layers", "layers": []any{map[string]any{"kind": "adjustment", "name": "色温", "adjustment": map[string]any{"type": "brightness_contrast", "settings_json": `{"brightness":` + n + `,"contrast":20}`}}}}
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(imageCall("adj", doc, rev, add))}}
		run := imageRun(t, f, c, doc, s)
		if run.State != RunSucceeded {
			t.Fatal(run.State)
		}
		if rev == "4" {
			msg, _ := lastTool(s.request(3))["message"].(string)
			if !strings.Contains(msg, "已被撤回") || imageRevision(t, f, doc) != 4 {
				t.Fatal(n, msg)
			}
		}
		return run
	}
	run := apply("0", "2")
	plan, err := img.RunChanges(t.Context(), f.alice, doc, run.ID, "", "", "")
	if err != nil || plan.UndoAll == nil {
		t.Fatal(err)
	}
	revertPaint(t, f, plan)
	apply("0", "4")
	apply("-0", "4")
}
