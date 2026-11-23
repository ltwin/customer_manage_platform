package creativescene_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// data: 场景文档「姿态」through the command path: the stored form, the merge
// by bone and the shape checks. Compatibility with the model is
// TestPoseCompatibility's.

func posedBody(id string, order int, pose map[string]any) map[string]any {
	o := body(id, order, testFemale)
	o["pose"] = pose
	return o
}

func TestPoseStoredForm(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	her := objectID(1)
	addObjects(t, f.a, doc, posedBody(her, 1, map[string]any{
		// Not quite unit length, and on the w < 0 half.
		"leftUpperArm": map[string]any{"rotation": []float64{0, 0, -0.5, -0.866}},
		"hips":         map[string]any{"position": []float64{0.1234567, -0.0000001, 0}, "rotation": []float64{0, 0, 0, -1}},
		"leftHand":     map[string]any{"rotation": []float64{0, 0, 0, 1}},
		"node:3":       map[string]any{"rotation": []float64{0, 0, 0, 1.0002}},
	}))
	v := readScene(t, f.a, doc)
	want := creativescene.Pose{
		"leftUpperArm": {Rotation: []float64{0, 0, 0.500011, 0.866019}},
		"hips":         {Position: []float64{0.12346, 0, 0}},
	}
	if got := v.object(t, her).Pose; !reflect.DeepEqual(got, want) {
		t.Fatalf("stored %+v, want %+v", got, want)
	}

	// Written bones merge by field, null goes back to rest, the rest stay.
	before := v.UnitRevs
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": her, "pose": map[string]any{
		"leftUpperArm": nil,
		"hips":         map[string]any{"rotation": []float64{0, 1, 0, 0}},
		"node:12":      map[string]any{"rotation": []float64{0, -1, 0, 0}},
	}}}}}})
	v = readScene(t, f.a, doc)
	want = creativescene.Pose{
		"hips":    {Rotation: []float64{0, 1, 0, 0}, Position: []float64{0.12346, 0, 0}},
		"node:12": {Rotation: []float64{0, 1, 0, 0}},
	}
	if got := v.object(t, her).Pose; !reflect.DeepEqual(got, want) {
		t.Fatalf("merged %+v, want %+v", got, want)
	}
	if v.UnitRevs[placement(her)] != before[placement(her)] || v.UnitRevs[content(her)] == before[content(her)] {
		t.Fatalf("units %v → %v: pose is the content unit's", before, v.UnitRevs)
	}

	// Boundary quaternion whose second normalize+round would drift w from 0.999549 to 0.999548:
	// backend must normalize only once, matching frontend's projection across updates and reloads.
	boundary := []float64{0.00902564849544323, -0.025572670737089156, 0.012936762843468633, 0.9995485062505675}
	wantBoundary := []float64{0.009026, -0.025573, 0.012937, 0.999549}
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": her, "pose": map[string]any{
		"leftUpperArm": map[string]any{"rotation": boundary},
	}}}}}})
	v = readScene(t, f.a, doc)
	if got := v.object(t, her).Pose["leftUpperArm"].Rotation; !reflect.DeepEqual(got, wantBoundary) {
		t.Fatalf("single-pass quaternion stored %v, want %v", got, wantBoundary)
	}
	// Editing another bone (re-decoding + merging) must not drift the untouched bone.
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": her, "pose": map[string]any{
		"head": map[string]any{"rotation": []float64{0, 1, 0, 0}},
	}}}}}})
	v = readScene(t, f.a, doc)
	if got := v.object(t, her).Pose["leftUpperArm"].Rotation; !reflect.DeepEqual(got, wantBoundary) {
		t.Fatalf("after second update untouched quaternion drifted to %v, want %v", got, wantBoundary)
	}
	// Bone keyframe stored once and untouched by subsequent channel updates.
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": her, "animation": op{
		"set": []any{op{"path": "pose.rightUpperArm.rotation", "frame": 0, "value": boundary}},
	}}}}}})
	v = readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": her, "animation": op{
		"set": []any{op{"path": "pose.head.rotation", "frame": 0, "value": []float64{0, 1, 0, 0}}},
	}}}}}})
	v = readScene(t, f.a, doc)
	var gotKey []float64
	if err := json.Unmarshal(v.object(t, her).Animation["pose.rightUpperArm.rotation"].Keys[0].Value, &gotKey); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(gotKey, wantBoundary) {
		t.Fatalf("stored bone key drifted to %v, want %v", gotKey, wantBoundary)
	}
	// EvaluateAt must not drift untouched base pose bones.
	evalScene := creativescene.EvaluateAt(v.Scene, 0)
	var evalHer creativescene.Object
	for _, o := range evalScene.Objects {
		if o.ID == her {
			evalHer = o
		}
	}
	if got := evalHer.Pose["leftUpperArm"].Rotation; !reflect.DeepEqual(got, wantBoundary) {
		t.Fatalf("EvaluateAt drifted untouched base pose to %v, want %v", got, wantBoundary)
	}

	// Back to rest everywhere leaves no pose at all.
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": her, "pose": map[string]any{
		"hips": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}}, "node:12": nil, "leftUpperArm": nil, "head": nil,
	}}}}}})
	if got := readScene(t, f.a, doc).object(t, her).Pose; got != nil {
		t.Fatalf("pose at rest stored as %+v", got)
	}
}

