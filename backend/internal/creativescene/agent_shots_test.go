package creativescene_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Decoupled assistant scene tools (AC-6): shots are pure bookmarks on timeline;
// read_scene(frame) evaluates arbitrary frames and returns keyframes; edit_scene
// writes frame-scoped keyframes with optional preserve_frames and zero timeline
// dependency.

const shotRun = "ccrn_shots"

func intPtr(v int) *int { return &v }

type shotAgent struct {
	t     *testing.T
	scope store.AccountScope
	doc   string
}

func (a shotAgent) edit(frame *int, preserve []int, ops ...any) (creativescene.EditResult, error) {
	a.t.Helper()
	got, err := agentEdit(a.t, a.scope, creativescene.EditInput{DocumentID: a.doc, RunID: shotRun, Frame: frame, PreserveFrames: preserve,
		BasedOn: int64(readScene(a.t, a.scope, a.doc).Revision), Operations: raws(a.t, ops...)})
	if err != nil {
		return creativescene.EditResult{}, err
	}
	res, ok := got.(creativescene.EditResult)
	if !ok {
		a.t.Fatalf("edit at %v: %#v", frame, got)
	}
	return res, nil
}

func (a shotAgent) mustEdit(frame *int, preserve []int, ops ...any) creativescene.EditResult {
	a.t.Helper()
	res, err := a.edit(frame, preserve, ops...)
	if err != nil {
		a.t.Fatalf("edit at %v: %v", frame, err)
	}
	return res
}

func (a shotAgent) read(frame *int) creativescene.SceneRead {
	a.t.Helper()
	r, err := agentRead(a.t, a.scope, creativescene.ReadInput{DocumentID: a.doc, Frame: frame})
	if err != nil {
		a.t.Fatal(err)
	}
	return r
}

func (a shotAgent) object(frame *int, id string) creativescene.ObjectView {
	a.t.Helper()
	for _, o := range a.read(frame).Objects {
		if o.ID == id {
			return o
		}
	}
	a.t.Fatalf("object %s missing at %v", id, frame)
	return creativescene.ObjectView{}
}

func addShotAt(name string, frame int, camera string) op {
	return op{"op": "add_shot", "name": name, "frame": frame, "camera_object_id": camera}
}

