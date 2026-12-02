package creativescene_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// data: 场景时间线 and api: 场景时间线命令 through the command path: markers,
// channels in their respective units, concurrency and restore.

func markerID(n int) string { return fmt.Sprintf("smk_%021d", n) }

func shotMarker(n, frame int, camera string) map[string]any {
	return map[string]any{"id": markerID(n), "name": fmt.Sprintf("镜 %d", n), "frame": frame, "camera_object_id": camera}
}

func setMarkers(markers ...map[string]any) op {
	list := make([]any, len(markers))
	for i, m := range markers {
		list[i] = m
	}
	return op{"op": "set_timeline", "timeline": op{"markers": list}}
}

// keyAt is one animation.set item.
func keyAt(path string, frame int, value any) op {
	return op{"path": path, "frame": frame, "value": value}
}

func animate(id string, patch op) op {
	return op{"op": "update_objects", "updates": []any{op{"object_id": id, "animation": patch}}}
}

func sets(keys ...op) op {
	list := make([]any, len(keys))
	for i, k := range keys {
		list[i] = k
	}
	return op{"set": list}
}

func camera(id string, order int) map[string]any {
	return withContent(id, "camera", order, map[string]any{})
}

// shotScene is a scene with camera cam, box subject and shots 1 and 2 at
// frames 0 and 10 through cam.
func shotScene(t *testing.T, scope store.AccountScope) (doc, cam, subject string) {
	t.Helper()
	doc, cam, subject = createScene(t, scope), objectID(1), objectID(2)
	addObjects(t, scope, doc, camera(cam, 1), box(subject, nil, 2))
	v := readScene(t, scope, doc)
	mustSend(t, scope, batch{DocumentID: doc, Expected: v.expect("timeline"), Operations: []any{setMarkers(shotMarker(2, 10, cam), shotMarker(1, 0, cam))}})
	return doc, cam, subject
}

func TestTimelineMarkers(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	v := readScene(t, f.a, doc)
	if got := v.Scene.Timeline; got == nil || got.FPS != 24 || len(got.Markers) != 2 || got.Markers[0].ID != markerID(1) || got.Markers[1].Frame != 10 {
		t.Fatalf("timeline = %+v, want shots 1 and 2 by frame", got)
	}

	cases := []struct {
		name string
		ops  []any
		want string
	}{
		{"new marker with empty camera", []any{setMarkers(shotMarker(1, 0, cam), shotMarker(2, 10, cam), shotMarker(3, 20, ""))}, "必须绑定有效的摄像机"},
		{"rebound marker with empty camera", []any{setMarkers(shotMarker(1, 0, ""), shotMarker(2, 10, cam))}, "必须绑定有效的摄像机"},
		{"marker bound to a box", []any{setMarkers(shotMarker(1, 0, subject))}, "不是摄像机"},
		{"marker bound to a missing camera", []any{setMarkers(shotMarker(1, 0, objectID(9)))}, "不存在"},
		{"empty set_timeline", []any{op{"op": "set_timeline", "timeline": op{}}}, "至少写一项"},
		{"path outside the whitelist", []any{animate(subject, sets(keyAt("name", 0, "x")))}, "不能打关键帧"},
		{"camera path on a box", []any{animate(subject, sets(keyAt("camera.focal_mm", 0, 50), keyAt("camera.focal_mm", 10, 50)))}, "只有摄像机"},
		{"empty animation", []any{animate(subject, op{})}, "至少写一项"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			v := readScene(t, f.a, doc)
			_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline", placement(subject), content(subject)), Operations: c.ops})
			wantErr(t, err, creativeops.ErrValidation)
			if msg := publicMessage(err); !strings.Contains(msg, c.want) {
				t.Fatalf("message %q, want it to say %q", msg, c.want)
			}
			if after := readScene(t, f.a, doc); after.Revision != v.Revision {
				t.Fatal("a refused batch made a revision")
			}
		})
	}

	// Same-frame multiple markers persist in stable write order, and a new camera
	// + marker added in the same batch succeeds regardless of op order.
	cam2 := objectID(3)
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline", "objects"), Operations: []any{
		setMarkers(shotMarker(1, 24, cam), shotMarker(2, 24, cam2)),
		op{"op": "add_objects", "objects": []any{camera(cam2, 3)}},
	}})
	v = readScene(t, f.a, doc)
	if ms := v.Scene.Timeline.Markers; len(ms) != 2 || ms[0].ID != markerID(1) || ms[0].Frame != 24 || ms[1].ID != markerID(2) || ms[1].Frame != 24 || ms[1].CameraObjectID != cam2 {
		t.Fatalf("same-frame markers = %+v, want [1@24/cam, 2@24/cam2]", ms)
	}

	// Deleting cam2 leaves marker 2 broken without blocking edits to marker 1.
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects", placement(cam2), content(cam2)), Operations: []any{
		op{"op": "remove_objects", "object_ids": []any{cam2}},
	}})
	v = readScene(t, f.a, doc)
	renamed1 := shotMarker(1, 24, cam)
	renamed1["name"] = "全景"
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline"), Operations: []any{
		setMarkers(renamed1, shotMarker(2, 24, cam2)),
	}})
	// Same-batch deleting a camera while renaming another marker also succeeds.
	v = readScene(t, f.a, doc)
	cam3 := objectID(4)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects", "timeline"), Operations: []any{
		op{"op": "add_objects", "objects": []any{camera(cam3, 4)}},
		setMarkers(renamed1, shotMarker(2, 24, cam3)),
	}})
	v = readScene(t, f.a, doc)
	renamed1["name"] = "全景改"
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects", "timeline", placement(cam3), content(cam3)), Operations: []any{
		op{"op": "remove_objects", "object_ids": []any{cam3}},
		setMarkers(renamed1, shotMarker(2, 24, cam3)),
	}})
}