func TestPoseRefused(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	her, cube := objectID(1), objectID(2)
	addObjects(t, f.a, doc, body(her, 1, testFemale), box(cube, nil, 2))
	rot := func(q ...float64) map[string]any { return map[string]any{"rotation": q} }
	update := func(id string, pose any) []any {
		return []any{op{"op": "update_objects", "updates": []any{op{"object_id": id, "pose": pose}}}}
	}
	add := func(o map[string]any) []any { return []any{op{"op": "add_objects", "objects": []any{o}}} }
	posedBox := box(objectID(3), nil, 3)
	posedBox["pose"] = map[string]any{"head": rot(0, 0, 0, 1)}
	for name, tc := range map[string]struct {
		ops   []any
		field string
	}{
		"not a bone":             {update(her, map[string]any{"leftArm": rot(0, 0, 0, 1)}), "operations[0].updates[0].pose.leftArm"},
		"node with leading zero": {update(her, map[string]any{"node:03": rot(0, 0, 0, 1)}), "operations[0].updates[0].pose.node:03"},
		"node with plus sign":    {update(her, map[string]any{"node:+3": rot(0, 0, 0, 1)}), "operations[0].updates[0].pose.node:+3"},
		"node with minus zero":   {update(her, map[string]any{"node:-0": rot(0, 0, 0, 1)}), "operations[0].updates[0].pose.node:-0"},
		"null on a bad key":      {update(her, map[string]any{"node:x": nil}), "operations[0].updates[0].pose.node:x"},
		"no field":               {update(her, map[string]any{"head": map[string]any{}}), "operations[0].updates[0].pose.head"},
		"three numbers":          {update(her, map[string]any{"head": rot(0, 0, 1)}), "operations[0].updates[0].pose.head"},
		"not unit":               {update(her, map[string]any{"head": rot(0, 0, 0, 1.01)}), "operations[0].updates[0].pose.head"},
		"position off the hips":  {update(her, map[string]any{"spine": map[string]any{"position": []float64{0, 1, 0}}}), "operations[0].updates[0].pose.spine"},
		"position too far":       {update(her, map[string]any{"hips": map[string]any{"position": []float64{0, 101, 0}}}), "operations[0].updates[0].pose.hips"},
		"empty patch":            {update(her, map[string]any{}), "operations[0].updates[0].pose"},
		"null pose":              {update(her, nil), "operations[0].updates[0].pose"},
		"unknown field":          {update(her, map[string]any{"head": map[string]any{"scale": []float64{1, 1, 1}}}), "operations[0].updates[0].pose.head.scale"},
		"added with a bad bone":  {add(posedBody(objectID(4), 4, map[string]any{"tail": rot(0, 0, 0, 1)})), "operations[0].objects[0].pose.tail"},
		"update on a primitive":  {update(cube, map[string]any{"head": rot(0, 0, 0, 1)}), ""},
		"added on a primitive":   {add(posedBox), "operations[0].objects[0].pose"},
	} {
		t.Run(name, func(t *testing.T) {
			v := readScene(t, f.a, doc)
			_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect("objects", content(her), content(cube)), Operations: tc.ops})
			if !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("err %v, want a validation error", err)
			}
			if tc.field == "" {
				return
			}
			var fe *creativeops.FieldError
			if !errors.As(err, &fe) || fe.Field() != tc.field {
				t.Fatalf("err %v names %+v, want %s", err, fe, tc.field)
			}
		})
	}
}

