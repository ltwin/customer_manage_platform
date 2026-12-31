//go:build shootdemo

package creativeagent

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
)

func TestV34WorkContext(t *testing.T) {
	s := &StudioContext{Frame: 0, Eye: []float64{0, 1, 2}, Direction: []float64{0, 0, -1}, FocalMM: 35, Aspect: "2:3", Lights: []studioLight{}}
	if !s.valid() {
		t.Fatal("valid view rejected")
	}
	s.PendingIDs = []string{"not an id"}
	if s.valid() {
		t.Fatal("bad pending object")
	}
	s.PendingIDs = nil
	s.Joints = map[string][]float64{"instructions": {1, 0, 0}}
	if s.valid() {
		t.Fatal("arbitrary joint")
	}
	s.Joints = map[string][]float64{"prop_high": {1, 0, 0}}
	if !s.valid() {
		t.Fatal("missing held prop point")
	}
	s.Frame = -1
	if s.valid() {
		t.Fatal("negative frame")
	}
}

func TestV36StudioTools(t *testing.T) { checkStudioTool(t, true, false, false) }

func TestV34StudioTools(t *testing.T) { checkStudioTool(t, false, false, false) }

func TestV37StudioMeter(t *testing.T) { checkStudioTool(t, true, true, false) }

func TestV40TrackingCommand(t *testing.T) { checkStudioTool(t, true, true, true) }

