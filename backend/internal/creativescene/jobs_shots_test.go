package creativescene_test

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// data: 场景时间线「客户端任务的分镜字段」: render_view and export_shots by shot.

func renderJob(t *testing.T, scope store.AccountScope, doc string, in creativescene.RenderInput) (creativescene.Job, error) {
	t.Helper()
	in.DocumentID, in.RunID, in.ToolCallID = doc, "ccrn_agent", "step-"+uuid.NewString()
	var job creativescene.Job
	err := scope.WithTxScope(t.Context(), func(tx store.TxAccountScope) error {
		var err error
		job, err = creativescene.CreateRenderJobInTx(t.Context(), tx, in)
		return err
	})
	return job, err
}

func TestRenderViewByShot(t *testing.T) {
	f := setup(t)
	doc, cam, _ := shotScene(t, f.a)
	// The camera's depth of field is on in shot 2 only.
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(cam)), Operations: []any{
		animate(cam, sets(keyAt("camera.depth_of_field", 0, false), keyAt("camera.depth_of_field", 10, true)))}})

	job, err := renderJob(t, f.a, doc, creativescene.RenderInput{MarkerID: markerID(2), DepthOfField: true})
	if err != nil || string(job.Request) != `{"marker_id":"`+markerID(2)+`","mode":"clay","depth_of_field":true}` {
		t.Fatalf("shot request %s %v", job.Request, err)
	}
	framed, err := renderJob(t, f.a, doc, creativescene.RenderInput{Preset: "overview", Frame: 10})
	if err != nil || string(framed.Request) != `{"preset":"overview","frame":10,"mode":"clay"}` {
		t.Fatalf("framed request %s %v", framed.Request, err)
	}
	if _, err := renderJob(t, f.a, doc, creativescene.RenderInput{CameraObjectID: cam, Frame: 10, DepthOfField: true}); err != nil {
		t.Fatalf("camera at frame 10 with depth of field: %v", err)
	}

	brokenCam := objectID(9)
	addObjects(t, f.a, doc, camera(brokenCam, 9))
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline", content(cam)), Operations: []any{
		setMarkers(shotMarker(1, 0, cam), shotMarker(2, 10, cam), shotMarker(3, 20, brokenCam)),
		animate(cam, sets(keyAt("camera.depth_of_field", 20, false)))}})
	remove(t, f.a, doc, []string{brokenCam}, brokenCam)
	for name, c := range map[string]struct {
		in   creativescene.RenderInput
		want string
	}{
		"depth of field off in shot 1":    {creativescene.RenderInput{MarkerID: markerID(1), DepthOfField: true}, "没有打开景深"},
		"depth of field off at frame 0":   {creativescene.RenderInput{CameraObjectID: cam, DepthOfField: true}, "没有打开景深"},
		"shot with deleted camera":        {creativescene.RenderInput{MarkerID: markerID(3)}, "已删除"},
		"missing shot":                    {creativescene.RenderInput{MarkerID: markerID(9)}, "不存在"},
		"shot and camera":                 {creativescene.RenderInput{MarkerID: markerID(1), CameraObjectID: cam}, "其中一个"},
		"shot and frame":                  {creativescene.RenderInput{MarkerID: markerID(1), Frame: 5}, "不要再写 frame"},
		"frame out of range":              {creativescene.RenderInput{Preset: "top", Frame: 100001}, "frame 须在"},
		"depth of field through a preset": {creativescene.RenderInput{Preset: "top", DepthOfField: true}, "只能与分镜或 camera_object_id"},
	} {
		if _, err := renderJob(t, f.a, doc, c.in); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), c.want) {
			t.Errorf("%s: %v, want it to say %q", name, err, c.want)
		}
	}
}