// Bone channels are content-unit channels of model instances only.
func TestBoneChannels(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	her, cube := objectID(1), objectID(2)
	addObjects(t, f.a, doc, body(her, 1, testFemale), box(cube, nil, 2))
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{
		animate(her, sets(keyAt("pose.leftUpperArm.rotation", 0, []float64{0, 0, 0.5, 0.8660254}), keyAt("pose.hips.position", 0, []float64{0, 0.1, 0}))),
	}})
	after := readScene(t, f.a, doc)
	if after.UnitRevs[placement(her)] != v.UnitRevs[placement(her)] || after.UnitRevs[content(her)] == v.UnitRevs[content(her)] {
		t.Fatalf("units %v → %v: bone channels are the content unit's", v.UnitRevs, after.UnitRevs)
	}
	if got := string(after.object(t, her).Animation["pose.leftUpperArm.rotation"].Keys[0].Value); got != "[0,0,0.5,0.866025]" {
		t.Fatalf("stored key %s", got)
	}
	for name, tc := range map[string]struct {
		id, path string
		value    any
	}{
		"on a primitive":        {cube, "pose.head.rotation", []float64{0, 0, 0, 1}},
		"not a bone":            {her, "pose.tail.rotation", []float64{0, 0, 0, 1}},
		"position off the hips": {her, "pose.spine.position", []float64{0, 0, 0}},
		"not unit":              {her, "pose.head.rotation", []float64{0, 0, 0, 2}},
	} {
		t.Run(name, func(t *testing.T) {
			v := readScene(t, f.a, doc)
			_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(tc.id)), Operations: []any{animate(tc.id, sets(keyAt(tc.path, 0, tc.value)))}})
			if !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("err %v, want a validation error", err)
			}
		})
	}
}

func poseConflicts(t *testing.T, err error) *creativescene.PoseIncompatibleError {
	t.Helper()
	var e *creativescene.PoseIncompatibleError
	if !errors.As(err, &e) || !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("err %v, want a pose incompatibility", err)
	}
	return e
}

func swapModel(id string, model map[string]any) op {
	return op{"op": "set_instance_model", "object_id": id, "model": model}
}

