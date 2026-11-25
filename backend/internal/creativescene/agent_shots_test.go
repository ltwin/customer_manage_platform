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

// Epic design「助手写入规则」: the assistant names a shot and the tool layer
// writes the keys S1–S6 need (AC-13, AC-14).

const shotRun = "ccrn_shots"

// shotAgent edits and reads one scene as the assistant, always at the
// current revision.
type shotAgent struct {
	t     *testing.T
	scope store.AccountScope
	doc   string
}

func (a shotAgent) edit(shot string, ops ...any) (creativescene.EditResult, error) {
	a.t.Helper()
	got, err := agentEdit(a.t, a.scope, creativescene.EditInput{DocumentID: a.doc, RunID: shotRun, Shot: shot,
		BasedOn: int64(readScene(a.t, a.scope, a.doc).Revision), Operations: raws(a.t, ops...)})
	if err != nil {
		return creativescene.EditResult{}, err
	}
	res, ok := got.(creativescene.EditResult)
	if !ok {
		a.t.Fatalf("edit at %q: %#v", shot, got)
	}
	return res, nil
}

func (a shotAgent) mustEdit(shot string, ops ...any) creativescene.EditResult {
	a.t.Helper()
	res, err := a.edit(shot, ops...)
	if err != nil {
		a.t.Fatalf("edit at %q: %v", shot, err)
	}
	return res
}

func (a shotAgent) read(shot string) creativescene.SceneRead {
	a.t.Helper()
	r, err := agentRead(a.t, a.scope, creativescene.ReadInput{DocumentID: a.doc, Shot: shot})
	if err != nil {
		a.t.Fatal(err)
	}
	return r
}

func (a shotAgent) object(shot, id string) creativescene.ObjectView {
	a.t.Helper()
	for _, o := range a.read(shot).Objects {
		if o.ID == id {
			return o
		}
	}
	a.t.Fatalf("object %s missing at %q", id, shot)
	return creativescene.ObjectView{}
}

func addShot(name, camera string, more ...string) op {
	o := op{"op": "add_shot", "name": name, "camera_object_id": camera}
	if len(more) > 0 {
		o["copy_from"] = more[0]
	}
	return o
}