func TestExportShotsByShot(t *testing.T) {
	f := setup(t)
	sc := newSceneCanvas(t, f.a)
	cam, other := objectID(1), objectID(2)
	addObjects(t, f.a, sc.doc, camera(cam, 1), camera(other, 2))
	v := readScene(t, f.a, sc.doc)
	mustSend(t, f.a, batch{DocumentID: sc.doc, Expected: v.expect("timeline"), Operations: []any{
		setMarkers(shotMarker(2, 10, cam), shotMarker(1, 0, other))}})

	// Left out, shots means every shot in frame order.
	job, err := exportJob(t, f.a, creativescene.ExportJobInput{DocumentID: sc.doc, CanvasID: sc.canvas})
	if err != nil {
		t.Fatal(err)
	}
	if req := exportRequest(t, job); !slices.Equal(req.MarkerIDs, []string{markerID(1), markerID(2)}) || req.CameraObjectIDs != nil {
		t.Fatalf("default request %+v", req)
	}
	frame25, frame0, frameBad := 25, 0, 100001
	if jobCam, err := exportJob(t, f.a, creativescene.ExportJobInput{DocumentID: sc.doc, CanvasID: sc.canvas, CameraObjectIDs: []string{cam}, Frame: &frame25}); err != nil {
		t.Fatalf("by camera with frame on a scene with shots: %v", err)
	} else if req := exportRequest(t, jobCam); req.Frame == nil || *req.Frame != 25 || !slices.Equal(req.CameraObjectIDs, []string{cam}) {
		t.Fatalf("camera frame request = %+v, want frame 25", req)
	}

	for name, c := range map[string]struct {
		in   creativescene.ExportJobInput
		want string
	}{
		"shots and cameras":          {creativescene.ExportJobInput{MarkerIDs: []string{markerID(1)}, CameraObjectIDs: []string{cam}}, "只能给一个"},
		"shots with frame":           {creativescene.ExportJobInput{MarkerIDs: []string{markerID(1)}, Frame: &frame25}, "不能传 frame"},
		"default shots with frame 0": {creativescene.ExportJobInput{Frame: &frame0}, "不能传 frame"},
		"frame out of range":         {creativescene.ExportJobInput{CameraObjectIDs: []string{cam}, Frame: &frameBad}, "frame 须在"},
		"repeated shot":              {creativescene.ExportJobInput{MarkerIDs: []string{markerID(1), markerID(1)}}, "重复"},
		"missing shot":               {creativescene.ExportJobInput{MarkerIDs: []string{markerID(9)}}, "不存在"},
	} {
		c.in.DocumentID, c.in.CanvasID = sc.doc, sc.canvas
		if _, err := exportJob(t, f.a, c.in); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), c.want) {
			t.Errorf("%s: %v, want it to say %q", name, err, c.want)
		}
	}

	// Every shot whose camera was deleted is listed.
	other2 := objectID(3)
	addObjects(t, f.a, sc.doc, camera(other2, 3))
	v = readScene(t, f.a, sc.doc)
	mustSend(t, f.a, batch{DocumentID: sc.doc, Expected: v.expect("timeline"), Operations: []any{
		setMarkers(shotMarker(1, 0, other), shotMarker(2, 10, cam), shotMarker(3, 20, other2))}})
	remove(t, f.a, sc.doc, []string{other, other2}, other, other2)
	_, err = exportJob(t, f.a, creativescene.ExportJobInput{DocumentID: sc.doc, CanvasID: sc.canvas})
	if msg := publicMessage(err); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(msg, markerID(1)) || !strings.Contains(msg, markerID(3)) || strings.Contains(msg, markerID(2)) {
		t.Fatalf("unbound shots: %v", err)
	}
}

// The host's shots must be the job's shots; the nodes carry them.
func TestCompleteExportByShot(t *testing.T) {
	f := setup(t)
	waiter := &fakeWaiter{}
	creativescene.SetJobWaiterForTest(t, waiter)
	sc := newSceneCanvas(t, f.a)
	cam := objectID(1)
	addObjects(t, f.a, sc.doc, camera(cam, 1))
	v := readScene(t, f.a, sc.doc)
	mustSend(t, f.a, batch{DocumentID: sc.doc, Expected: v.expect("timeline"), Operations: []any{setMarkers(shotMarker(1, 0, cam), shotMarker(2, 10, cam))}})
	job, err := exportJob(t, f.a, creativescene.ExportJobInput{DocumentID: sc.doc, CanvasID: sc.canvas, Passes: []string{"clay"}})
	if err != nil {
		t.Fatal(err)
	}
	claimed := claimOne(t, f.a)
	complete := func(shots ...any) (creativescene.CompleteResponse, error) {
		rev := readScene(t, f.a, sc.doc).Revision
		return completeExportJob(t, f.a, map[string]any{"job_id": job.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded",
			"export": map[string]any{"scene_revision": jsonRevision(rev), "shots": shots}})
	}
	if _, err := complete(shot(cam, img("clay", stage(t, f, f.a, "image")))); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("cameras for a job of shots: %v", err)
	}
	resp, err := complete(shotExport(markerID(2), img("clay", stage(t, f, f.a, "image"))), shotExport(markerID(1), img("clay", stage(t, f, f.a, "image"))))
	if err != nil || resp.State != creativescene.JobSucceeded || len(resp.Result.Export.Nodes) != 2 {
		t.Fatalf("complete %+v %v", resp, err)
	}
	nodes := resp.Result.Export.Nodes
	if *nodes[0].MarkerID != markerID(1) || *nodes[1].MarkerID != markerID(2) {
		raw, _ := json.Marshal(nodes)
		t.Fatalf("nodes %s, want rows in the job's shot order", raw)
	}
}