func TestAssistantBuildsDecoupledShotsAndKeyframes(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	cam, cam2, subject, wall := objectID(1), objectID(2), objectID(3), objectID(4)
	addObjects(t, f.a, doc, camera(cam, 1), camera(cam2, 2), box(subject, nil, 3), box(wall, nil, 4))
	a := shotAgent{t: t, scope: f.a, doc: doc}

	// Create 3 shots including two on the same frame (frame 10 dual cameras).
	res := a.mustEdit(nil, nil,
		addShotAt("回头", 0, cam),
		addShotAt("前进全景", 10, cam),
		addShotAt("前进特写", 10, cam2),
		addShotAt("拔剑", 20, cam),
	)
	if len(res.AddedShots) != 4 {
		t.Fatalf("added %v", res.AddedShots)
	}
	twoWide, three := res.AddedShots[1], res.AddedShots[3]
	tl := a.read(nil).Timeline
	if tl == nil || len(tl.Shots) != 4 || tl.Shots[1].ID != twoWide || tl.Shots[1].Frame != 10 || tl.Shots[2].Frame != 10 || tl.Shots[2].CameraObjectID != cam2 || tl.Shots[3].Frame != 20 {
		t.Fatalf("timeline %+v", tl)
	}

	// AC-6: edit frame 10 while preserving frames 0 and 20; timeline unit is untouched.
	beforeTimelineRev := readScene(t, f.a, doc).UnitRevs["timeline"]
	a.mustEdit(intPtr(10), []int{0, 20},
		op{"op": "update_objects", "updates": []any{
			map[string]any{"object_id": subject, "transform": at(0, 0, -2)},
			map[string]any{"object_id": cam, "camera": map[string]any{"focal_mm": 85}},
		}})
	if got := readScene(t, f.a, doc).UnitRevs["timeline"]; got != beforeTimelineRev {
		t.Fatalf("frame edit changed timeline rev from %s to %s", beforeTimelineRev, got)
	}
	for _, c := range []struct {
		frame int
		z     float64
		focal float64
	}{{0, 0, 35}, {10, -2, 85}, {20, 0, 35}} {
		if z := a.object(intPtr(c.frame), subject).Transform.Position[2]; z != c.z {
			t.Errorf("subject at frame %d: z %v, want %v", c.frame, z, c.z)
		}
		if focal := *a.object(intPtr(c.frame), cam).Camera.FocalMM; focal != c.focal {
			t.Errorf("camera at frame %d: %v mm, want %v", c.frame, focal, c.focal)
		}
	}
	// read_scene returns at_frame, animated paths AND actual animation keyframes.
	r10 := a.read(intPtr(10))
	if r10.AtFrame == nil || *r10.AtFrame != 10 {
		t.Fatalf("read at frame 10: at_frame=%v", r10.AtFrame)
	}
	subView := a.object(intPtr(10), subject)
	if !slices.Equal(subView.Animated, []string{"transform.position"}) || len(subView.Animation["transform.position"].Keys) != 3 {
		t.Fatalf("subject animation in read_scene: animated=%v anim=%+v", subView.Animated, subView.Animation)
	}

	// Base write without frame to a keyed property is refused; unkeyed wall succeeds.
	beforeRev := readScene(t, f.a, doc).Revision
	_, err := a.edit(nil, nil, moveOp(subject, 5))
	if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), subject+" 的 transform.position") || !strings.Contains(publicMessage(err), "frame") {
		t.Fatalf("unkeyed write to keyed property: %v", err)
	}
	if readScene(t, f.a, doc).Revision != beforeRev {
		t.Fatal("refused edit advanced revision")
	}
	a.mustEdit(nil, nil, moveOp(wall, 4))
	for _, fr := range []int{0, 10, 20} {
		if x := a.object(intPtr(fr), wall).Transform.Position[0]; x != 4 {
			t.Errorf("wall at frame %d: x %v, want 4", fr, x)
		}
	}

	// AC-2: adding, moving, and removing shots have ZERO side effects on keyframes.
	beforeKeys := readScene(t, f.a, doc).object(t, subject).Animation
	a.mustEdit(nil, nil,
		addShotAt("新建无副作用", 15, cam),
		op{"op": "update_shot", "id": twoWide, "frame": 12},
		op{"op": "remove_shot", "id": three},
	)
	afterKeys := readScene(t, f.a, doc).object(t, subject).Animation
	if !reflect.DeepEqual(beforeKeys, afterKeys) {
		t.Fatalf("shot bookmark ops mutated keyframes:\nbefore=%+v\nafter =%+v", beforeKeys, afterKeys)
	}

	// look_at at frame 10 uses frame-10 world positions and preserves frame 0.
	rotation := a.object(intPtr(0), cam).Transform.Rotation
	a.mustEdit(intPtr(10), []int{0}, op{"op": "update_objects", "updates": []any{map[string]any{"object_id": cam, "look_at": []float64{3, 0, -5}}}})
	if got := a.object(intPtr(0), cam).Transform.Rotation; !slices.Equal(got, rotation) {
		t.Errorf("look_at at frame 10 turned camera at frame 0: %v", got)
	}
	if slices.Equal(a.object(intPtr(10), cam).Transform.Rotation, rotation) {
		t.Error("look_at at frame 10 did not turn camera")
	}

	// Validation refusals for removed features & invalid args.
	for name, c := range map[string]struct {
		frame    *int
		preserve []int
		ops      []any
		want     string
	}{
		"shots with frame":              {intPtr(10), nil, []any{addShotAt("x", 30, cam)}, "不能与 frame 一起使用"},
		"add_shot missing frame":        {nil, nil, []any{op{"op": "add_shot", "name": "x", "camera_object_id": cam}}, "必须填写 frame"},
		"add_shot missing camera":       {nil, nil, []any{op{"op": "add_shot", "name": "x", "frame": 30}}, "必须绑定有效的 camera_object_id"},
		"add_shot removed copy_from":    {nil, nil, []any{op{"op": "add_shot", "name": "x", "frame": 30, "camera_object_id": cam, "copy_from": twoWide}}, "已移除 copy_from"},
		"update_shot empty camera":      {nil, nil, []any{op{"op": "update_shot", "id": twoWide, "camera_object_id": ""}}, "不能为空"},
		"removed only_in_shot":          {nil, nil, []any{op{"op": "add_objects", "objects": []any{func() map[string]any { o := box(objectID(9), nil, 9); o["only_in_shot"] = true; return o }()}}}, "only_in_shot 已移除"},
		"animation with frame":          {intPtr(10), nil, []any{clearPosition(subject, 0)}, "不能同时携带 animation"},
		"preserve_frames without frame": {nil, []int{0}, []any{moveOp(wall, 5)}, "preserve_frames 只能与 frame 一起使用"},
		"preserve_frames out of range":  {intPtr(10), []int{-1}, []any{moveOp(subject, 1)}, "preserve_frames 帧号须在"},
		"set_timeline direct":           {nil, nil, []any{op{"op": "set_timeline", "timeline": map[string]any{"fps": 30}}}, "add_shot"},
		"reparenting keyed object":      {nil, nil, []any{op{"op": "reparent_objects", "create_groups": []any{group(objectID(8), nil, 8)}, "moves": []any{map[string]any{"object_id": subject, "parent_id": objectID(8)}}}}, "改挂会让"},
	} {
		if _, err := a.edit(c.frame, c.preserve, c.ops...); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), c.want) {
			t.Errorf("%s: %v, want it to say %q", name, err, c.want)
		}
	}

	// Clearing channel with base value allows reparenting.
	a.mustEdit(nil, nil, clearPosition(subject, -2))
	if got := a.object(nil, subject).Animated; len(got) != 0 {
		t.Errorf("subject still animated %v", got)
	}
	a.mustEdit(nil, nil, op{"op": "reparent_objects", "create_groups": []any{group(objectID(8), nil, 8)}, "moves": []any{map[string]any{"object_id": subject, "parent_id": objectID(8)}}})

	// Partial transform with yaw_deg leaves other components alone.
	prior := a.object(intPtr(10), subject)
	a.mustEdit(intPtr(10), []int{0}, op{"op": "update_objects", "updates": []any{op{
		"object_id": subject, "name": prior.Name, "yaw_deg": 90,
		"transform": op{"scale": []float64{2, 2, 2}},
	}}})
	got := a.object(intPtr(10), subject).Transform
	if !slices.Equal(got.Position, prior.Transform.Position) || slices.Equal(got.Rotation, prior.Transform.Rotation) ||
		!slices.Equal(got.Scale, []float64{2, 2, 2}) {
		t.Errorf("partial transform with yaw: %+v", got)
	}
}