func publicMessage(err error) string {
	var p creativeops.Public
	if errors.As(err, &p) {
		return p.PublicMessage()
	}
	return err.Error()
}

func TestTimelineFreeKeys(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	v := readScene(t, f.a, doc)
	const path = "transform.position"

	res := mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(placement(subject)), Operations: []any{
		animate(subject, sets(keyAt(path, 5, []float64{2, 0, 0}))),
	}})
	if !slices.Equal(res.ChangedUnits, []string{placement(subject)}) {
		t.Fatalf("changed %v, want only placement", res.ChangedUnits)
	}
	v = readScene(t, f.a, doc)
	keys := v.object(t, subject).Animation[path].Keys
	if len(keys) != 1 || keys[0].Frame != 5 || keys[0].Interp != "linear" {
		t.Fatalf("keys = %+v, want a single linear key at frame 5", keys)
	}
	for _, frame := range []int{0, 10} {
		sampled := creativescene.EvaluateAt(v.Scene, frame)
		if got := byID(sceneView{Scene: sampled})[subject].Transform.Position[0]; got != 2 {
			t.Errorf("frame %d sample = %v, want 2", frame, got)
		}
	}

	// One key at a shot frame is enough. A new shot can be added without keys.
	res = mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(cam)), Operations: []any{
		animate(cam, sets(keyAt("camera.focal_mm", 10, 85))),
	}})
	if !slices.Equal(res.ChangedUnits, []string{content(cam)}) {
		t.Fatalf("changed %v, want only camera content", res.ChangedUnits)
	}
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline", placement(subject)), Operations: []any{
		setMarkers(shotMarker(1, 0, cam), shotMarker(2, 10, cam), shotMarker(3, 20, cam)),
		animate(subject, sets(keyAt(path, 10, []float64{20, 0, 0}), keyAt(path, 20, []float64{8, 0, 0}))),
	}})
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(placement(subject)), Operations: []any{
		animate(subject, op{"delete": []any{op{"path": path, "frame": 10}}}),
	}})
	v = readScene(t, f.a, doc)
	keys = v.object(t, subject).Animation[path].Keys
	sampled := creativescene.EvaluateAt(v.Scene, 10)
	if got := byID(sceneView{Scene: sampled})[subject].Transform.Position[0]; len(keys) != 2 || keys[0].Frame != 5 || keys[1].Frame != 20 || got != 4 {
		t.Fatalf("after deleting the shot key: keys %+v, sampled %v, want frames 5/20 and sample 4", keys, got)
	}

	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(placement(subject)), Operations: []any{
		op{"op": "update_objects", "updates": []any{op{"object_id": subject, "transform": at(4, 0, 0), "animation": op{"clear": []any{path}}}}},
	}})
	if o := readScene(t, f.a, doc).object(t, subject); o.Animation != nil || o.Transform.Position[0] != 4 {
		t.Fatalf("after clear: animation %v, position %v", o.Animation, o.Transform.Position)
	}
}

