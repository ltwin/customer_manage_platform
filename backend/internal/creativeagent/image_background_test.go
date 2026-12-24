package creativeagent

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeimagedoc"
	"github.com/samson/customer-manage-platform/backend/internal/platform/llmgateway"
)

func imageBackground(t *testing.T, kind string, background bool) (*fixture, string, Run, string) {
	t.Helper()
	f, c, doc, _ := setupImageHint(t, false)
	f.service.EnableImagePages()
	args := map[string]any{"document_id": doc, "based_on_revision": "2", "run_in_background": background}
	switch kind {
	case paintImageTool:
		args["code"] = "export default () => [{op:'fill',color:1,opacity:1}]"
		args["parameters"], args["seed"] = []any{}, 1
	case exportImageTool:
		args["format"], args["mode"], args["matte_color"] = "jpeg", "new_node", "#ffffff"
	}
	read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
	s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(sceneCall("image", kind, args))}}
	run := imageRun(t, f, c, doc, s)
	tasks := f.sceneTasks(run.ID)
	if len(tasks) != 1 {
		t.Fatalf("no task: %s %s %v", run.State, run.ErrorCode, lastTool(s.request(len(s.seen))))
	}
	task := tasks[0]
	if background {
		if run.State != RunSucceeded || task.Mode != modeBackground || lastTool(s.request(3))["task_handle"] != task.ID {
			t.Fatalf("wrong receipt: %s %+v", run.State, task)
		}
	} else if run.State != RunWaitingClient || task.Mode != modeForeground {
		t.Fatalf("wrong foreground: %s %+v", run.State, task)
	}
	return f, doc, run, task.ID
}

func claimPainting(t *testing.T, f *fixture, doc, session string) *creativeimagedoc.ClaimedPage {
	t.Helper()
	job, err := creativeimagedoc.ClaimPage(t.Context(), f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: session, Kinds: []string{paintImageTool}, Render: "paint-v1", BrushFeatures: []string{"fine-v1", "studio-v1", "contour-v1"}})
	if err != nil || job == nil {
		t.Fatal(err, job)
	}
	return job
}

