package creativescene

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"maps"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"golang.org/x/image/webp"
)

func TestBuiltinPoseCatalog(t *testing.T) {
	want := []struct{ id, category, label string }{
		{"natural_stand@1", "stand", "自然站姿"},
		{"hand_on_hip@1", "portrait", "单手叉腰"},
		{"look_back@1", "portrait", "回眸看镜头"},
		{"walk_stride@1", "action", "迈步行走"},
		{"seated_relaxed@1", "sit", "放松坐姿"},
		{"fist_right@1", "hand", "右手握拳"},
	}
	ids := BuiltinPoseIDs()
	cosplay := FindBuiltinPoses("", "cosplay")
	if len(cosplay) != 103 || len(ids) != len(want)+len(cosplay) {
		t.Fatalf("catalog IDs = %v", ids)
	}
	for _, pose := range cosplay {
		if pose.CategoryLabel != "Cosplay" || !slices.Contains(pose.Tags, "Cosplay") || pose.BoneCount != 52 || !pose.HasHipsPosition || !pose.HasFingers {
			t.Fatalf("incomplete pose %s", pose.ID)
		}
		want = append(want, struct{ id, category, label string }{pose.ID, "cosplay", pose.Label})
	}
	if found := FindBuiltinPoses("持剑 来势", "cosplay"); len(found) == 0 || !slices.ContainsFunc(found, func(p BuiltinPose) bool { return p.Label == "迎锋" }) {
		t.Fatalf("search label, tags and description: %v", found)
	}
	for i, w := range want {
		facts, ok := BuiltinPoseByID(w.id)
		if !ok || ids[i] != w.id || facts.Category != w.category || facts.Label != w.label || facts.RigKind != "humanoid" ||
			facts.BoneCount != len(facts.Bones) || facts.Description == "" {
			t.Fatalf("%s: %+v", w.id, facts)
		}
		thumb, ok := BuiltinPoseThumbnail(w.id)
		if !ok {
			t.Fatalf("%s: no thumbnail", w.id)
		}
		cfg, err := webp.DecodeConfig(bytes.NewReader(thumb))
		if err != nil || cfg.Width != 256 || cfg.Height != 256 {
			t.Fatalf("%s: thumbnail config %+v, %v", w.id, cfg, err)
		}
		if _, err := webp.Decode(bytes.NewReader(thumb)); err != nil {
			t.Fatalf("%s: invalid thumbnail pixels: %v", w.id, err)
		}
	}
	fist, _ := BuiltinPoseByID("fist_right@1")
	keys := []string{
		"rightThumbMetacarpal", "rightThumbProximal", "rightThumbDistal",
		"rightIndexProximal", "rightIndexIntermediate", "rightIndexDistal",
		"rightMiddleProximal", "rightMiddleIntermediate", "rightMiddleDistal",
		"rightRingProximal", "rightRingIntermediate", "rightRingDistal",
		"rightLittleProximal", "rightLittleIntermediate", "rightLittleDistal",
	}
	slices.Sort(keys)
	if !slices.Equal(slices.Sorted(maps.Keys(fist.Bones)), keys) || fist.LegLengthM != nil || fist.HasHipsPosition || !fist.HasFingers {
		t.Fatalf("right fist: %+v", fist)
	}
	for id, down := range map[string]float64{"walk_stride@1": -0.04, "seated_relaxed@1": -0.36} {
		facts, _ := BuiltinPoseByID(id)
		if !slices.Equal(facts.Bones["hips"].Position, []float64{0, down, 0}) || facts.LegLengthM == nil || *facts.LegLengthM != 0.88 {
			t.Fatalf("%s: hips=%+v leg=%v", id, facts.Bones["hips"], facts.LegLengthM)
		}
	}

	if got := FindBuiltinPoses("人像 PORTRAIT", "portrait"); len(got) != 2 || got[0].ID != "hand_on_hip@1" || got[1].ID != "look_back@1" {
		t.Fatalf("portrait search: %+v", got)
	}
	if got := FindBuiltinPoses("walk", "action"); len(got) != 1 || got[0].ID != "walk_stride@1" {
		t.Fatalf("tag search: %+v", got)
	}
	if got := FindBuiltinPoses("walk", "portrait"); len(got) != 0 {
		t.Fatalf("mismatched category: %+v", got)
	}

	// Lookups hand callers independent snapshots.
	before, _ := BuiltinPoseByID(want[0].id)
	changed, _ := BuiltinPoseByID(want[0].id)
	changed.Tags[0] = "changed"
	changed.Bones["leftUpperArm"].Rotation[0] = 2
	*changed.LegLengthM = 2
	after, _ := BuiltinPoseByID(want[0].id)
	if !reflect.DeepEqual(before, after) {
		t.Fatal("lookups share mutable pose data")
	}
}

