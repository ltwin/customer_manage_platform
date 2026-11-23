package creativescene

import (
	"encoding/json"
	"math"
	"slices"
	"testing"
)

// The shared vectors' pose_cases: a model instance's pose at a frame, bone
// channels over the base pose (scene-pose-system child 4).
func TestPoseVectors(t *testing.T) {
	var doc struct {
		Tolerance float64 `json:"tolerance"`
		Cases     []struct {
			Name      string             `json:"name"`
			Pose      Pose               `json:"pose"`
			Animation map[string]Channel `json:"animation"`
			Expect    []struct {
				Frame int  `json:"frame"`
				Pose  Pose `json:"pose"`
			} `json:"expect"`
		} `json:"pose_cases"`
	}
	readJSON(t, "keyframe_eval.json", &doc)
	if len(doc.Cases) == 0 {
		t.Fatal("no pose cases")
	}
	for _, c := range doc.Cases {
		o := Object{ID: "sobj_her", Kind: KindModelInstance, Pose: c.Pose, Animation: c.Animation}
		base, _ := json.Marshal(c.Pose)
		for _, e := range c.Expect {
			got := EvaluateAt(Scene{Objects: []Object{o}}, e.Frame).Objects[0].Pose
			if !samePose(got, e.Pose, doc.Tolerance) {
				t.Errorf("%s @%d: got %v, want %v", c.Name, e.Frame, got, e.Pose)
			}
		}
		if after, _ := json.Marshal(o.Pose); string(after) != string(base) {
			t.Errorf("%s: EvaluateAt changed the input pose to %s", c.Name, after)
		}
	}
}

// The shared vectors' pose_store_cases: a pose merged as update_objects
// does, in the stored form the editor's projection must equal value for
// value (data: 场景文档「姿态」).
func TestPoseStoreVectors(t *testing.T) {
	var doc struct {
		Cases []struct {
			Name   string    `json:"name"`
			Pose   Pose      `json:"pose"`
			Patch  posePatch `json:"patch"`
			Expect Pose      `json:"expect"`
		} `json:"pose_store_cases"`
	}
	readJSON(t, "keyframe_eval.json", &doc)
	if len(doc.Cases) == 0 {
		t.Fatal("no store cases")
	}
	for _, c := range doc.Cases {
		got, _ := json.Marshal(mergePose(c.Pose, c.Patch))
		want, _ := json.Marshal(c.Expect)
		if string(got) != string(want) {
			t.Errorf("%s: got %s, want %s", c.Name, got, want)
		}
	}
}

func samePose(a, b Pose, tol float64) bool {
	near := func(x, y []float64) bool {
		if len(x) != len(y) {
			return false
		}
		for i := range x {
			if math.Abs(x[i]-y[i]) > tol {
				return false
			}
		}
		return true
	}
	if len(a) != len(b) {
		return false
	}
	for k, e := range a {
		w, ok := b[k]
		if !ok || !near(e.Rotation, w.Rotation) || !near(e.Position, w.Position) {
			return false
		}
	}
	return true
}

func TestBoneChannelPaths(t *testing.T) {
	for path, want := range map[string]struct {
		rig      string
		bone     string
		position bool
	}{
		"pose.leftUpperArm.rotation": {rigHumanoid, "leftUpperArm", false},
		"pose.hips.rotation":         {rigHumanoid, "hips", false},
		"pose.hips.position":         {rigHumanoid, "hips", true},
		"pose.node:0.rotation":       {rigSkeleton, "node:0", false},
		"pose.node:41.rotation":      {rigSkeleton, "node:41", false},
	} {
		spec := channelOf(path, KindModelInstance)
		if spec == nil || spec.rig != want.rig || spec.bone != want.bone || spec.position != want.position || !spec.content {
			t.Errorf("%s: %+v", path, spec)
		}
		if channelOf(path, KindPrimitive) != nil || channelOf(path, KindCamera) != nil {
			t.Errorf("%s keyed on something other than a model instance", path)
		}
	}
	for _, path := range []string{"pose.leftArm.rotation", "pose.spine.position", "pose.node:01.rotation", "pose.node:+3.rotation", "pose.node:-0.rotation", "pose.node:+0.rotation", "pose.node:-1.rotation", "pose.node:3.position", "pose.node:.rotation", "pose.hips", "pose"} {
		if spec := channelOf(path, KindModelInstance); spec != nil {
			t.Errorf("%s resolved to %+v", path, spec)
		}
	}
}