func TestAssistantBuildsShots(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	cam, subject, wall := objectID(1), objectID(2), objectID(3)
	addObjects(t, f.a, doc, camera(cam, 1), box(subject, nil, 2), box(wall, nil, 3))
	a := shotAgent{t: t, scope: f.a, doc: doc}

	// Three shots in one edit, ten frames apart.
	res := a.mustEdit("", addShot("回头", cam), addShot("前进", cam), addShot("拔剑", cam))
	if len(res.AddedShots) != 3 {
		t.Fatalf("added %v", res.AddedShots)
	}
	one, two, three := res.AddedShots[0], res.AddedShots[1], res.AddedShots[2]
	tl := a.read("").Timeline
	if tl == nil || len(tl.Shots) != 3 || tl.Shots[1].ID != two || tl.Shots[1].Frame != 10 || tl.Shots[2].Frame != 20 || tl.Shots[0].CameraName == "" {
		t.Fatalf("timeline %+v", tl)
	}

	// AC-13: in shot 2 the subject steps forward and the lens goes to 85 mm.
	a.mustEdit(two,
		op{"op": "update_objects", "updates": []any{
			map[string]any{"object_id": subject, "transform": at(0, 0, -2)},
			map[string]any{"object_id": cam, "camera": map[string]any{"focal_mm": 85}},
		}})
	for _, c := range []struct {
		shot  string
		z     float64
		focal float64
	}{{one, 0, 35}, {two, -2, 85}, {three, 0, 35}} {
		if z := a.object(c.shot, subject).Transform.Position[2]; z != c.z {
			t.Errorf("subject at %s: z %v, want %v", c.shot, z, c.z)
		}
		if focal := *a.object(c.shot, cam).Camera.FocalMM; focal != c.focal {
			t.Errorf("camera at %s: %v mm, want %v", c.shot, focal, c.focal)
		}
	}
	if got := a.object("", subject).Animated; !slices.Equal(got, []string{"transform.position"}) {
		t.Errorf("subject animated %v, want only the position", got)
	}
	if r := a.read(two); r.AtShot != two {
		t.Errorf("read at shot 2: at %q", r.AtShot)
	}

	// AC-14: without a shot a keyed property is refused, the set is not.
	before := readScene(t, f.a, doc).Revision
	_, err := a.edit("", moveOp(subject, 5))
	if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), subject+" 的 transform.position") {
		t.Fatalf("unkeyed write to a keyed property: %v", err)
	}
	if readScene(t, f.a, doc).Revision != before {
		t.Fatal("a refused edit was written")
	}
	a.mustEdit("", moveOp(wall, 4))
	for _, s := range []string{one, two, three} {
		if x := a.object(s, wall).Transform.Position[0]; x != 4 {
			t.Errorf("wall at %s: x %v, want 4 in every shot", s, x)
		}
	}

	// S2b copies shot 2; S2a starts from the default state.
	res = a.mustEdit("", addShot("前进 B", cam, two), addShot("全景", cam))
	copied, fresh := res.AddedShots[0], res.AddedShots[1]
	if z := a.object(copied, subject).Transform.Position[2]; z != -2 || *a.object(copied, cam).Camera.FocalMM != 85 {
		t.Errorf("copy of shot 2: z %v", z)
	}
	if z := a.object(fresh, subject).Transform.Position[2]; z != 0 || *a.object(fresh, cam).Camera.FocalMM != 35 {
		t.Errorf("new shot: z %v", z)
	}

	// S3 and S4: moving shot 2 keeps its picture, removing shot 3 leaves no gap.
	a.mustEdit("", op{"op": "update_shot", "id": two, "frame": 15}, op{"op": "remove_shot", "id": three})
	if z := a.object(two, subject).Transform.Position[2]; z != -2 {
		t.Errorf("moved shot 2: z %v", z)
	}
	if r := a.read(""); len(r.Timeline.Shots) != 4 {
		t.Errorf("after move and remove: %+v", r.Timeline)
	}

	// S6: a card only in shot 2, absent from a shot made after.
	card := objectID(4)
	a.mustEdit(two, op{"op": "add_objects", "objects": []any{func() map[string]any { o := box(card, nil, 4); o["only_in_shot"] = true; return o }()}})
	if !*a.object(two, card).Visible || *a.object(one, card).Visible || *a.object("", card).Visible {
		t.Error("the card is not only in shot 2")
	}
	res = a.mustEdit("", addShot("收尾", cam))
	if *a.object(res.AddedShots[0], card).Visible {
		t.Error("the card shows in a new shot")
	}

	// look_at at a shot keys the rotation there only.
	rotation := a.object(one, cam).Transform.Rotation
	a.mustEdit(two, op{"op": "update_objects", "updates": []any{map[string]any{"object_id": cam, "look_at": []float64{3, 0, -5}}}})
	if got := a.object(one, cam).Transform.Rotation; !slices.Equal(got, rotation) {
		t.Errorf("look_at at shot 2 turned the camera in shot 1: %v", got)
	}
	if slices.Equal(a.object(two, cam).Transform.Rotation, rotation) {
		t.Error("look_at at shot 2 did not turn the camera there")
	}
	for name, c := range map[string]struct {
		shot string
		ops  []any
		want string
	}{
		"shots with a shot":          {two, []any{addShot("x", cam)}, "单独提交"},
		"only_in_shot alone":         {"", []any{op{"op": "add_objects", "objects": []any{func() map[string]any { o := box(objectID(9), nil, 9); o["only_in_shot"] = true; return o }()}}}, "要和 shot 一起用"},
		"clearing at a shot":         {two, []any{clearPosition(subject, 0)}, "单独提交"},
		"set_timeline":               {"", []any{op{"op": "set_timeline", "timeline": map[string]any{"fps": 30}}}, "add_shot"},
		"missing shot":               {"smk_000000000000000000009", []any{moveOp(subject, 1)}, "不存在"},
		"taken frame":                {"", []any{op{"op": "add_shot", "name": "x", "frame": 0, "camera_object_id": cam}}, "已经是分镜"},
		"reparenting a keyed object": {"", []any{op{"op": "reparent_objects", "create_groups": []any{group(objectID(8), nil, 8)}, "moves": []any{map[string]any{"object_id": subject, "parent_id": objectID(8)}}}}, "改挂会让"},
	} {
		if _, err := a.edit(c.shot, c.ops...); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), c.want) {
			t.Errorf("%s: %v, want it to say %q", name, err, c.want)
		}
	}

	// S5: cleared with its base value written, the subject stands where shot
	// 2 had it in every shot, and can be reparented now.
	a.mustEdit("", clearPosition(subject, -2))
	for _, s := range a.read("").Timeline.Shots {
		if z := a.object(s.ID, subject).Transform.Position[2]; z != -2 {
			t.Errorf("cleared subject at %s: z %v, want -2", s.ID, z)
		}
	}
	if got := a.object("", subject).Animated; len(got) != 0 {
		t.Errorf("subject still animated %v", got)
	}
	a.mustEdit("", op{"op": "reparent_objects", "create_groups": []any{group(objectID(8), nil, 8)}, "moves": []any{map[string]any{"object_id": subject, "parent_id": objectID(8)}}})

	// A partial transform with yaw leaves the shot's other components alone.
	prior := a.object(two, subject)
	a.mustEdit(two, op{"op": "update_objects", "updates": []any{op{
		"object_id": subject, "name": prior.Name, "yaw_deg": 90,
		"transform": op{"scale": []float64{2, 2, 2}},
	}}})
	got := a.object(two, subject).Transform
	if !slices.Equal(got.Position, prior.Transform.Position) || slices.Equal(got.Rotation, prior.Transform.Rotation) ||
		!slices.Equal(got.Scale, []float64{2, 2, 2}) {
		t.Errorf("partial transform with yaw: %+v", got)
	}
}