func TestBuiltinPoseDirectionsInStandardSpace(t *testing.T) {
	direction := func(id, bone string, rest vec3) vec3 {
		facts, ok := BuiltinPoseByID(id)
		if !ok {
			t.Fatalf("missing pose %s", id)
		}
		q := quat{0, 0, 0, 1}
		for key := bone; key != ""; key = humanoidParent[key] {
			if rotation := facts.Bones[key].Rotation; rotation != nil {
				q = mulQuat(quat(rotation), q)
			}
		}
		return compose(vec3{}, q.normalize(), vec3{1, 1, 1}).apply(rest)
	}

	left, right, down, forward := vec3{1, 0, 0}, vec3{-1, 0, 0}, vec3{0, -1, 0}, vec3{0, 0, 1}
	leftArm := direction("natural_stand@1", "leftUpperArm", left)
	rightArm := direction("natural_stand@1", "rightUpperArm", right)
	for _, alignment := range []float64{leftArm[0], -rightArm[0]} {
		degrees := math.Acos(alignment) * 180 / math.Pi
		if degrees < 75 || degrees > 78 || leftArm[1] > 0 || rightArm[1] > 0 {
			t.Fatalf("natural stand: arm directions %v / %v", leftArm, rightArm)
		}
	}
	if upper, fore := direction("hand_on_hip@1", "rightUpperArm", right), direction("hand_on_hip@1", "rightLowerArm", right); upper[0] >= 0 || upper[1] >= 0 || fore[0] <= 0 || fore[1] >= 0 {
		t.Fatalf("right elbow goes out and forearm comes in: %v / %v", upper, fore)
	}
	look := direction("look_back@1", "head", forward)
	if degrees := math.Atan2(look[0], look[2]) * 180 / math.Pi; degrees < 75 || degrees > 95 {
		t.Fatalf("look back: head yaw %g°", degrees)
	}
	for _, c := range []struct {
		bone string
		rest vec3
		sign float64
	}{
		{"leftUpperLeg", down, 1}, {"rightUpperLeg", down, -1},
		{"leftUpperArm", left, -1}, {"rightUpperArm", right, 1},
	} {
		if got := direction("walk_stride@1", c.bone, c.rest); got[2]*c.sign < 0.2 {
			t.Fatalf("walk: %s went %v", c.bone, got)
		}
	}
	for _, side := range []string{"left", "right"} {
		thigh := direction("seated_relaxed@1", side+"UpperLeg", down)
		shin := direction("seated_relaxed@1", side+"LowerLeg", down)
		if thigh[2] < 0.98 || shin[1] > -0.98 {
			t.Fatalf("sit: %s thigh %v, shin %v", side, thigh, shin)
		}
	}
	if finger := direction("fist_right@1", "rightMiddleProximal", right); finger[1] > -0.95 {
		t.Fatalf("fist does not curl toward the palm: %v", finger)
	}
}

