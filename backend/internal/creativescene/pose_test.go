package creativescene_test

import (
	"errors"
	"reflect"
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

	// Back to rest everywhere leaves no pose at all.
	mustSend(t, f.a, batch{DocumentID: doc, Expected: v.expect(content(her)), Operations: []any{op{"op": "update_objects", "updates": []any{op{"object_id": her, "pose": map[string]any{
		"hips": map[string]any{"position": []float64{0, 0, 0}, "rotation": []float64{0, 0, 0, 1}}, "node:12": nil,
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