func TestAssistantReadSceneBudgetDropsAnimationBeforeDetails(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	subject := objectID(1)
	addObjects(t, f.a, doc, box(subject, nil, 1))
	keys := make([]op, 0, 80)
	for i := range 80 {
		keys = append(keys, keyAt("transform.position", i*5, []float64{float64(i), 0, 0}))
	}
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(placement(subject)), Operations: []any{
		animate(subject, sets(keys...)),
	}})

	full, err := agentRead(t, f.a, creativescene.ReadInput{DocumentID: doc, Frame: intPtr(50), ObjectIDs: []string{subject}})
	if err != nil {
		t.Fatal(err)
	}
	if len(full.Objects) != 1 || len(full.Objects[0].Animation["transform.position"].Keys) != 80 {
		t.Fatalf("unbounded read did not include 80 keys: %+v", full.Objects)
	}
	fullBytes, _ := json.Marshal(full)
	tight, err := agentRead(t, f.a, creativescene.ReadInput{DocumentID: doc, Frame: intPtr(50), ObjectIDs: []string{subject}, MaxBytes: len(fullBytes) - 500})
	if err != nil {
		t.Fatal(err)
	}
	if len(tight.Objects) != 1 || tight.Brief || tight.OmittedObjects != 0 {
		t.Fatalf("expected object detail retained after dropping animation: brief=%v omitted=%d objs=%d", tight.Brief, tight.OmittedObjects, len(tight.Objects))
	}
	if len(tight.Objects[0].Animation) != 0 || !slices.Equal(tight.Objects[0].Animated, []string{"transform.position"}) || tight.Objects[0].Transform.Position[0] != 10 {
		t.Fatalf("expected evaluated transform + animated paths with animation dropped: %+v", tight.Objects[0])
	}
	if !strings.Contains(tight.Note, "关键帧数组太长已省略") {
		t.Fatalf("expected omission guidance note, got %q", tight.Note)
	}
}