func TestKeysShareTheirUnitsConcurrency(t *testing.T) {
	f := setup(t)
	doc, _, subject := shotScene(t, f.a)
	stale := readScene(t, f.a, doc).expect(placement(subject))
	mustSend(t, f.a, batch{DocumentID: doc, Expected: stale, Operations: []any{animate(subject, sets(keyAt("visible", 0, true), keyAt("visible", 10, false)))}})
	// Another client moving the base value on the old revision conflicts.
	_, err := send(t, f.a, batch{DocumentID: doc, Expected: stale, Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": subject, "visible": false}}}}})
	var conflict *creativedocument.ConflictError
	if !errors.As(err, &conflict) || len(conflict.Conflicts) != 1 || conflict.Conflicts[0].Unit != placement(subject) {
		t.Fatalf("want a conflict on %s, got %v", placement(subject), err)
	}
}

func TestFirstTimelineWriteOnAnOldScene(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	// A scene made before timelines has no timeline unit.
	if _, err := f.db.Exec(`UPDATE creative_documents SET unit_revs = unit_revs - 'timeline' WHERE id = $1`, doc); err != nil {
		t.Fatal(err)
	}
	v := readScene(t, f.a, doc)
	if _, ok := v.UnitRevs["timeline"]; ok {
		t.Fatal("timeline unit still there")
	}
	if got := v.Scene.Timeline; got == nil || got.FPS != 24 || len(got.Markers) != 0 {
		t.Fatalf("old scene reads timeline %+v, want {24, []}", got)
	}
	res := mustSend(t, f.a, batch{DocumentID: doc, Expected: map[string]any{"timeline": nil}, Operations: []any{op{"op": "set_timeline", "timeline": op{"fps": 30}}}})
	if !slices.Contains(res.ChangedUnits, "timeline") {
		t.Fatalf("changed %v", res.ChangedUnits)
	}
}

func TestRestoreTimelineUnits(t *testing.T) {
	f := setup(t)
	doc, cam, _ := shotScene(t, f.a)
	before := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: before.expect(placement(cam), content(cam)), Operations: []any{
		animate(cam, sets(keyAt("transform.position", 0, []float64{0, 0, 0}), keyAt("transform.position", 10, []float64{0, 0, 3}),
			keyAt("camera.focal_mm", 0, 35), keyAt("camera.focal_mm", 10, 85))),
	}})
	keyed := readScene(t, f.a, doc)

	// A read of some units carries their channels and the timeline.
	raw, err := creativedocument.ReadRevision(t.Context(), f.a, doc, int64(keyed.Revision), []string{placement(cam), "timeline"})
	if err != nil {
		t.Fatal(err)
	}
	var unitRead struct {
		View struct {
			Scene struct {
				Timeline *creativescene.Timeline `json:"timeline"`
				Objects  []struct {
					Animation map[string]creativescene.Channel `json:"animation"`
				} `json:"objects"`
			} `json:"scene"`
		} `json:"view"`
	}
	if err := json.Unmarshal(raw, &unitRead); err != nil {
		t.Fatal(err)
	}
	if got := unitRead.View.Scene; got.Timeline == nil || len(got.Timeline.Markers) != 2 || len(got.Objects) != 1 ||
		len(got.Objects[0].Animation) != 1 || got.Objects[0].Animation["transform.position"].Keys == nil {
		t.Fatalf("unit read = %s, want the timeline and the position channel only", raw)
	}

	// Undoing the placement unit takes back the position channel only.
	mustRestore(t, f.a, doc, before.Revision, []string{placement(cam)})
	o := readScene(t, f.a, doc).object(t, cam)
	if _, ok := o.Animation["transform.position"]; ok {
		t.Fatal("position channel survived its unit's restore")
	}
	if len(o.Animation["camera.focal_mm"].Keys) != 2 {
		t.Fatalf("content channel touched: %+v", o.Animation)
	}
	mustRestore(t, f.a, doc, keyed.Revision, []string{placement(cam)})
	if len(readScene(t, f.a, doc).object(t, cam).Animation) != 2 {
		t.Fatal("redo did not bring the position channel back")
	}

	// Adding shot 3 with its keys, then undoing only the camera's placement,
	// leaves frame 20 to endpoint sampling for the restored position.
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline", placement(cam), content(cam)), Operations: []any{
		setMarkers(shotMarker(1, 0, cam), shotMarker(2, 10, cam), shotMarker(3, 20, cam)),
		animate(cam, sets(keyAt("transform.position", 20, []float64{0, 0, 6}), keyAt("camera.focal_mm", 20, 50))),
	}})
	mustRestore(t, f.a, doc, v.Revision, []string{placement(cam)})
	if keys := readScene(t, f.a, doc).object(t, cam).Animation["transform.position"].Keys; len(keys) != 2 {
		t.Fatalf("keys %+v, want the two from before shot 3", keys)
	}
	// Undoing the timeline unit takes shot 3 away again.
	mustRestore(t, f.a, doc, v.Revision, []string{"timeline"})
	if got := readScene(t, f.a, doc).Scene.Timeline.Markers; len(got) != 2 {
		t.Fatalf("markers %+v, want shots 1 and 2", got)
	}
}