func TestCompleteExportByCameraFrameMismatchRejected(t *testing.T) {
	f := setup(t)
	waiter := &fakeWaiter{}
	creativescene.SetJobWaiterForTest(t, waiter)
	sc := newSceneCanvas(t, f.a)
	cam := objectID(1)
	addObjects(t, f.a, sc.doc, camera(cam, 1))

	// Case 1: non-zero frame job rejects omitted frame and wrong frame, accepts matching frame.
	frame25 := 25
	job25, err := exportJob(t, f.a, creativescene.ExportJobInput{DocumentID: sc.doc, CanvasID: sc.canvas, CameraObjectIDs: []string{cam}, Frame: &frame25, Passes: []string{"clay"}})
	if err != nil {
		t.Fatal(err)
	}
	claimed := claimOne(t, f.a)
	rev := readScene(t, f.a, sc.doc).Revision
	up := stage(t, f, f.a, "image")
	for _, bad := range []map[string]any{
		shot(cam, img("clay", up)),
		{"camera_object_id": cam, "frame": 10, "images": []any{img("clay", up)}},
		{"camera_object_id": cam, "frame": nil, "images": []any{img("clay", up)}},
	} {
		if _, err := completeExportJob(t, f.a, map[string]any{
			"job_id": job25.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded",
			"export": map[string]any{"scene_revision": jsonRevision(rev), "shots": []any{bad}},
		}); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("mismatched shot %v: got %v, want validation error", bad, err)
		}
	}
	resp, err := completeExportJob(t, f.a, map[string]any{
		"job_id": job25.ID, "claim_token": claimed.ClaimToken, "outcome": "succeeded",
		"export": map[string]any{"scene_revision": jsonRevision(rev), "shots": []any{
			map[string]any{"camera_object_id": cam, "frame": 25, "images": []any{img("clay", up)}},
		}},
	})
	if err != nil || resp.State != creativescene.JobSucceeded || len(resp.Result.Export.Nodes) != 1 {
		t.Fatalf("matching frame 25 complete = %+v, err=%v", resp, err)
	}
	node := canvasNode(t, f.a, sc.canvas, resp.Result.Export.Nodes[0].NodeID)
	if b := basedOn(t, node); b["frame"] != float64(25) || b["marker_id"] != nil {
		t.Fatalf("completed camera frame 25 based_on = %v", b)
	}

	// Case 2: default frame-0 job rejects unexpected non-zero frame report.
	job0, err := exportJob(t, f.a, creativescene.ExportJobInput{DocumentID: sc.doc, CanvasID: sc.canvas, CameraObjectIDs: []string{cam}, Passes: []string{"clay"}})
	if err != nil {
		t.Fatal(err)
	}
	claimed0 := claimOne(t, f.a)
	up0 := stage(t, f, f.a, "image")
	if _, err := completeExportJob(t, f.a, map[string]any{
		"job_id": job0.ID, "claim_token": claimed0.ClaimToken, "outcome": "succeeded",
		"export": map[string]any{"scene_revision": jsonRevision(rev), "shots": []any{
			map[string]any{"camera_object_id": cam, "frame": 25, "images": []any{img("clay", up0)}},
		}},
	}); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("frame-0 job accepted non-zero frame report: %v", err)
	}
	if resp0, err := completeExportJob(t, f.a, map[string]any{
		"job_id": job0.ID, "claim_token": claimed0.ClaimToken, "outcome": "succeeded",
		"export": map[string]any{"scene_revision": jsonRevision(rev), "shots": []any{shot(cam, img("clay", up0))}},
	}); err != nil || resp0.State != creativescene.JobSucceeded {
		t.Fatalf("frame-0 job matching completion = %+v, err=%v", resp0, err)
	}
}