func clearPosition(id string, z float64) op {
	return op{"op": "update_objects", "updates": []any{map[string]any{"object_id": id, "transform": at(0, 0, z), "animation": map[string]any{"clear": []any{"transform.position"}}}}}
}

const (
	spotAngle = 42 * math.Pi / 180
	spotColor = "#AABBCC"
	sunPath   = "environment.sky.sun_elevation_deg"
	evPath    = "render.exposure_ev"
)

func sceneWithSpotShots(t *testing.T, scope store.AccountScope) (shotAgent, string, string) {
	t.Helper()
	doc, cam, light := createScene(t, scope), objectID(1), objectID(2)
	addObjects(t, scope, doc, camera(cam, 1), withContent(light, "light", 2, op{
		"type": "spot", "intensity": 520, "angle": spotAngle, "color": spotColor, "cast_shadow": true,
	}))
	v := readScene(t, scope, doc)
	mustSend(t, scope, batch{DocumentID: doc, Expected: v.expect("timeline", "environment"), Operations: []any{
		setMarkers(shotMarker(1, 0, cam), shotMarker(2, 30, cam), shotMarker(3, 60, cam)),
		op{"op": "set_environment", "environment": op{
			"sky":     op{"kind": "procedural", "sun_elevation_deg": 35, "sun_azimuth_deg": 135, "turbidity": 3},
			"ambient": op{"color": "#FFFFFF", "intensity": 0.3}, "fog": nil,
		}},
	}})
	return shotAgent{t: t, scope: scope, doc: doc}, cam, light
}

func updateShotLight(id string, fields op) op {
	return op{"op": "update_objects", "updates": []any{op{"object_id": id, "light": fields}}}
}

func setShotSettings(unit string, fields any) op {
	return op{"op": "set_" + unit, unit: fields}
}

func assertShotUnchanged(t *testing.T, before, after creativescene.Scene, frame int, cam string) {
	t.Helper()
	was, now := creativescene.EvaluateAt(before, frame), creativescene.EvaluateAt(after, frame)
	w, err := json.Marshal(was)
	if err != nil {
		t.Fatal(err)
	}
	n, err := json.Marshal(now)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(w, n) {
		t.Errorf("frame %d changed from %s to %s", frame, w, n)
	}
	fpBefore, okBefore := creativescene.Fingerprint(was, cam, creativescene.PassLit)
	fpAfter, okAfter := creativescene.Fingerprint(now, cam, creativescene.PassLit)
	if !okBefore || !okAfter || fpBefore != fpAfter {
		t.Errorf("frame %d changed fingerprint from %q to %q", frame, fpBefore, fpAfter)
	}
}