func TestTimelinePlaybackRange(t *testing.T) {
	f := setup(t)
	doc, _, _ := shotScene(t, f.a)
	write := func(rangeValue any) op {
		return op{"op": "set_timeline", "timeline": op{"range": rangeValue}}
	}
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline"), Operations: []any{write(op{"start": 0, "end": 100000})}})
	v = readScene(t, f.a, doc)
	if got := v.Scene.Timeline.Range; got == nil || got.Start != 0 || got.End != 100000 || len(v.Scene.Timeline.Markers) != 2 {
		t.Fatalf("timeline after range write: %+v, range %+v", v.Scene.Timeline, got)
	}
	for _, tc := range []struct {
		name  string
		value any
	}{
		{name: "missing start", value: op{"end": 10}},
		{name: "unknown field", value: op{"start": 0, "end": 10, "step": 2}},
		{name: "equal endpoints", value: op{"start": 10, "end": 10}},
		{name: "negative start", value: op{"start": -1, "end": 10}},
		{name: "end above limit", value: op{"start": 0, "end": 100001}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline"), Operations: []any{write(tc.value)}})
			wantErr(t, err, creativeops.ErrValidation)
			if after := readScene(t, f.a, doc); after.Revision != v.Revision {
				t.Fatal("invalid range made a revision")
			}
		})
	}
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("timeline"), Operations: []any{write(nil)}})
	if after := readScene(t, f.a, doc).Scene.Timeline; after.Range != nil || after.FPS != 24 || len(after.Markers) != 2 {
		t.Fatalf("timeline after null range: %+v", after)
	}
}