func checkStudioTool(t *testing.T, fixtures, meter, tracking bool) {
	t.Helper()
	original := extensionTools
	t.Cleanup(func() { extensionTools = original })
	registerStudioTools(fixtures, meter, tracking, false)
	f, c, doc := studioSet(t)
	t.Chdir("../../..")
	id, lamp := sceneObjectID("cam"), sceneObjectID("key")
	ctx := t.Context()
	marker1, marker2 := "smk_000000000000000000001", "smk_000000000000000000002"
	consent := f.sceneConsent(c.ID)
	run, err := f.startSceneRun(c.ID, consent.ID, map[string]any{"document_id": doc, "selected_object_ids": []string{}, "studio": map[string]any{
		"frame": 0, "draft": !meter, "eye": []float64{0, 1, 3}, "direction": []float64{0, 0, -1}, "aspect": "2:3", "lights": []any{}, "focal_mm": 45, "selected_id": lamp}})
	if err != nil {
		t.Fatal(err)
	}
	held, err := f.service.claimRun(ctx, f.alice, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	task, err := f.service.newRunExecution(ctx, f.alice, held)
	if err != nil {
		t.Fatal(err)
	}
	h := task.runtime
	if !h.focus.studio {
		t.Fatal("studio was lost from frozen input")
	}
	if !h.allowed("adjust_studio") || !h.allowed("inspect_studio") {
		t.Fatal("studio bindings not available")
	}
	view := studioTool{h: h, fixtures: fixtures, meter: meter, tracking: tracking}
	edit := studioTool{h: h, write: true, fixtures: fixtures, meter: meter, tracking: tracking}
	raw := func(a map[string]any) string {
		a["document_id"] = doc
		a["frame"] = 0
		b, _ := json.Marshal(a)
		return string(b)
	}
	initial, err := view.InvokableRun(ctx, raw(map[string]any{}))
	if err != nil || !strings.Contains(initial, `"revision":1`) {
		t.Fatal(initial, err)
	}
	if _, err = view.InvokableRun(ctx, raw(map[string]any{"power": 42})); err == nil {
		t.Fatal("read accepted write fields")
	}
	first := map[string]any{"document_id": doc, "based_on_revision": 1, "operations": []any{map[string]any{
		"op": "add_objects", "objects": []any{
			map[string]any{"id": id, "kind": "camera", "name": "机位", "camera": map[string]any{"aspect": "2:3", "focal_mm": 35}, "transform": map[string]any{"position": []float64{0, 1, 4}}},
			map[string]any{"id": lamp, "kind": "light", "name": "主灯", "light": map[string]any{"type": "area", "intensity": 48}},
		}}}}
	change := func(step string, a map[string]any) {
		b, _ := json.Marshal(a)
		if _, err := h.editScene(ctx, step, string(b)); err != nil {
			t.Fatal(step, err)
		}
	}
	if meter {
		first["operations"] = append(first["operations"].([]any), map[string]any{
			"op": "set_environment", "environment": map[string]any{"sky": map[string]any{"kind": "color", "color": "#000000"}, "ambient": map[string]any{"color": "#ffffff", "intensity": 0}, "fog": nil},
		})
	}
	change("base", first)
	change("markers", map[string]any{"document_id": doc, "based_on_revision": 2, "operations": []any{
		map[string]any{"op": "add_shot", "name": "一", "id": marker1, "camera_object_id": id, "frame": 0},
		map[string]any{"op": "add_shot", "name": "二", "id": marker2, "camera_object_id": id, "frame": 12}}})
	opts := map[string]any{"based_on_revision": 3, "change_ev": -1}
	if fixtures {
		opts["modifier"] = "dish"
		opts["grid"] = 25
		opts["gel"] = "red"
	}
	request := raw(opts)
	call := func(step, args string) map[string]any {
		result, err := edit.InvokableRun(withToolStep(ctx, step), args)
		if err != nil {
			t.Fatal(step, err)
		}
		var v map[string]any
		if json.Unmarshal([]byte(result), &v) != nil || v["written_revision"] == nil {
			t.Fatal(step, result)
		}
		return v
	}
	if tracking {
		cameraTrack := map[string]any{"mode": "upright", "target_id": lamp, "anchor": []float64{.33, .36}, "focus_id": lamp, "focus_bone": "origin"}
		request := raw(map[string]any{"based_on_revision": 3, "object_id": id, "track": cameraTrack, "roll_deg": 15, "meter_at": []float64{0, 1, 0}})
		got := call("track", request)
		if got["written_revision"] != 4.0 || got["tracking"] == nil {
			t.Fatal(got)
		}
		if call("track", request)["revision"] != 4.0 {
			t.Fatal("lost idempotency")
		}
		if _, err := edit.InvokableRun(withToolStep(ctx, "stale"), request); err == nil {
			t.Fatal("stale accepted")
		}
		s := creativescene.Scene{Objects: f.objectsOf(doc)}
		for _, at := range []int{0, 12} {
			for _, o := range creativescene.EvaluateAt(s, at).Objects {
				if o.ID != id {
					continue
				}
				if at == 0 && (o.Tracking == nil || o.Tracking.Roll != 15 || o.Tracking.Target.ObjectID != lamp || !*o.Camera.DepthOfField) {
					t.Fatal("tracking not saved", o)
				}
				if at == 12 && ((o.Tracking != nil && o.Tracking.Target != nil) || *o.Camera.DepthOfField) {
					t.Fatal("next shot changed", o)
				}
			}
		}
		return
	}
	if meter {
		target := []float64{0, 1, 0}
		call("expose", raw(map[string]any{"based_on_revision": 3, "object_id": id, "iso": 100, "shutter_s": .005, "f_stop": 5.6, "meter_at": target}))
		env := call("ambient", raw(map[string]any{"based_on_revision": 4, "ambient_iso": 400, "ambient_shutter_s": .01, "ambient_f_stop": 2.8, "meter_at": target}))
		if env["meter"].(map[string]any)["ambient_lux"] != 490.0 {
			t.Fatal("meter", env)
		}
		call("mount", raw(map[string]any{"based_on_revision": 5, "object_id": lamp, "head": "ad200", "modifier": "reflector", "flash_thirds": -15, "distance_m": 2, "height_m": 1, "aim_at": target, "meter_at": target}))
		solve := raw(map[string]any{"based_on_revision": 6, "object_id": lamp, "modifier": "octa60", "grid": 40, "match_exposure": true, "meter_at": target})
		got := call("solve", solve)
		if call("solve", solve)["revision"] != 7.0 {
			t.Fatal("non-idempotent solve")
		}
		off, ok := got["meter"].(map[string]any)["offset_ev"].(float64)
		if !ok || off > .17 || off < -0.17 {
			t.Fatal(got)
		}
		r, err := view.InvokableRun(ctx, raw(map[string]any{"meter_at": target}))
		if err != nil || !strings.Contains(r, "match_thirds") {
			t.Fatal(r, err)
		}
		if _, err = edit.InvokableRun(withToolStep(ctx, "stale"), solve); err == nil {
			t.Fatal("stale solve")
		}
		objects := f.objectsOf(doc)
		for _, o := range creativescene.EvaluateAt(creativescene.Scene{Objects: objects}, 12).Objects {
			if (o.ID == lamp && o.Light.Fixture != nil && o.Light.Fixture.Head != "none") || (o.ID == id && *o.Camera.ExposureMode == "photo") {
				t.Fatal("leaked into next shot", o)
			}
		}
		return
	}
	v := call("dim", request)
	if v["scope"] != "frame" || v["object_id"] != lamp || v["revision"] != 4.0 {
		t.Fatal(v)
	}
	if call("dim", request)["revision"] != 4.0 {
		t.Fatal("non-idempotent replay")
	}
	if _, err := edit.InvokableRun(withToolStep(ctx, "stale"), request); err == nil {
		t.Fatal("stale change should be refused")
	}
	call("lens", raw(map[string]any{"based_on_revision": 4, "object_id": id, "focal_mm": 85, "roll_deg": -10}))
	item := call("new", raw(map[string]any{"based_on_revision": 5, "fixture": "strip", "distance_m": 2, "height_m": 1.9, "azimuth_deg": 135, "aim_at": []float64{1, 1.5, 0}}))
	objects := f.objectsOf(doc)
	if len(objects) != 4 || h.docRevision(t, doc) != 6 {
		t.Fatal("wrong revision", len(objects))
	}
	for _, frame := range []int{0, 12} {
		state := creativescene.EvaluateAt(creativescene.Scene{Objects: objects}, frame)
		found := 0
		for _, o := range state.Objects {
			switch o.ID {
			case lamp:
				found++
				if fixtures {
					k := o.Light.Fixture
					if frame == 0 && (k == nil || k.Modifier != "dish" || k.Grid != 25 || k.Gel != "red") {
						t.Fatal("no attachment", k)
					}
					if frame == 12 && k != nil && k.Head != "none" {
						t.Fatal("overwrote other shot")
					}
				}
				if want := map[int]float64{0: 24, 12: 48}[frame]; o.Light.Intensity == nil || *o.Light.Intensity != want {
					t.Fatal("lamp", frame, o.Light)
				}
			case id:
				found++
				if want := map[int]float64{0: 85, 12: 35}[frame]; o.Camera.FocalMM == nil || *o.Camera.FocalMM != want {
					t.Fatal("lens", frame, o.Camera)
				}
			case item["object_id"]:
				found++
				if fixtures && (o.Light.Fixture == nil || o.Light.Fixture.Modifier != "strip") {
					t.Fatal("lost fixture id")
				}
				if o.Visible != (frame == 0) {
					t.Fatal("cross-frame light", frame)
				}
			}
		}
		if found != 3 {
			t.Fatal("lost object")
		}
	}
	if n := f.count("creative_document_revisions", "document_id=$1 AND run_id=$2 AND actor_kind='agent'", doc, run.ID); n != 5 {
		t.Fatalf("%d assistant writes", n)
	}
}