func TestAssistantRejectsFogFieldsAtFrameWhenFogIsDisabled(t *testing.T) {
	f := setup(t)
	a, _, _ := sceneWithSpotShots(t, f.a)
	before := readScene(t, f.a, a.doc)
	if before.Scene.Environment.Fog != nil {
		t.Fatal("fixture must have fog disabled")
	}
	for _, tc := range []struct {
		name, message string
		fields        op
	}{
		{name: "flat field", message: "environment.fog.color 字段名不合法", fields: op{"fog.color": "#ffffff"}},
		{name: "nested field", message: "environment.fog", fields: op{"fog": op{"color": "#ffffff"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := a.edit(intPtr(30), []int{0, 60}, setShotSettings("environment", tc.fields))
			wantErr(t, err, creativeops.ErrValidation)
			if msg := publicMessage(err); !strings.Contains(msg, tc.message) {
				t.Fatalf("message %q, want %q", msg, tc.message)
			}
			if got := readScene(t, f.a, a.doc).Revision; got != before.Revision {
				t.Fatalf("refused fog edit advanced revision from %v to %v", before.Revision, got)
			}
		})
	}
}

func TestAssistantRotationEditKeepsReloadedFrameFingerprint(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	a := shotAgent{t: t, scope: f.a, doc: doc}
	const protected, target = 19, 55
	const path = "transform.rotation"
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(placement(subject)), Operations: []any{
		animate(subject, sets(keyAt(path, 0, []float64{0, 0, 0, 1}),
			keyAt(path, 60, []float64{0, 0, 0.04198765308904786, 0.9991181296463766}))),
	}})
	before := readScene(t, f.a, doc).Scene
	edit := []float64{0, 1, 0, 0}
	a.mustEdit(intPtr(target), []int{protected}, op{"op": "update_objects", "updates": []op{
		{"object_id": subject, "transform": op{"rotation": edit}},
	}})
	after := readScene(t, f.a, doc).Scene
	assertShotUnchanged(t, before, after, protected, cam)
	shown := sceneView{Scene: creativescene.EvaluateAt(after, target)}
	if got := shown.object(t, subject).Transform.Rotation; !slices.Equal(got, edit) {
		t.Errorf("frame %d rotation = %v, want %v", target, got, edit)
	}
}

func TestAssistantIsolatesLightingEnvironmentAndExposure(t *testing.T) {
	f := setup(t)
	a, cam, light := sceneWithSpotShots(t, f.a)
	before := readScene(t, f.a, a.doc)
	env, render := before.Scene.Environment, before.Scene.Render
	elevation := 50.0
	env.Sky.SunElevationDeg, render.ExposureEV = &elevation, 2
	const angle = math.Pi / 3
	a.mustEdit(intPtr(30), []int{0, 60},
		updateShotLight(light, op{"intensity": 860, "color": "#ffd29b", "angle": angle, "cast_shadow": true}),
		setShotSettings("environment", env), setShotSettings("render", render),
	)

	after := readScene(t, f.a, a.doc)
	for _, frame := range []int{0, 60} {
		assertShotUnchanged(t, before.Scene, after.Scene, frame, cam)
		got := a.object(intPtr(frame), light).Light
		if *got.Angle != spotAngle || *got.Color != spotColor || *got.Intensity != 520 {
			t.Errorf("frame %d changed: %+v", frame, got)
		}
	}
	if got := a.object(intPtr(30), light).Light; *got.Angle != angle || *got.Color != "#ffd29b" || *got.Intensity != 860 || !*got.CastShadow {
		t.Errorf("spotlight did not get isolated edits: %+v", got)
	}
	r := a.read(intPtr(30))
	if *r.Environment.Sky.SunElevationDeg != elevation || r.Render.ExposureEV != 2 ||
		!slices.Equal(r.Animated, []string{sunPath, evPath}) || len(r.Animation[evPath].Keys) != 3 {
		t.Fatalf("frame settings/animation %+v", r)
	}
	if after.UnitRevs["timeline"] != before.UnitRevs["timeline"] {
		t.Fatalf("timeline advanced: %s → %s", before.UnitRevs["timeline"], after.UnitRevs["timeline"])
	}
	if _, err := a.edit(intPtr(30), []int{0, 60}, setShotSettings("environment", r.Environment)); !errors.Is(err, creativeops.ErrValidation) ||
		!strings.Contains(publicMessage(err), "没有实际改动") {
		t.Fatalf("unchanged frame environment: %v", err)
	}
	var targets []creativescene.ChangeTarget
	for _, entry := range runChanges(t, f.a, a.doc, shotRun).Entries {
		targets = append(targets, entry.Target)
	}
	want := []creativescene.ChangeTarget{{Kind: "object", ObjectID: light}, {Kind: "unit", Unit: "environment"}, {Kind: "unit", Unit: "render"}}
	if len(targets) != len(want) {
		t.Fatalf("run targets %v, want %v", targets, want)
	}
	for _, target := range want {
		if !slices.Contains(targets, target) {
			t.Errorf("run targets %v, missing %v", targets, target)
		}
	}
}