// clearPosition clears id's position channel and puts it at z everywhere.
func clearPosition(id string, z float64) op {
	return op{"op": "update_objects", "updates": []any{map[string]any{"object_id": id, "transform": at(0, 0, z), "animation": map[string]any{"clear": []any{"transform.position"}}}}}
}

// The baseline check covers what the expansion touches: a shot added on an
// old baseline conflicts with the photographer's change to a keyed camera.
func TestShotExpansionIsCheckedAgainstTheBaseline(t *testing.T) {
	f := setup(t)
	doc, cam, _ := shotScene(t, f.a)
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(cam)), Operations: []any{animate(cam, sets(keyAt("camera.focal_mm", 0, 35), keyAt("camera.focal_mm", 10, 50)))}})
	base := int64(readScene(t, f.a, doc).Revision)
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(cam)), Operations: []any{op{"op": "update_objects", "updates": []any{map[string]any{"object_id": cam, "camera": map[string]any{"label": "A 机"}}}}}})

	got, err := agentEdit(t, f.a, creativescene.EditInput{DocumentID: doc, RunID: shotRun, BasedOn: base, Operations: raws(t, addShot("新", cam))})
	if err != nil {
		t.Fatal(err)
	}
	conflict, ok := got.(*creativescene.WriteConflict)
	if !ok || !slices.ContainsFunc(conflict.Conflicts, func(c creativescene.ConflictEntry) bool { return c.ObjectID == cam && c.Part == "内容" }) {
		t.Fatalf("want a conflict on the camera's content, got %#v", got)
	}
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

func TestAssistantAddingShotsKeepsExistingExposureAndFingerprints(t *testing.T) {
	f := setup(t)
	doc, cam, _ := shotScene(t, f.a)
	a := shotAgent{t: t, scope: f.a, doc: doc}
	const source, copyFrame, freshFrame = 15, 25, 50
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline", "render"), Operations: []any{
		setMarkers(shotMarker(1, source, cam)),
		animateScene("render", sets(keyAt(evPath, 0, 0), keyAt(evPath, 100, 10))),
	}})
	before := readScene(t, f.a, doc).Scene
	requireExposure := func(s creativescene.Scene, frame int, want float64) {
		t.Helper()
		if got := creativescene.EvaluateAt(s, frame).Render.ExposureEV; got != want {
			t.Fatalf("frame %d exposure = %v, want %v", frame, got, want)
		}
	}
	requireExposure(before, source, 1.5)

	copyOp := addShot("复制", cam, markerID(1))
	copyOp["frame"] = copyFrame
	a.mustEdit("", copyOp)
	copied := readScene(t, f.a, doc).Scene
	requireExposure(copied, source, 1.5)
	requireExposure(copied, copyFrame, 1.5)
	assertShotUnchanged(t, before, copied, source, cam)

	freshOp := addShot("默认", cam)
	freshOp["frame"] = freshFrame
	a.mustEdit("", freshOp)
	after := readScene(t, f.a, doc).Scene
	requireExposure(after, freshFrame, before.Render.ExposureEV)
	for _, frame := range []int{source, copyFrame} {
		requireExposure(after, frame, 1.5)
		assertShotUnchanged(t, copied, after, frame, cam)
	}
}