func animateScene(unit string, patch op) op {
	return op{"op": "set_" + unit, "animation": patch}
}

func TestTimelineSceneAnimationCommands(t *testing.T) {
	f := setup(t)
	doc, _, _ := shotScene(t, f.a)
	const sun, fog, exposure = "environment.sky.sun_elevation_deg", "environment.fog.color", "render.exposure_ev"
	v := readScene(t, f.a, doc)
	withFog := v.Scene.Environment
	withFog.Fog = &creativescene.Fog{Color: "#AABBCC", Near: 1, Far: 10}
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("environment"), Operations: []any{
		op{"op": "set_environment", "environment": withFog},
	}})
	v = readScene(t, f.a, doc)
	for _, tc := range []struct {
		name string
		op   op
	}{
		{name: "environment needs content or animation", op: op{"op": "set_environment"}},
		{name: "render needs content or animation", op: op{"op": "set_render"}},
		{name: "present render must contain a field", op: op{"op": "set_render", "render": op{}, "animation": sets(keyAt(exposure, 0, 2))}},
		{name: "wrong set unit", op: animateScene("environment", sets(keyAt(exposure, 0, 2)))},
		{name: "wrong clear unit", op: animateScene("render", op{"clear": []string{sun}})},
		{name: "wrong delete unit", op: animateScene("environment", op{"delete": []op{{"path": exposure, "frame": 0}}})},
		{name: "duplicate set key", op: animateScene("render", sets(keyAt(exposure, 0, 2), keyAt(exposure, 0, 3)))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect("environment", "render"), Operations: []any{tc.op}})
			wantErr(t, err, creativeops.ErrValidation)
		})
	}
	res := mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect("environment", "render"), Operations: []any{
		animateScene("environment", sets(keyAt(sun, 0, 20), keyAt(fog, 0, "#112233"))),
		animateScene("render", sets(keyAt(exposure, 0, 2))),
	}})
	if !slices.Equal(res.ChangedUnits, []string{"environment", "render"}) {
		t.Fatalf("changed %v", res.ChangedUnits)
	}
	keyed := readScene(t, f.a, doc)
	for _, tc := range []struct {
		unit string
		want []string
	}{
		{unit: "environment", want: []string{sun, fog}},
		{unit: "render", want: []string{exposure}},
	} {
		raw, err := creativedocument.ReadRevision(t.Context(), f.a, doc, int64(keyed.Revision), []string{tc.unit})
		if err != nil {
			t.Fatal(err)
		}
		var view struct {
			View struct {
				Scene struct {
					Animation map[string]creativescene.Channel `json:"animation"`
				} `json:"scene"`
			} `json:"view"`
		}
		if err := json.Unmarshal(raw, &view); err != nil {
			t.Fatal(err)
		}
		channels := view.View.Scene.Animation
		if len(channels) != len(tc.want) {
			t.Fatalf("%s unit view with wrong channels: %s", tc.unit, raw)
		}
		for _, path := range tc.want {
			if len(channels[path].Keys) != 1 || channels[path].Keys[0].Interp != "linear" {
				t.Fatalf("%s unit view missing completed channel %s: %s", tc.unit, path, raw)
			}
		}
	}

	newEnvironment := withFog
	color := "#112233"
	newEnvironment.Sky, newEnvironment.Fog = creativescene.Sky{Kind: "color", Color: &color}, nil
	_, err := send(t, f.a, batch{DocumentID: doc, Expected: keyed.expect("environment"), Operations: []any{
		op{"op": "set_environment", "environment": newEnvironment},
	}})
	wantErr(t, err, creativeops.ErrValidation)
	if msg := publicMessage(err); !strings.Contains(msg, "animation.clear") {
		t.Fatalf("missing cleanup hint: %s", msg)
	}
	if got := readScene(t, f.a, doc); got.Revision != keyed.Revision || len(got.Scene.Animation) != 3 {
		t.Fatalf("refused operation changed the scene: %+v", got)
	}
	mustSend(t, f.a, batch{DocumentID: doc, Expected: keyed.expect("environment", "render"), Operations: []any{
		op{"op": "set_environment", "environment": newEnvironment, "animation": op{"clear": []string{sun, fog}}},
		op{"op": "set_render", "render": op{"exposure_ev": -1}, "animation": sets(keyAt(exposure, 0, 3))},
	}})
	cleared := readScene(t, f.a, doc)
	if cleared.Scene.Environment.Sky.Kind != "color" || cleared.Scene.Environment.Fog != nil || len(cleared.Scene.Animation) != 1 ||
		cleared.Scene.Render.ExposureEV != -1 || string(cleared.Scene.Animation[exposure].Keys[0].Value) != "3" {
		t.Fatalf("base and animation did not apply together: %+v", cleared.Scene)
	}

	mustRestore(t, f.a, doc, keyed.Revision, []string{"environment"})
	restored := readScene(t, f.a, doc)
	if restored.Scene.Environment.Sky.Kind != withFog.Sky.Kind || restored.Scene.Environment.Fog == nil ||
		len(restored.Scene.Animation[sun].Keys) != 1 || len(restored.Scene.Animation[fog].Keys) != 1 ||
		restored.Scene.Render.ExposureEV != -1 || string(restored.Scene.Animation[exposure].Keys[0].Value) != "3" ||
		restored.UnitRevs["render"] != cleared.UnitRevs["render"] {
		t.Fatalf("environment restore changed the wrong units: %+v", restored)
	}
}