func TestAssistantIsolatesTracksWithExistingFreeKeys(t *testing.T) {
	f := setup(t)
	a, cam, light := sceneWithSpotShots(t, f.a)
	a.mustEdit(nil, nil, animate(light, sets(keyAt("light.angle", 10, spotAngle), keyAt("light.color", 10, spotColor))))
	before := readScene(t, f.a, a.doc).Scene
	a.mustEdit(intPtr(30), []int{0, 60}, updateShotLight(light, op{"angle": math.Pi / 3, "color": "#aabbcc"}))
	after := readScene(t, f.a, a.doc)
	for _, frame := range []int{0, 60} {
		assertShotUnchanged(t, before, after.Scene, frame, cam)
	}
	for _, path := range []string{"light.angle", "light.color"} {
		var frames []int
		for _, k := range after.object(t, light).Animation[path].Keys {
			frames = append(frames, k.Frame)
		}
		if !slices.Equal(frames, []int{10, 30, 60}) {
			t.Errorf("%s frames %v, want only the free key, target and needed anchor", path, frames)
		}
	}
	if got := a.object(intPtr(30), light).Light; *got.Angle != math.Pi/3 || *got.Color != "#aabbcc" {
		t.Errorf("target light %+v", got)
	}
}

func TestAssistantRefusesGlobalWritesAtFrame(t *testing.T) {
	f := setup(t)
	a, _, light := sceneWithSpotShots(t, f.a)
	before := readScene(t, f.a, a.doc)
	for _, tc := range []struct {
		field string
		op    op
	}{
		{"light.cast_shadow", updateShotLight(light, op{"cast_shadow": false, "intensity": 860})},
		{"environment.sky.kind", setShotSettings("environment", op{"sky": op{"kind": "color", "color": "#ffffff"}})},
		{"environment.fog", setShotSettings("environment", op{"fog": op{"color": "#ffffff", "near": 1, "far": 10}})},
		{"render.engine", setShotSettings("render", op{"engine": "realtime_gi", "exposure_ev": 2})},
		{"remove_objects", op{"op": "remove_objects", "object_ids": []string{light}}},
		{"add_objects", op{"op": "add_objects", "objects": []any{box(objectID(9), nil, 9)}}},
	} {
		t.Run(tc.field, func(t *testing.T) {
			ops := []any{tc.op}
			if tc.field != "light.cast_shadow" {
				ops = append([]any{updateShotLight(light, op{"intensity": 860})}, ops...)
			}
			_, err := a.edit(intPtr(30), []int{0, 60}, ops...)
			if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), tc.field) ||
				!strings.Contains(publicMessage(err), "全局") || !strings.Contains(publicMessage(err), "不带 frame 单独提交") {
				t.Fatalf("edit returned %v, want global field refusal for %s", err, tc.field)
			}
			after := readScene(t, f.a, a.doc)
			if after.Revision != before.Revision || !reflect.DeepEqual(before.Scene, after.Scene) {
				t.Fatal("refused edit changed the revision or scene")
			}
		})
	}
	point := objectID(3)
	addObjects(t, f.a, a.doc, withContent(point, "light", 3, op{"type": "point"}))
	if _, err := a.edit(intPtr(30), nil, updateShotLight(point, op{"angle": spotAngle})); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), "light.angle") {
		t.Fatalf("angle on a point light: %v", err)
	}
}