// api: 场景时间线命令「姿态与模型的兼容」: checked after the batch, never
// cleared by the server.
func TestPoseCompatibility(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	her, pillar := objectID(1), objectID(2)
	o := posedBody(her, 1, map[string]any{
		"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0.5, 0.866025}},
		"node:3":       map[string]any{"rotation": []float64{0.5, 0, 0, 0.866025}},
	})
	o["animation"] = map[string]any{"pose.head.rotation": map[string]any{"keys": []any{map[string]any{"frame": 0, "value": []float64{0, 0.5, 0, 0.866025}}}}}
	addObjects(t, f.a, doc, o)
	placed := newPillar(t, f, doc, pillar, 2)

	// The two bodies are both humanoid on one skeleton: everything stays.
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{swapModel(her, map[string]any{"builtin": testMale})}})
	v = readScene(t, f.a, doc)
	if got := v.object(t, her); len(got.Pose) != 2 || len(got.Animation) != 1 {
		t.Fatalf("after the swap %+v %+v", got.Pose, got.Animation)
	}

	// A model without a skeleton takes none of it, and the server says what.
	toPillar := swapModel(her, map[string]any{"content_revision_id": placed.ContentRevisionID})
	_, err := send(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{toPillar}})
	e := poseConflicts(t, err)
	want := []creativescene.PoseConflict{{ObjectID: her, Key: "leftUpperArm"}, {ObjectID: her, Key: "node:3"}, {ObjectID: her, Key: "pose.head.rotation"}}
	if !reflect.DeepEqual(e.Incompatible, want) || e.Field != "operations[0].model" {
		t.Fatalf("incompatible %+v at %s", e.Incompatible, e.Field)
	}
	if after := readScene(t, f.a, doc); after.Revision != v.Revision {
		t.Fatal("a refused batch changed the scene")
	}

	// Asked to, the swap drops what the model cannot take and says what.
	toPillar["drop_incompatible_pose"] = true
	res := mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{toPillar}})
	var cleared []struct {
		ObjectID string `json:"object_id"`
		Key      string `json:"key"`
	}
	if err := json.Unmarshal(res.Extra["poses_cleared"], &cleared); err != nil || len(cleared) != 3 || cleared[0].Key != "leftUpperArm" || cleared[2].Key != "pose.head.rotation" {
		t.Fatalf("poses_cleared %s: %v", res.Extra["poses_cleared"], err)
	}
	if got := readScene(t, f.a, doc).object(t, her); got.Pose != nil || got.Animation != nil || got.Model.ContentRevisionID != placed.ContentRevisionID {
		t.Fatalf("after the swap that dropped the pose %+v", got)
	}

	// A node the skeleton does not have is refused where it is written.
	other := objectID(3)
	addObjects(t, f.a, doc, body(other, 3, testFemale))
	v = readScene(t, f.a, doc)
	_, err = send(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(other)), Operations: []any{
		op{"op": "update_objects", "updates": []any{op{"object_id": other, "pose": map[string]any{"node:9999": map[string]any{"rotation": []float64{0, 0, 1, 0}}}}}},
	}})
	if e := poseConflicts(t, err); e.Field != "operations[0].updates[0].pose.node:9999" {
		t.Fatalf("field %s", e.Field)
	}
}

// A swap between skeletons of different fingerprints ends node keys, while
// standard bones carry over.
func TestPoseNodeKeysEndWithTheSkeleton(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "builtin_models.json"))
	if err != nil {
		t.Fatal(err)
	}
	var catalog map[string]any
	if err := json.Unmarshal(raw, &catalog); err != nil {
		t.Fatal(err)
	}
	for i, m := range catalog["models"].([]any) {
		skeleton := m.(map[string]any)["manifest"].(map[string]any)["skeleton"].(map[string]any)
		skeleton["fingerprint"] = fmt.Sprintf("s1-%016d", i)
	}
	raw, _ = json.Marshal(catalog)
	creativescene.UseBuiltinModelsForTest(t, raw)
	f := setup(t)
	doc := createScene(t, f.a)
	her := objectID(1)
	addObjects(t, f.a, doc, posedBody(her, 1, map[string]any{
		"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0.5, 0.866025}},
		"node:3":       map[string]any{"rotation": []float64{0.5, 0, 0, 0.866025}},
	}))
	v := readScene(t, f.a, doc)
	toMale := swapModel(her, map[string]any{"builtin": testMale})
	_, err = send(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{toMale}})
	if e := poseConflicts(t, err); !reflect.DeepEqual(e.Incompatible, []creativescene.PoseConflict{{ObjectID: her, Key: "node:3"}}) {
		t.Fatalf("incompatible %+v", e.Incompatible)
	}
	toMale["drop_incompatible_pose"] = true
	res := mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{toMale}})
	if string(res.Extra["poses_cleared"]) != `[{"object_id":"`+her+`","key":"node:3"}]` {
		t.Fatalf("poses_cleared %s", res.Extra["poses_cleared"])
	}
	if got := readScene(t, f.a, doc).object(t, her).Pose; len(got) != 1 || got["leftUpperArm"].Rotation == nil {
		t.Fatalf("pose after the swap %+v", got)
	}
}