func TestTimelineLightAnimationTypeSwitch(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	id := objectID(1)
	addObjects(t, f.a, doc, withContent(id, "light", 1, op{"type": "point"}))
	v := readScene(t, f.a, doc)
	write := func(kind string, patch op) op {
		u := op{"object_id": id, "light": op{"type": kind}}
		if patch != nil {
			u["animation"] = patch
		}
		return op{"op": "update_objects", "updates": []op{u}}
	}
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(id)), Operations: []any{
		write("spot", sets(keyAt("light.angle", 10, 1))),
	}})
	v = readScene(t, f.a, doc)
	if light := v.object(t, id); light.Light.Type != "spot" || light.Animation["light.angle"].Keys[0].Interp != "linear" {
		t.Fatalf("type and key did not merge: %+v", light)
	}
	_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(id)), Operations: []any{write("point", nil)}})
	wantErr(t, err, creativeops.ErrValidation)
	if msg := publicMessage(err); !strings.Contains(msg, "light.angle") || !strings.Contains(msg, "animation.clear") || !strings.Contains(msg, id) {
		t.Fatalf("wrong incompatibility message: %s", msg)
	}
	if got := readScene(t, f.a, doc).Revision; got != v.Revision {
		t.Fatal("refused light switch made a revision")
	}
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(id)), Operations: []any{
		write("point", op{"clear": []string{"light.angle"}}),
	}})
	if light := readScene(t, f.a, doc).object(t, id); light.Light.Type != "point" || light.Animation != nil {
		t.Fatalf("type switch did not clear the channel: %+v", light)
	}
}