func TestAssistantFrameEditDoesNotConflictWithTimelineMove(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	before := readScene(t, f.a, doc)
	// Photographer concurrently moves markers (timeline changes).
	mustSend(t, f.a, batch{DocumentID: doc, Expected: before.expect("timeline"), Operations: []any{
		setMarkers(shotMarker(1, 0, cam), shotMarker(2, 15, cam)),
	}})
	// Assistant writes frame 10 keyframes using pre-move baseline: succeeds without timeline conflict.
	got, err := agentEdit(t, f.a, creativescene.EditInput{DocumentID: doc, RunID: shotRun, Frame: intPtr(10), PreserveFrames: []int{0},
		BasedOn: int64(before.Revision), Operations: raws(t, moveOp(subject, 5))})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := got.(creativescene.EditResult); !ok {
		t.Fatalf("frame edit conflicted with unrelated timeline move: %#v", got)
	}
}

func TestAssistantWritesFreeTransitions(t *testing.T) {
	f := setup(t)
	a, _, light := sceneWithSpotShots(t, f.a)
	ease := func(path string, from, to float64) op {
		start := keyAt(path, 0, from)
		start["interp"] = "ease_in_out"
		end := keyAt(path, 60, to)
		end["interp"] = "ease_in_out"
		return sets(start, end)
	}
	a.mustEdit(nil, nil, animate(light, ease("light.intensity", 520, 860)),
		animateScene("environment", ease(sunPath, 35, 75)), animateScene("render", ease(evPath, 0, 4)))
	v := readScene(t, f.a, a.doc)
	mid := sceneView{Scene: creativescene.EvaluateAt(v.Scene, 15)}
	if got := *mid.object(t, light).Light.Intensity; math.Abs(got-541.25) > 1e-9 ||
		math.Abs(*mid.Scene.Environment.Sky.SunElevationDeg-37.5) > 1e-9 || math.Abs(mid.Scene.Render.ExposureEV-0.25) > 1e-9 {
		t.Fatalf("ease-in-out at frame 15: intensity %v, environment %+v, render %+v", got, mid.Scene.Environment, mid.Scene.Render)
	}
	for path, keys := range map[string][]creativescene.Key{
		sunPath: v.Scene.Animation[sunPath].Keys, evPath: v.Scene.Animation[evPath].Keys,
		"light.intensity": v.object(t, light).Animation["light.intensity"].Keys,
	} {
		if len(keys) != 2 || keys[0].Frame != 0 || keys[1].Frame != 60 || keys[0].Interp != "ease_in_out" {
			t.Fatalf("free keys for %s: %+v", path, keys)
		}
	}

	env := v.Scene.Environment
	elevation := 50.0
	env.Sky.SunElevationDeg = &elevation
	for _, tc := range []struct {
		path string
		op   op
	}{
		{"light.intensity", updateShotLight(light, op{"intensity": 600})},
		{sunPath, setShotSettings("environment", env)},
		{evPath, setShotSettings("render", op{"exposure_ev": 1})},
	} {
		if _, err := a.edit(nil, nil, tc.op); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), tc.path) ||
			!strings.Contains(publicMessage(err), "frame") || !strings.Contains(publicMessage(err), "clear") {
			t.Errorf("write to keyed base %s: %v", tc.path, err)
		}
	}
	if after := readScene(t, f.a, a.doc); after.Revision != v.Revision {
		t.Fatal("a refused base edit made a revision")
	}
	env = v.Scene.Environment
	env.Ambient.Intensity = 0.4
	a.mustEdit(nil, nil, setShotSettings("environment", env)) // Echoes the unchanged keyed sun elevation.
	a.mustEdit(nil, nil, animateScene("environment", op{"delete": []any{op{"path": sunPath, "frame": 0}}}))
	if got := *a.read(intPtr(0)).Environment.Sky.SunElevationDeg; got != 75 {
		t.Errorf("after free deletion, frame 0 sun elevation %v, want 75", got)
	}
	a.mustEdit(nil, nil, op{"op": "set_render", "render": op{"exposure_ev": 1}, "animation": op{"clear": []string{evPath}}})
	if e := a.read(intPtr(30)).Render.ExposureEV; e != 1 {
		t.Errorf("cleared exposure = %v, want new base 1", e)
	}
}