// AC-14: the assistant writes a pose like any other property, at a shot or
// for every shot; AC-6: the rest keys S1 puts at the other shots leave their
// fingerprints as they were.
func TestAssistantPoses(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	cam, her := objectID(1), objectID(2)
	addObjects(t, f.a, doc, camera(cam, 1), body(her, 2, testFemale))
	a := shotAgent{t: t, scope: f.a, doc: doc}
	res := a.mustEdit("", addShot("回头", cam), addShot("拔剑", cam), addShot("收剑", cam))
	one, two, three := res.AddedShots[0], res.AddedShots[1], res.AddedShots[2]
	frames := map[string]int{}
	for _, m := range readScene(t, f.a, doc).Scene.Timeline.Markers {
		frames[m.ID] = m.Frame
	}
	poseAt := func(shot string) creativescene.Pose {
		t.Helper()
		s := readScene(t, f.a, doc).Scene
		for _, o := range creativescene.EvaluateAt(s, frames[shot]).Objects {
			if o.ID == her {
				return o.Pose
			}
		}
		t.Fatal("no body")
		return nil
	}
	print := func(shot string) string {
		t.Helper()
		fp, ok := creativescene.Fingerprint(creativescene.EvaluateAt(readScene(t, f.a, doc).Scene, frames[shot]), cam, creativescene.PassLit)
		if !ok {
			t.Fatal("no camera")
		}
		return fp
	}
	beforeOne, beforeThree := print(one), print(three)

	raised := []float64{0, 0, 0.5, 0.866025}
	a.mustEdit(two, op{"op": "update_objects", "updates": []any{map[string]any{"object_id": her, "pose": map[string]any{"leftUpperArm": map[string]any{"rotation": raised}}}}})
	if got := poseAt(two)["leftUpperArm"].Rotation; !reflect.DeepEqual(got, raised) {
		t.Fatalf("shot 2 arm %v", got)
	}
	if poseAt(one) != nil || poseAt(three) != nil {
		t.Fatalf("other shots posed: %v %v", poseAt(one), poseAt(three))
	}
	if stored := readScene(t, f.a, doc).object(t, her); stored.Pose != nil || len(stored.Animation["pose.leftUpperArm.rotation"].Keys) != 3 {
		t.Fatalf("stored %+v %+v", stored.Pose, stored.Animation)
	}
	if print(one) != beforeOne || print(three) != beforeThree {
		t.Fatal("the rest keys at shots 1 and 3 changed their fingerprints")
	}

	// Without a shot the pose is every shot's; a keyed bone is refused there.
	tilted := []float64{0.258819, 0, 0, 0.965926}
	a.mustEdit("", op{"op": "update_objects", "updates": []any{map[string]any{"object_id": her, "pose": map[string]any{"head": map[string]any{"rotation": tilted}}}}})
	for _, shot := range []string{one, two, three} {
		if got := poseAt(shot)["head"].Rotation; !reflect.DeepEqual(got, tilted) {
			t.Fatalf("head at %s: %v", shot, got)
		}
	}
	if _, err := a.edit("", op{"op": "update_objects", "updates": []any{map[string]any{"object_id": her, "pose": map[string]any{"leftUpperArm": map[string]any{"rotation": tilted}}}}}); !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(publicMessage(err), "pose.leftUpperArm.rotation") {
		t.Fatalf("base write to a keyed bone: %v", err)
	}

	// Cleared with the pose to stay in (S5), every shot shows shot 2's arm.
	a.mustEdit("", op{"op": "update_objects", "updates": []any{map[string]any{"object_id": her,
		"pose":      map[string]any{"leftUpperArm": map[string]any{"rotation": raised}},
		"animation": map[string]any{"clear": []any{"pose.leftUpperArm.rotation"}}}}})
	for _, shot := range []string{one, two, three} {
		if got := poseAt(shot)["leftUpperArm"].Rotation; !reflect.DeepEqual(got, raised) {
			t.Fatalf("arm at %s after the clear: %v", shot, got)
		}
	}
}