func TestTimelineLightIntensityKeysConvertOnTypeSwitch(t *testing.T) {
	f := setup(t)
	doc := createScene(t, f.a)
	const path = "light.intensity"
	track := func(values [2]float64) op {
		start, end := keyAt(path, 0, values[0]), keyAt(path, 30, values[1])
		start["interp"], end["interp"] = "ease_in_out", "constant"
		return sets(start, end)
	}
	for i, tc := range []struct {
		name        string
		startType   string
		base        float64
		keys        [2]float64
		beforeXY    float64
		change      op
		afterXY     float64
		rewriteKeys *[2]float64
		wantBase    float64
		wantKeys    [2]float64
	}{
		{
			name: "area to point", startType: "area", base: 10000, keys: [2]float64{10000, 8000},
			change: op{"type": "point"}, wantBase: 625, wantKeys: [2]float64{625, 500},
		},
		{
			name: "caps point intensity", startType: "area", base: 20000, keys: [2]float64{20000, 8000},
			change: op{"type": "point"}, wantBase: 1000, wantKeys: [2]float64{1000, 500},
		},
		{
			name: "point to area uses new world scale", startType: "point", base: 500, keys: [2]float64{500, 800},
			change: op{"type": "area"}, afterXY: 2, wantBase: 2000, wantKeys: [2]float64{2000, 3200},
		},
		{
			name: "caps area luminance", startType: "point", base: 800, keys: [2]float64{800, 250},
			change: op{"type": "area", "width": 0.0625, "height": 0.0625}, wantBase: 100000, wantKeys: [2]float64{100000, 64000},
		},
		{
			name:      "explicit base intensity still converts keys with old world scale",
			startType: "area", base: 1000, keys: [2]float64{1000, 800}, beforeXY: 2,
			change: op{"type": "point", "intensity": 300}, afterXY: 1, wantBase: 300, wantKeys: [2]float64{250, 200},
		},
		{
			name: "supplied keys already use new units", startType: "area", base: 10000, keys: [2]float64{10000, 8000},
			change: op{"type": "point"}, rewriteKeys: &[2]float64{320, 240}, wantBase: 625, wantKeys: [2]float64{320, 240},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			id := objectID(i + 1)
			lamp := withContent(id, "light", i+1, op{"type": tc.startType, "intensity": tc.base})
			scaled := func(xy float64) op {
				tr := identity()
				tr["scale"] = []float64{xy, xy, 1}
				return tr
			}
			if tc.beforeXY != 0 {
				lamp["transform"] = scaled(tc.beforeXY)
			}
			addObjects(t, f.a, doc, lamp)
			v := readScene(t, f.a, doc)
			mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(id)), Operations: []any{
				animate(id, track(tc.keys)),
			}})
			v = readScene(t, f.a, doc)
			update := op{"object_id": id, "light": tc.change}
			if tc.afterXY != 0 {
				update["transform"] = scaled(tc.afterXY)
			}
			if tc.rewriteKeys != nil {
				update["animation"] = track(*tc.rewriteKeys)
			}
			mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(id), placement(id)), Operations: []any{
				op{"op": "update_objects", "updates": []op{update}},
			}})
			light := readScene(t, f.a, doc).object(t, id)
			if light.Light.Type != tc.change["type"] || *light.Light.Intensity != tc.wantBase {
				t.Errorf("base light = %s at %v, want %s at %v", light.Light.Type, *light.Light.Intensity, tc.change["type"], tc.wantBase)
			}
			keys := light.Animation[path].Keys
			if len(keys) != len(tc.wantKeys) {
				t.Fatalf("intensity keys = %+v, want two keys", keys)
			}
			for j, interp := range []string{"ease_in_out", "constant"} {
				k := keys[j]
				var value float64
				if err := json.Unmarshal(k.Value, &value); err != nil {
					t.Fatal(err)
				}
				if k.Frame != 30*j || k.Interp != interp || value != tc.wantKeys[j] {
					t.Errorf("key %d = %v at frame %d with %s, want %v at frame %d with %s", j, value, k.Frame, k.Interp, tc.wantKeys[j], 30*j, interp)
				}
			}
		})
	}
}