func TestAssistantReadsPlaybackRangeWithoutShots(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline"), Operations: []any{
		op{"op": "set_timeline", "timeline": op{"range": op{"start": 8, "end": 60}}},
	}})
	a := shotAgent{t: t, scope: f.a, doc: doc}
	tl := a.read(nil).Timeline
	if tl == nil || len(tl.Shots) != 0 || tl.Range == nil || *tl.Range != (creativescene.FrameRange{Start: 8, End: 60}) {
		t.Fatalf("range-only timeline %+v", tl)
	}
}

func TestAssistantFrameEditPreservesExistingKeyInterp(t *testing.T) {
	f := setup(t)
	doc, cam, _ := shotScene(t, f.a)
	v := readScene(t, f.a, doc)
	stepKey := keyAt("camera.focal_mm", 10, 50)
	stepKey["interp"] = "constant"
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(cam)), Operations: []any{
		animate(cam, sets(stepKey, keyAt("camera.focal_mm", 20, 100))),
	}})
	a := shotAgent{t: t, scope: f.a, doc: doc}
	a.mustEdit(intPtr(10), []int{0}, op{"op": "update_objects", "updates": []op{
		{"object_id": cam, "camera": op{"focal_mm": 60}},
	}})
	after := readScene(t, f.a, doc)
	keys := after.object(t, cam).Animation["camera.focal_mm"].Keys
	if len(keys) != 3 || keys[0].Frame != 0 || keys[0].Interp != "linear" || keys[1].Frame != 10 || keys[1].Interp != "constant" {
		t.Fatalf("keys = %+v, want frame 0 linear anchor and frame 10 constant preserved", keys)
	}
	mid := sceneView{Scene: creativescene.EvaluateAt(after.Scene, 15)}
	if got := mid.object(t, cam).Camera.FocalMM; got == nil || *got != 60 {
		t.Fatalf("frame 15 focal_mm = %v, want 60 (constant step preserved)", got)
	}
}

func TestAssistantPreserveFramesKeepsBoundaryBoneQuaternionFingerprint(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	cam, her := objectID(1), objectID(2)
	boundary := []float64{0.00902564849544323, -0.025572670737089156, 0.012936762843468633, 0.9995485062505675}
	wantBoundary := []float64{0.009026, -0.025573, 0.012937, 0.999549}
	addObjects(t, f.a, doc, camera(cam, 1), posedBody(her, 2, map[string]any{
		"leftUpperArm": map[string]any{"rotation": boundary},
	}))
	before := readScene(t, f.a, doc).Scene
	a := shotAgent{t: t, scope: f.a, doc: doc}
	a.mustEdit(intPtr(10), []int{30}, op{"op": "update_objects", "updates": []op{
		{"object_id": her, "pose": map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 1, 0, 0}}}},
	}})
	after := readScene(t, f.a, doc).Scene
	assertShotUnchanged(t, before, after, 30, cam)
	keys := sceneView{Scene: after}.object(t, her).Animation["pose.leftUpperArm.rotation"].Keys
	var anchor []float64
	if len(keys) != 2 || keys[1].Frame != 30 || json.Unmarshal(keys[1].Value, &anchor) != nil || !slices.Equal(anchor, wantBoundary) {
		t.Fatalf("frame 30 anchor = %v (keys=%+v), want %v", anchor, keys, wantBoundary)
	}
}