// Bone keys keep their sign, so slerp between them takes the way they were
// written, and are stored to the base pose's decimals.
func TestBoneKeysStored(t *testing.T) {
	o := Object{ID: "sobj_her", Kind: KindModelInstance, Animation: map[string]Channel{
		"pose.leftHand.rotation": {Keys: []Key{{Frame: 0, Value: json.RawMessage(`[0,0,-0.5,-0.866]`)}}},
		"pose.hips.position":     {Keys: []Key{{Frame: 0, Value: json.RawMessage(`[0.1234567,0,-0.0000001]`)}}},
	}}
	completeAnimation(&o)
	for path, want := range map[string]string{
		"pose.leftHand.rotation": `[0,0,-0.500011,-0.866019]`,
		"pose.hips.position":     `[0.12346,0,0]`,
	} {
		k := o.Animation[path].Keys[0]
		if string(k.Value) != want || k.Interp != interpLinear {
			t.Errorf("%s stored %s %s, want %s", path, k.Value, k.Interp, want)
		}
	}
	if _, err := validateAnimation(&o); err != nil {
		t.Fatal(err)
	}
	for path, value := range map[string]string{
		"pose.leftHand.rotation": `[0,0,0.5]`,
		"pose.head.rotation":     `[0,0,0,1.1]`,
		"pose.hips.position":     `[0,101,0]`,
	} {
		bad := Object{ID: "sobj_her", Kind: KindModelInstance, Animation: map[string]Channel{path: {Keys: []Key{{Frame: 0, Value: json.RawMessage(value), Interp: interpLinear}}}}}
		if _, err := validateAnimation(&bad); err == nil {
			t.Errorf("%s = %s accepted", path, value)
		}
	}
}

// AC-6, AC-12: the pose counts in the fingerprint only as evaluated at the
// frame, and a scene without one fingerprints as before.
func TestPoseFingerprint(t *testing.T) {
	s := sceneOf(t, `{"kind":"color","color":"#000000"}`, `{"mode":"lit"}`, `{}`)
	her := Object{ID: "sobj_000000000000000000009", Kind: KindModelInstance, Visible: true, Order: 2,
		Transform: Transform{Position: []float64{0, 0, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}},
		Model:     &ModelRef{Builtin: "body_test_female@1"}}
	plain := s
	plain.Objects = append(slices.Clone(s.Objects), her)
	her.Animation = map[string]Channel{"pose.leftUpperArm.rotation": {Keys: []Key{
		{Frame: 0, Value: json.RawMessage(`[0,0,0,1]`), Interp: interpLinear},
		{Frame: 10, Value: json.RawMessage(`[0,0,0.5,0.866025]`), Interp: interpLinear},
	}}}
	posed := s
	posed.Objects = append(slices.Clone(s.Objects), her)
	print := func(s Scene, frame int) string {
		fp, ok := Fingerprint(EvaluateAt(s, frame), pinnedCamera, PassLit)
		if !ok {
			t.Fatal("no camera")
		}
		return fp
	}
	if print(posed, 10) == print(plain, 10) {
		t.Error("a raised arm at frame 10 left the fingerprint as it was")
	}
	if print(posed, 10) == print(posed, 0) {
		t.Error("frames 0 and 10 show different poses but fingerprint alike")
	}
	// Without a pose the field is left out, so the instance prints as it did.
	raw, _ := json.Marshal(EvaluateAt(plain, 0).Objects[2])
	if containsKey(raw, "pose") {
		t.Errorf("an instance without a pose stored %s", raw)
	}
}

func containsKey(raw []byte, key string) bool {
	var m map[string]json.RawMessage
	_ = json.Unmarshal(raw, &m)
	_, ok := m[key]
	return ok
}