func TestTimelineRejectsRemovedMarkerID(t *testing.T) {
	f := setup(t)
	doc, _, subject := shotScene(t, f.a)
	before := readScene(t, f.a, doc)
	for _, command := range []struct {
		name, unit string
		key        op
		build      func(op) op
	}{
		{
			name: "update_objects", unit: placement(subject),
			key: keyAt("transform.position", 10, []float64{2, 0, 0}), build: func(p op) op { return animate(subject, p) },
		},
		{
			name: "set_environment", unit: "environment",
			key: keyAt(sunPath, 10, 45), build: func(p op) op { return animateScene("environment", p) },
		},
		{
			name: "set_render", unit: "render",
			key: keyAt(evPath, 10, 2), build: func(p op) op { return animateScene("render", p) },
		},
	} {
		for _, id := range []struct {
			name  string
			value any
		}{
			{name: "valid marker id", value: markerID(2)},
			{name: "empty string", value: ""},
			{name: "null", value: nil},
		} {
			t.Run(command.name+"/"+id.name, func(t *testing.T) {
				patch := sets(command.key)
				patch["marker_id"] = id.value
				_, err := send(t, f.a, batch{DocumentID: doc, Expected: before.expect(command.unit), Operations: []any{command.build(patch)}})
				wantErr(t, err, creativeops.ErrValidation)
				if got := readScene(t, f.a, doc).Revision; got != before.Revision {
					t.Fatalf("removed marker_id advanced revision from %v to %v", before.Revision, got)
				}
			})
		}
	}
}

func TestTimelineConcurrentMarkersAndKeys(t *testing.T) {
	f := setup(t)
	doc, cam, subject := shotScene(t, f.a)
	const placementPath = "transform.position"
	tabA := readScene(t, f.a, doc)
	// Tab B moves markers (changes timeline unit only).
	moved := setMarkers(shotMarker(1, 0, cam), shotMarker(2, 40, cam))
	mustSend(t, f.a, batch{DocumentID: doc, Expected: tabA.expect("timeline"), Operations: []any{moved}})
	// Tab A writes keyframes using its stale timeline revision without conflict.
	res := mustSend(t, f.a, batch{DocumentID: doc, Expected: tabA.expect(placement(subject), "render"), Operations: []any{
		animate(subject, sets(keyAt(placementPath, 10, []float64{2, 0, 0}))),
		animateScene("render", sets(keyAt("render.exposure_ev", 40, 1))),
	}})
	if !slices.Equal(res.ChangedUnits, []string{placement(subject), "render"}) || slices.Contains(res.ChangedUnits, "timeline") {
		t.Fatalf("unexpected keyframe write receipt: %+v", res)
	}
	// Same batch can also update timeline and keyframes together.
	latest := readScene(t, f.a, doc)
	res = mustSend(t, f.a, batch{DocumentID: doc, Expected: latest.expect("timeline", placement(subject)), Operations: []any{
		setMarkers(shotMarker(1, 24, cam), shotMarker(2, 24, cam)),
		animate(subject, sets(keyAt(placementPath, 24, []float64{5, 0, 0}))),
	}})
	if !slices.Equal(res.ChangedUnits, []string{placement(subject), "timeline"}) {
		t.Fatalf("combined timeline + keyframe receipt: %+v", res)
	}
}

func TestTimelineInvalidCameraReportsRequestIndex(t *testing.T) {
	f := setup(t)
	doc, cam, _ := shotScene(t, f.a)
	before := readScene(t, f.a, doc)
	missingCam := objectID(99)
	// Submit unsorted markers: index 0 (frame 30) is valid, index 1 (frame 10) has missing camera.
	_, err := send(t, f.a, batch{DocumentID: doc, Expected: before.expect("timeline"), Operations: []any{
		setMarkers(shotMarker(1, 30, cam), shotMarker(2, 10, missingCam)),
	}})
	wantErr(t, err, creativeops.ErrValidation)
	var field *creativeops.FieldError
	if !errors.As(err, &field) || field.Op != 0 || field.Path != "timeline.markers[1].camera_object_id" {
		t.Fatalf("field error = %+v (err=%v), want Op=0 Path=timeline.markers[1].camera_object_id", field, err)
	}
}