func assertImageNotice(t *testing.T, f *fixture, run Run, handle, state string) {
	t.Helper()
	for range 2 {
		if _, err := f.service.FinishDueToolTasks(t.Context(), f.st, 10); err != nil {
			t.Fatal(err)
		}
	}
	snapshot, err := f.service.ReadRunSnapshot(t.Context(), f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, block := range snapshot.Blocks {
		var card toolPayload
		if block.Type == BlockTool && json.Unmarshal(block.Payload, &card) == nil && card.Task != nil && card.Task.Handle == handle {
			found = true
			if card.Task.State != state {
				t.Fatalf("reconnected task state %s, want %s", card.Task.State, state)
			}
		}
	}
	if !found {
		t.Fatal("reconnected run lost its task")
	}
	notices := f.systemNotices(run.ConversationID)
	if len(notices) != 1 || notices[0].BackgroundTask == nil || notices[0].BackgroundTask.State != state || notices[0].BackgroundTask.Handle != handle || f.notice(handle) != "pending" {
		t.Fatalf("notices=%+v task=%+v", notices, f.taskRow(handle))
	}
}

func TestImagePaintStopWhileClaimed(t *testing.T) {
	for _, detach := range []bool{false, true} {
		ctx := t.Context()
		f, doc, run, handle := imageBackground(t, paintImageTool, false)
		job := claimPainting(t, f, doc, "draw")
		lease := creativeimagedoc.PageLease{SessionID: "draw", Generation: job.Generation, Token: job.Token}
		if detach {
			task, _, err := f.detach(handle)
			if err != nil || task.Mode != modeBackground {
				t.Fatal(err, task)
			}
		}
		if _, err := f.service.CancelRun(ctx, f.alice, command(t, map[string]any{"run_id": run.ID})); err != nil {
			t.Fatal(err)
		}
		_, err := creativeimagedoc.RenewPage(ctx, f.alice, job.ID, lease)
		if detach {
			if err != nil {
				t.Fatal("stopping a foreground run revoked its detached sibling", err)
			}
			if _, err := f.service.CancelToolTask(ctx, f.alice, handle, command(t, map[string]any{})); err != nil {
				t.Fatal(err)
			}
			_, err = creativeimagedoc.RenewPage(ctx, f.alice, job.ID, lease)
		}
		if !errors.Is(err, creativeimagedoc.ErrPageLease) || imageRevision(t, f, doc) != 2 {
			t.Fatal("cancelled lease still active or image changed", err)
		}
	}
}

func TestImageBackground(t *testing.T) {
	for _, scenario := range []string{"detach", "stop", "direct", "cancel", "expire"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			f, doc, run, handle := imageBackground(t, paintImageTool, scenario != "detach" && scenario != "stop")
			if run.State == RunWaitingClient {
				task, _, err := f.detach(handle)
				if err != nil || task.Mode != modeBackground {
					t.Fatal(err, task)
				}
				if scenario == "stop" {
					if _, err = f.service.CancelRun(ctx, f.alice, command(t, map[string]any{"run_id": run.ID})); err != nil {
						t.Fatal(err)
					}
				} else if got := f.resume(run.ID); got.State != RunSucceeded {
					t.Fatal(got.State)
				}
			}
			if scenario == "expire" {
				if _, err := f.db.Exec("UPDATE creative_image_jobs SET deadline_at=now() WHERE run_id=$1", run.ID); err != nil {
					t.Fatal(err)
				}
				assertImageNotice(t, f, run, handle, taskExpired)
				return
			}
			a := claimPainting(t, f, doc, "a")
			if scenario == "cancel" {
				receipt, err := f.service.CancelToolTask(ctx, f.alice, handle, command(t, map[string]any{}))
				if err != nil || decodeToolTask(t, receipt).State != taskCancelled {
					t.Fatal(err)
				}
				if _, err = f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, a.ID, pageAnswer(a, "a", "{}")); !errors.Is(err, creativeimagedoc.ErrPageLease) {
					t.Fatal(err)
				}
				assertImageNotice(t, f, run, handle, taskCancelled)
				return
			}
			if _, err := f.db.Exec("UPDATE creative_image_jobs SET lease_until=now()-interval '1 second' WHERE id=$1", a.ID); err != nil {
				t.Fatal(err)
			}
			b := claimPainting(t, f, doc, "b")
			if b.Generation != 2 || b.ID != a.ID || b.ToolStepID == "" || b.ToolStepID != a.ToolStepID {
				t.Fatal(b)
			}
			root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: creativeimagedoc.Bounds{Width: 64, Height: 64}})
			if err != nil {
				t.Fatal(err)
			}
			result := `{"layers":[{"key":"default","name":"图层","opacity":1,"blend":"normal","manifest_root_id":"` + root + `","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}]}`
			if _, err = f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, a.ID, pageAnswer(a, "a", result)); !errors.Is(err, creativeimagedoc.ErrPageLease) {
				t.Fatal(err)
			}
			for range 2 {
				r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, b.ID, pageAnswer(b, "b", result))
				if err != nil || r.State != taskSucceeded || imageRevision(t, f, doc) != 3 {
					t.Fatal(err, string(r.Result))
				}
			}
			if f.taskRow(handle).State != taskRunning || f.notice(handle) != "none" {
				t.Fatal("background completion published outside the finisher")
			}
			assertImageNotice(t, f, run, handle, taskSucceeded)
			f.dueNow(handle)
			if _, err = f.service.WakeDueToolTasks(ctx, f.st, 10); err != nil {
				t.Fatal(err)
			}
			next := f.newestRun(run.ConversationID)
			if scenario == "stop" {
				if next.ID != run.ID || f.skipReason(handle) != skipSourceStopped {
					t.Fatal(next.State)
				}
			} else if next.TriggerKind != triggerBackgroundTool || next.ID == run.ID {
				t.Fatalf("no automatic turn: %s", next.State)
			}
		})
	}
}

