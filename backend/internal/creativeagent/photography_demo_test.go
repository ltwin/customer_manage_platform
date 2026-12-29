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

func TestV36StudioTools(t *testing.T) { checkStudioTool(t, true) }

func TestV34StudioTools(t *testing.T) { checkStudioTool(t, false) }

func checkStudioTool(t *testing.T, fixtures bool) {
	t.Helper()
	original := extensionTools
	t.Cleanup(func() { extensionTools = original })
	registerStudioTools(fixtures)
	f, c, doc := studioSet(t)
	t.Chdir("../../..")
	id, lamp := sceneObjectID("cam"), sceneObjectID("key")
	ctx := t.Context()
	marker1, marker2 := "smk_000000000000000000001", "smk_000000000000000000002"
	consent := f.sceneConsent(c.ID)
	run, err := f.startSceneRun(c.ID, consent.ID, map[string]any{"document_id": doc, "selected_object_ids": []string{}, "studio": map[string]any{
		"frame": 0, "draft": true, "eye": []float64{0, 1, 3}, "direction": []float64{0, 0, -1}, "aspect": "2:3", "lights": []any{}, "focal_mm": 45, "selected_id": lamp}})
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
	view := studioTool{h: h, fixtures: fixtures}
	edit := studioTool{h: h, write: true, fixtures: fixtures}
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