// AC-13: read_scene shows a model instance's pose, the base one without a
// shot and the one the shot shows with it; its bone channels are among the
// animated properties.
func TestAssistantReadsPoses(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	cam, her := objectID(1), objectID(2)
	tilted := []float64{0.258819, 0, 0, 0.965926}
	addObjects(t, f.a, doc, camera(cam, 1), posedBody(her, 2, map[string]any{"head": map[string]any{"rotation": tilted}}))
	a := shotAgent{t: t, scope: f.a, doc: doc}
	res := a.mustEdit("", addShot("回头", cam), addShot("拔剑", cam))
	one, two := res.AddedShots[0], res.AddedShots[1]
	raised := []float64{0, 0, 0.5, 0.866025}
	a.mustEdit(two, op{"op": "update_objects", "updates": []any{map[string]any{"object_id": her, "pose": map[string]any{"leftUpperArm": map[string]any{"rotation": raised}}}}})

	base := a.object("", her)
	if !reflect.DeepEqual(base.Pose, creativescene.Pose{"head": {Rotation: tilted}}) {
		t.Fatalf("base pose %+v", base.Pose)
	}
	if !slices.Contains(base.Animated, "pose.leftUpperArm.rotation") {
		t.Fatalf("animated %v", base.Animated)
	}
	if got := a.object(two, her).Pose; !reflect.DeepEqual(got, creativescene.Pose{"head": {Rotation: tilted}, "leftUpperArm": {Rotation: raised}}) {
		t.Fatalf("pose at shot 2 %+v", got)
	}
	if got := a.object(one, her).Pose; !reflect.DeepEqual(got, creativescene.Pose{"head": {Rotation: tilted}}) {
		t.Fatalf("pose at shot 1 %+v", got)
	}
}

// The assistant's model change drops the pose the new model cannot hold, as
// the editor's does, and the result says what went (Epic 修订 v11).
func TestAssistantSwapDropsPose(t *testing.T) {
	useTestBodies(t)
	f := setup(t)
	doc := createScene(t, f.a)
	her, pillar := objectID(1), objectID(2)
	addObjects(t, f.a, doc, posedBody(her, 1, map[string]any{"leftUpperArm": map[string]any{"rotation": []float64{0, 0, 0.5, 0.866025}}}))
	placed := newPillar(t, f, doc, pillar, 2)
	a := shotAgent{t: t, scope: f.a, doc: doc}

	// Between the bodies nothing goes.
	if res := a.mustEdit("", swapModel(her, map[string]any{"builtin": testMale})); res.PosesCleared != nil {
		t.Fatalf("body to body cleared %+v", res.PosesCleared)
	}
	res := a.mustEdit("", swapModel(her, map[string]any{"content_revision_id": placed.ContentRevisionID}))
	if want := []creativescene.PoseConflict{{ObjectID: her, Key: "leftUpperArm"}}; !reflect.DeepEqual(res.PosesCleared, want) {
		t.Fatalf("poses cleared %+v", res.PosesCleared)
	}
	if got := readScene(t, f.a, doc).object(t, her); got.Pose != nil || got.Model.ContentRevisionID != placed.ContentRevisionID {
		t.Fatalf("after the swap %+v", got)
	}
	raw, err := json.Marshal(res)
	if err != nil || !strings.Contains(string(raw), `"poses_cleared":[{"object_id":"`+her+`","key":"leftUpperArm"}]`) {
		t.Fatalf("result %s: %v", raw, err)
	}
}