func TestParseBuiltinPosesRejectsInvalidCatalogs(t *testing.T) {
	const prefix = `{"categories":[{"id":"stand","label":"站姿"}],"poses":[`
	const entry = `{"id":"test@1","label":"测试姿态","category":"stand","rig_kind":"humanoid","bones":{"hips":{"rotation":[0,0,0,1]}},"source":{"author":"Platform","license":"CC0"}}`
	const valid = prefix + entry + ` ]}`
	key := "builtin_thumbnails/poses/test_1.webp"
	thumb, _ := BuiltinPoseThumbnail("natural_stand@1")
	thumbs := fstest.MapFS{key: {Data: thumb}}

	if _, err := parseBuiltinPoses([]byte(valid), thumbs, nil); err != nil {
		t.Fatalf("valid catalog: %v", err)
	}
	if _, err := parseBuiltinPoses([]byte(prefix+` ]}`), fstest.MapFS{}, nil); err != nil {
		t.Fatalf("empty catalog: %v", err)
	}
	// Independent 128 × 256 lossless WebP, so the test survives a thumbnail re-render.
	badSize, err := base64.StdEncoding.DecodeString("UklGRiAAAABXRUJQVlA4TBQAAAAvf8A/AAcQEf0PACjS//8U0f/Ufw==")
	if err != nil {
		t.Fatal(err)
	}

	for _, tt := range []struct {
		name    string
		catalog string
		thumbs  fstest.MapFS
		usedIDs []string
		want    string
	}{
		{name: "malformed", catalog: "{", want: "EOF"},
		{name: "unknown field", catalog: strings.Replace(valid, `"poses":`, `"version":2,"poses":`, 1), want: "unknown field"},
		{name: "trailing JSON", catalog: valid + `{}`, want: "尾随"},
		{name: "missing poses array", catalog: `{"categories":[]}`, want: "categories 和 poses"},
		{name: "null poses array", catalog: `{"categories":[],"poses":null}`, want: "categories 和 poses"},
		{name: "unknown category", catalog: strings.ReplaceAll(valid, "stand", "unknown"), want: "品类"},
		{name: "uncatalogued category", catalog: strings.Replace(valid, `"category":"stand"`, `"category":"sit"`, 1), want: "品类"},
		{name: "duplicate category", catalog: strings.Replace(valid, `"label":"站姿"}`, `"label":"站姿"},{"id":"stand","label":"站姿"}`, 1), want: "重复"},
		{name: "bad ID version", catalog: strings.Replace(valid, "test@1", "test@0", 1), want: "名称@版本"},
		{name: "duplicate pose ID", catalog: prefix + entry + "," + entry + "]}", thumbs: thumbs, want: "重复"},
		{name: "missing source", catalog: strings.Replace(valid, `,"source":{"author":"Platform","license":"CC0"}`, "", 1), want: "source"},
		{name: "bad rig", catalog: strings.Replace(valid, "humanoid", "skeleton", 1), want: "humanoid"},
		{name: "bad bone name", catalog: strings.Replace(valid, "hips", "node:3", 1), want: "标准人形骨骼名"},
		{name: "bad quaternion length", catalog: strings.Replace(valid, "[0,0,0,1]", "[0,0,0,2]", 1), want: "单位四元数"},
		{name: "noncanonical sign", catalog: strings.Replace(valid, "[0,0,0,1]", "[0,0,0,-1]", 1), want: "规范化"},
		{name: "excess precision", catalog: strings.Replace(valid, "[0,0,0,1]", "[0,0,0.0000001,1]", 1), want: "规范化"},
		{name: "null rotation", catalog: strings.Replace(valid, `"rotation":[0,0,0,1]`, `"rotation":null,"position":[0,0,0]`, 1), want: "null"},
		{name: "null component", catalog: strings.Replace(valid, "[0,0,0,1]", "[null,0,0,1]", 1), want: "null"},
		{name: "bad position", catalog: strings.Replace(valid, `"rotation":[0,0,0,1]`, `"position":[0,101,0]`, 1), want: "以内"},
		{name: "bad leg length", catalog: strings.Replace(valid, `"bones":`, `"leg_length_m":5.01,"bones":`, 1), want: "静止腿长"},
		{name: "missing thumbnail", catalog: valid, thumbs: fstest.MapFS{}, want: "没有缩略图"},
		{name: "extra thumbnail", catalog: valid, thumbs: fstest.MapFS{key: {Data: thumb}, "builtin_thumbnails/poses/orphan_1.webp": {Data: thumb}}, want: "不属于"},
		{name: "invalid image", catalog: valid, thumbs: fstest.MapFS{key: {Data: []byte("not a webp")}}, want: "WebP"},
		{name: "wrong image dimensions", catalog: valid, thumbs: fstest.MapFS{key: {Data: badSize}}, want: "256"},
		{name: "matches material", catalog: strings.Replace(valid, "test@1", BuiltinMaterialIDs()[0], 1), usedIDs: BuiltinMaterialIDs(), want: "重名"},
		{name: "matches model", catalog: strings.Replace(valid, "test@1", BuiltinModelIDs()[0], 1), usedIDs: BuiltinModelIDs(), want: "重名"},
		{name: "material and model clash", catalog: valid, usedIDs: []string{"dup@1", "dup@1"}, want: "重名"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			fsys := tt.thumbs
			if fsys == nil {
				fsys = thumbs
			}
			_, err := parseBuiltinPoses([]byte(tt.catalog), fsys, tt.usedIDs)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("want error containing %q, got %v", tt.want, err)
			}
		})
	}

	var tooManyTags []string
	for range 17 {
		tooManyTags = append(tooManyTags, "tag")
	}
	tags, err := json.Marshal(tooManyTags)
	if err != nil {
		t.Fatal(err)
	}
	catalog := strings.Replace(valid, `"bones":`, `"tags":`+string(tags)+`,"bones":`, 1)
	if _, err := parseBuiltinPoses([]byte(catalog), thumbs, nil); err == nil || !strings.Contains(err.Error(), "标签") {
		t.Fatalf("too many tags: %v", err)
	}
}