func TestImageBackgroundApproval(t *testing.T) {
	ctx := t.Context()
	f, doc, run, handle := imageBackground(t, exportImageTool, true)
	if imageClaim(t, f, doc, "a") != nil {
		t.Fatal("claimed before confirmation")
	}
	snapshot, err := f.service.ReadRunSnapshot(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	var plan string
	for _, b := range snapshot.Blocks {
		var p toolPayload
		if b.Type == BlockTool && json.Unmarshal(b.Payload, &p) == nil && p.ImagePlan != nil {
			plan = p.ImagePlan.ID
		}
	}
	if plan == "" {
		t.Fatal("background approval lost on closed run")
	}
	if _, err = (creativeimagedoc.TileUploads{}).DecideResolution(ctx, f.alice, command(t, map[string]any{"resolution_id": plan, "document_id": doc, "at_revision": "2", "action": "delegate", "run_id": run.ID, "strategy": "apply_destructive"})); err != nil {
		t.Fatal(err)
	}
	if imageClaim(t, f, doc, "b") == nil {
		t.Fatal("not claimed after confirmation")
	}
	if _, err = (creativeimagedoc.TileUploads{}).DecideResolution(ctx, f.alice, command(t, map[string]any{"resolution_id": plan, "document_id": doc, "at_revision": "2", "action": "revoke"})); err != nil {
		t.Fatal(err)
	}
	assertImageNotice(t, f, run, handle, taskCancelled)
}

func TestImageForegroundOnly(t *testing.T) {
	f, _, run, _ := pageFixture(t, cropOp(false))
	if _, _, err := f.detach(f.sceneTasks(run.ID)[0].ID); !errors.Is(err, ErrRunState) {
		t.Fatal(err)
	}
	h := &runtimeHandler{scope: f.alice, service: f.service}
	h.held.RunID = run.ID
	h.held.Model.Capability.ImageInput = true
	ctx := withToolStep(t.Context(), f.sceneTasks(run.ID)[0].Step)
	for _, kind := range []string{editImageDocTool, inspectImageTool, readImageDocTool} {
		tool := imageDocumentTool{h, kind}
		for _, value := range []string{"false", "true", "null"} {
			if _, err := tool.InvokableRun(ctx, `{"document_id":"doc","run_in_background":`+value+`}`); !errors.Is(err, errToolArguments) {
				t.Fatal(kind, value, err)
			}
		}
	}
	if len(f.sceneTasks(run.ID)) != 1 {
		t.Fatal("invalid mode registered a task")
	}
}

func TestImageBackgroundTransformConcurrent(t *testing.T) {
	for _, archive := range []bool{false, true} {
		ctx := t.Context()
		f, c, doc, _ := setupImageHint(t, false)
		f.service.EnableImagePages()
		box := creativeimagedoc.Bounds{Width: 64, Height: 64}
		root, err := creativeimagedoc.CreateManifest(ctx, f.alice, creativeimagedoc.ManifestInput{DocumentID: doc, Format: "rgba8", Bounds: box})
		if err != nil {
			t.Fatal(err)
		}
		f.writeScene(creativedocument.Photographer, doc, []string{"layer:" + imageHintLayer + ":pixels"}, map[string]any{"op": "set_layer_pixels", "id": imageHintLayer, "manifest_root_id": root, "pixel_bounds": box})
		read := sceneCall("read", readImageDocTool, map[string]any{"document_id": doc})
		transform := sceneCall("move", transformImageTool, map[string]any{"document_id": doc, "based_on_revision": "3", "layer_id": imageHintLayer, "dx": 7, "run_in_background": true})
		s := &script{turns: []func(llmgateway.ProviderRequest) llmgateway.Result{imageTurn(read), imageTurn(transform)}}
		run := imageRun(t, f, c, doc, s)
		if run.State != RunSucceeded || len(f.sceneTasks(run.ID)) != 1 {
			t.Fatal(run.State, lastTool(s.request(len(s.seen))))
		}
		handle := f.sceneTasks(run.ID)[0].ID
		p, err := creativeimagedoc.ClaimPage(ctx, f.alice, creativeimagedoc.PageClaim{CanvasID: f.canvasID, DocumentID: doc, SessionID: "a", Kinds: []string{transformImageTool}, Render: "paint-v1"})
		if err != nil || p == nil {
			t.Fatal(err, p)
		}
		want, rev := taskSucceeded, 4
		if archive {
			f.setProjectArchived(true)
			want, rev = taskFailed, 3
		}
		in := pageAnswer(p, "a", `{"x":7,"y":0,"manifest_root_id":"`+root+`","pixel_bounds":{"x":0,"y":0,"width":64,"height":64}}`)
		type answer struct {
			r   creativeimagedoc.PageReceipt
			err error
		}
		out := make(chan answer, 2)
		for range 2 {
			go func() {
				r, err := f.service.CompleteImagePage(ctx, f.alice, creativeimagedoc.TileUploads{}, p.ID, in)
				out <- answer{r, err}
			}()
		}
		a, b := <-out, <-out
		for _, v := range []answer{a, b} {
			if v.err != nil || v.r.State != want || imageRevision(t, f, doc) != rev {
				t.Fatal(v.err, string(v.r.Result), archive)
			}
		}
		if archive {
			if _, err = f.service.FinishDueToolTasks(ctx, f.st, 10); err != nil {
				t.Fatal(err)
			}
			if f.notice(handle) != "suppressed" || f.taskRow(handle).State != taskFailed {
				t.Fatal("archived result published")
			}
		} else {
			assertImageNotice(t, f, run, handle, want)
		}
	}
}