// AC-10: three humanoids, fifteen shots, every standard bone (plus hips
// position) keyed with realistic non-trivial values fits well within 512 KiB.
func TestPoseSnapshotBudget(t *testing.T) {
	useTestBodies(t)
	raw, err := os.ReadFile(filepath.Join("testdata", "builtin_models.json"))
	if err != nil {
		t.Fatal(err)
	}
	var catalog struct {
		Models []struct {
			ID  string `json:"id"`
			Rig struct {
				Humanoid map[string]int `json:"humanoid"`
			} `json:"rig"`
		} `json:"models"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil {
		t.Fatal(err)
	}
	bones := make([]string, 0, len(catalog.Models[0].Rig.Humanoid)+1)
	for b := range catalog.Models[0].Rig.Humanoid {
		bones = append(bones, b)
	}
	// Include every standard bone (add jaw if absent from fixture so all 55 are covered).
	if !slices.Contains(bones, "jaw") {
		bones = append(bones, "jaw")
	}
	slices.Sort(bones)

	f := setup(t)
	doc := createScene(t, f.a)
	cam := objectID(1)
	chars := []string{objectID(2), objectID(3), objectID(4)}
	addObjects(t, f.a, doc,
		camera(cam, 1),
		body(chars[0], 2, testFemale),
		body(chars[1], 3, testMale),
		body(chars[2], 4, testFemale),
	)

	const shots = 15
	markers := make([]any, shots)
	for i := range shots {
		markers[i] = map[string]any{
			"id":               fmt.Sprintf("smk_%021d", i+1),
			"name":             fmt.Sprintf("分镜 %d", i+1),
			"frame":            i * 10,
			"camera_object_id": cam,
		}
	}
	v := readScene(t, f.a, doc)
	mustSend(t, f.a, batch{
		DocumentID: doc,
		Expected:   v.expect("timeline"),
		Operations: []any{op{"op": "set_timeline", "timeline": map[string]any{"markers": markers}}},
	})

	totalKeys := 0
	for ci, id := range chars {
		keyOps := make([]op, 0, (len(bones)+1)*shots)
		for bi, b := range bones {
			path := "pose." + b + ".rotation"
			for s := range shots {
				a := float64(ci*13+bi*7+s*5+1) * 0.017
				q := []float64{math.Sin(a) * 0.6, math.Sin(a) * 0.8, 0, math.Cos(a)}
				l := math.Sqrt(q[0]*q[0] + q[1]*q[1] + q[2]*q[2] + q[3]*q[3])
				keyOps = append(keyOps, keyAt(path, s*10, []float64{q[0] / l, q[1] / l, q[2] / l, q[3] / l}))
				totalKeys++
			}
		}
		for s := range shots {
			keyOps = append(keyOps, keyAt("pose.hips.position", s*10, []float64{0.01234 * float64(s+1), -0.02345, 0.03456 * float64(ci+1)}))
			totalKeys++
		}
		v = readScene(t, f.a, doc)
		mustSend(t, f.a, batch{
			DocumentID: doc,
			Expected:   v.expect(content(id)),
			Operations: []any{animate(id, sets(keyOps...))},
		})
	}

	snap, err := json.Marshal(readScene(t, f.a, doc).Scene)
	if err != nil {
		t.Fatal(err)
	}
	const limit = 512 * 1024
	t.Logf("AC-10 snapshot: %d bytes (%.1f KiB) / %d KiB for %d humanoids × %d shots × %d channels (%d keyframes)",
		len(snap), float64(len(snap))/1024, limit/1024, len(chars), shots, len(bones)+1, totalKeys)
	if len(snap) >= limit {
		t.Fatalf("snapshot %d bytes >= 512 KiB limit", len(snap))
	}
}