func TestAssistantOnlyInShotVisibilityFollowsMoveAndCopy(t *testing.T) {
	f := setup(t)
	doc, cam, _ := shotScene(t, f.a)
	a := shotAgent{t: t, scope: f.a, doc: doc}
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline"), Operations: []any{
		setMarkers(shotMarker(1, 0, cam), shotMarker(2, 10, cam), shotMarker(3, 20, cam)),
	}})
	id := objectID(3)
	o := box(id, nil, 3)
	o["only_in_shot"] = true
	a.mustEdit(markerID(3), op{"op": "add_objects", "objects": []any{o}})
	stored := readScene(t, f.a, doc).object(t, id)
	keys := stored.Animation["visible"].Keys
	if stored.Visible || len(keys) != 3 {
		t.Errorf("want hidden default and three direct keys, got visible=%v and %+v", stored.Visible, keys)
	} else {
		for i, want := range []string{"false", "false", "true"} {
			if k := keys[i]; k.Frame != i*10 || k.Interp != "constant" || string(k.Value) != want {
				t.Errorf("key %d = %+v, want %s at frame %d with constant interpolation", i, k, want, i*10)
			}
		}
	}

	a.mustEdit("", op{"op": "update_shot", "id": markerID(2), "frame": 30})
	if *a.object(markerID(2), id).Visible {
		t.Error("moving the hidden shot made the object visible")
	}
	a.mustEdit("", op{"op": "remove_shot", "id": markerID(1)})
	fresh, copyOp := addShot("默认", cam), addShot("复制", cam, markerID(3))
	fresh["frame"], copyOp["frame"] = 40, 50
	a.mustEdit("", fresh)
	a.mustEdit("", copyOp)

	after := readScene(t, f.a, doc)
	want := map[int]bool{20: true, 30: false, 40: false, 50: true}
	if got := len(after.Scene.Timeline.Markers); got != len(want) {
		t.Fatalf("stored timeline has %d shots, want %d", got, len(want))
	}
	for _, m := range after.Scene.Timeline.Markers {
		visible, ok := want[m.Frame]
		shown := sceneView{Scene: creativescene.EvaluateAt(after.Scene, m.Frame)}
		if got := shown.object(t, id).Visible; !ok || got != visible {
			t.Errorf("frame %d visible = %v, want %v; expected frame present: %v", m.Frame, got, visible, ok)
		}
	}
}

func TestAssistantRejectsFogFieldsAtShotWhenFogIsDisabled(t *testing.T) {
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
			_, err := a.edit(markerID(2), setShotSettings("environment", tc.fields))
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

func TestAssistantRotationEditKeepsReloadedShotFingerprint(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	a := shotAgent{t: t, scope: f.a, doc: doc}
	const protected, target = 19, 55
	const path = "transform.rotation"
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline", placement(subject)), Operations: []any{
		setMarkers(shotMarker(1, protected, cam), shotMarker(2, target, cam)),
		animate(subject, sets(keyAt(path, 0, []float64{0, 0, 0, 1}),
			keyAt(path, 60, []float64{0, 0, 0.04198765308904786, 0.9991181296463766}))),
	}})
	before := readScene(t, f.a, doc).Scene
	edit := []float64{0, 1, 0, 0}
	a.mustEdit(markerID(2), op{"op": "update_objects", "updates": []op{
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
	a.mustEdit(markerID(2),
		updateShotLight(light, op{"intensity": 860, "color": "#ffd29b", "angle": angle, "cast_shadow": true}),
		setShotSettings("environment", env), setShotSettings("render", render),
	)

	after := readScene(t, f.a, a.doc)
	for _, frame := range []int{0, 60} {
		assertShotUnchanged(t, before.Scene, after.Scene, frame, cam)
	}
	for _, shot := range []string{markerID(1), markerID(3)} {
		got := a.object(shot, light).Light
		if *got.Angle != spotAngle || *got.Color != spotColor || *got.Intensity != 520 {
			t.Errorf("shot %s changed: %+v", shot, got)
		}
	}
	if got := a.object(markerID(2), light).Light; *got.Angle != angle || *got.Color != "#ffd29b" || *got.Intensity != 860 || !*got.CastShadow {
		t.Errorf("spotlight did not get isolated edits: %+v", got)
	}
	r := a.read(markerID(2))
	if *r.Environment.Sky.SunElevationDeg != elevation || r.Render.ExposureEV != 2 ||
		!slices.Equal(r.Animated, []string{sunPath, evPath}) {
		t.Fatalf("shot settings/animated %+v", r)
	}
	if after.UnitRevs["timeline"] != before.UnitRevs["timeline"] {
		t.Fatalf("timeline advanced: %s → %s", before.UnitRevs["timeline"], after.UnitRevs["timeline"])
	}
	if _, err := a.edit(markerID(2), setShotSettings("environment", r.Environment)); !errors.Is(err, creativeops.ErrValidation) ||
		!strings.Contains(publicMessage(err), "没有实际改动") {
		t.Fatalf("unchanged shot environment: %v", err)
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
	a.mustEdit("", animate(light, sets(keyAt("light.angle", 10, spotAngle), keyAt("light.color", 10, spotColor))))
	before := readScene(t, f.a, a.doc).Scene
	// The color only changes case. Preserve the older spelling at other shots.
	a.mustEdit(markerID(2), updateShotLight(light, op{"angle": math.Pi / 3, "color": "#aabbcc"}))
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
	if got := a.object(markerID(2), light).Light; *got.Angle != math.Pi/3 || *got.Color != "#aabbcc" {
		t.Errorf("target light %+v", got)
	}
}

func TestAssistantRefusesGlobalWritesAtShot(t *testing.T) {
	f := setup(t)
	a, _, light := sceneWithSpotShots(t, f.a)
	before := readScene(t, f.a, a.doc)
	two := markerID(2)
	for _, tc := range []struct {
		field string
		op    op
	}{
		{"light.cast_shadow", updateShotLight(light, op{"cast_shadow": false, "intensity": 860})},
		{"environment.sky.kind", setShotSettings("environment", op{"sky": op{"kind": "color", "color": "#ffffff"}})},
		{"environment.fog", setShotSettings("environment", op{"fog": op{"color": "#ffffff", "near": 1, "far": 10}})},
		{"render.engine", setShotSettings("render", op{"engine": "realtime_gi", "exposure_ev": 2})},
		{"remove_objects", op{"op": "remove_objects", "object_ids": []string{light}}},
		{"only_in_shot", op{"op": "add_objects", "objects": []any{box(objectID(9), nil, 9)}}},
	} {
		t.Run(tc.field, func(t *testing.T) {
			ops := []any{tc.op}
			if tc.field != "light.cast_shadow" {
				ops = append([]any{updateShotLight(light, op{"intensity": 860})}, ops...)
			}
			_, err := a.edit(two, ops...)
			if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), tc.field) ||
				!strings.Contains(publicMessage(err), "全局") || !strings.Contains(publicMessage(err), "不带 shot 单独提交") {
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
	if _, err := a.edit(two, updateShotLight(point, op{"angle": spotAngle})); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), "light.angle") {
		t.Fatalf("angle on a point light: %v", err)
	}
}

func TestAssistantMovesOnlyDirectShotKeys(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	a := shotAgent{t: t, scope: f.a, doc: doc}
	const position, scale = "transform.position", "transform.scale"
	direct := keyAt(scale, 10, []float64{2, 2, 2})
	direct["interp"] = "ease_out"
	a.mustEdit("", animate(subject, sets(
		keyAt(position, 0, []float64{0, 0, 0}), keyAt(position, 20, []float64{20, 0, 0}),
		direct, keyAt(scale, 15, []float64{3, 3, 3}),
	)), animateScene("render", sets(keyAt(evPath, 10, 2), keyAt(evPath, 15, 3),
		keyAt("render.exposure_compensation", 0, 0), keyAt("render.exposure_compensation", 15, 4))),
		animateScene("environment", sets(keyAt(sunPath, 10, 60), keyAt(sunPath, 15, 70))))
	a.mustEdit("", op{"op": "update_shot", "id": markerID(2), "frame": 15})
	v := readScene(t, f.a, doc)
	track := v.object(t, subject).Animation
	if keys := track[position].Keys; len(keys) != 2 || keys[0].Frame != 0 || keys[1].Frame != 20 {
		t.Fatalf("moving the shot changed pure interpolation keys: %v", keys)
	}
	if keys := track[scale].Keys; len(keys) != 1 || keys[0].Frame != 15 || keys[0].Interp != "ease_out" || string(keys[0].Value) != "[2,2,2]" {
		t.Fatalf("direct key did not replace free key: %+v", keys)
	}
	atMoved := a.read(markerID(2))
	if got := a.object(markerID(2), subject).Transform.Position[0]; got != 15 || atMoved.Render.ExposureEV != 2 ||
		atMoved.Render.ExposureCompensation != 4 || *atMoved.Environment.Sky.SunElevationDeg != 60 {
		t.Fatalf("moved shot: position %v, render %+v, sky %+v", got, atMoved.Render, atMoved.Environment.Sky)
	}
	if keys := v.Scene.Animation[evPath].Keys; len(keys) != 1 || keys[0].Frame != 15 {
		t.Fatalf("exposure direct key did not move: %+v", keys)
	}
	if !slices.ContainsFunc(runChanges(t, f.a, doc, shotRun).Entries, func(c creativescene.RunChange) bool {
		return c.Target.Unit == "timeline" && c.Name == "时间线"
	}) {
		t.Fatal("run changes did not name the time line")
	}

	res := a.mustEdit("", addShot("复制", cam, markerID(2)), addShot("默认", cam))
	copied, fresh := a.read(res.AddedShots[0]), a.read(res.AddedShots[1])
	if copied.Render.ExposureEV != 2 || fresh.Render.ExposureEV != 0 ||
		*copied.Environment.Sky.SunElevationDeg != 60 || *fresh.Environment.Sky.SunElevationDeg != 35 {
		t.Fatal("copied and fresh shots did not use sampled and base scene values")
	}
	a.mustEdit("", op{"op": "remove_shot", "id": markerID(2)})
	after := readScene(t, f.a, doc)
	for _, path := range []string{evPath, "render.exposure_compensation", sunPath} {
		if slices.ContainsFunc(after.Scene.Animation[path].Keys, func(k creativescene.Key) bool { return k.Frame == 15 }) {
			t.Errorf("removing shot kept scene key at 15 on %s", path)
		}
	}
}

func TestAssistantShotEditConflictsWithMovedTimeline(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	before := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: before.expect("timeline"), Operations: []any{
		setMarkers(shotMarker(1, 0, cam), shotMarker(2, 15, cam)),
	}})
	card := box(objectID(3), nil, 3)
	card["only_in_shot"] = true
	for _, edit := range []op{
		moveOp(subject, 5),
		{"op": "add_objects", "objects": []any{card}},
	} {
		got, err := agentEdit(t, f.a, creativescene.EditInput{DocumentID: doc, RunID: shotRun, Shot: markerID(2),
			BasedOn: int64(before.Revision), Operations: raws(t, edit)})
		if err != nil {
			t.Fatal(err)
		}
		conflict, ok := got.(*creativescene.WriteConflict)
		if !ok || len(conflict.Conflicts) != 1 || conflict.Conflicts[0].Unit != "timeline" {
			t.Fatalf("want timeline conflict, got %#v", got)
		}
		current, ok := conflict.Conflicts[0].Current.(*creativescene.TimelineView)
		if !ok || current == nil || len(current.Shots) != 2 || current.Shots[1].Frame != 15 {
			t.Fatalf("conflict did not include moved shot: %#v", conflict.Conflicts[0])
		}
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
	a.mustEdit("", animate(light, ease("light.intensity", 520, 860)),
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
		if _, err := a.edit("", tc.op); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), tc.path) ||
			!strings.Contains(publicMessage(err), "指定 shot") || !strings.Contains(publicMessage(err), "clear") {
			t.Errorf("write to keyed base %s: %v", tc.path, err)
		}
	}
	if after := readScene(t, f.a, a.doc); after.Revision != v.Revision {
		t.Fatal("a refused base edit made a revision")
	}
	env = v.Scene.Environment
	env.Ambient.Intensity = 0.4
	a.mustEdit("", setShotSettings("environment", env)) // Echoes the unchanged keyed sun elevation.
	a.mustEdit("", animateScene("environment", op{"delete": []any{op{"path": sunPath, "frame": 0}}}))
	if got := *a.read(markerID(1)).Environment.Sky.SunElevationDeg; got != 75 {
		t.Errorf("after free deletion, first shot sun elevation %v, want 75", got)
	}
	a.mustEdit("", op{"op": "set_render", "render": op{"exposure_ev": 1}, "animation": op{"clear": []string{evPath}}})
	if e := a.read(markerID(2)).Render.ExposureEV; e != 1 {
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
	tl := a.read("").Timeline
	if tl == nil || len(tl.Shots) != 0 || tl.Range == nil || *tl.Range != (creativescene.FrameRange{Start: 8, End: 60}) {
		t.Fatalf("range-only timeline %+v", tl)
	}
}
