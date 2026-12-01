package creativescene

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

func humanoidPoseAsset() creativecontent.PosePayload {
	return creativecontent.PosePayload{RigKind: "humanoid", Bones: map[string]creativecontent.PoseBone{
		"hips": {Rotation: []float64{0, 0, 0, -1}, Position: []float64{math.Copysign(0, -1), 0, 0}},
		"head": {Rotation: []float64{-1, 0, 0, 0}},
	}}
}

func TestNormalizePoseAsset(t *testing.T) {
	in := humanoidPoseAsset()
	leg, frame := 0.892414, 0
	in.LegLengthM = &leg
	in.Source = &creativecontent.PoseSource{DocumentID: " source ", ModelName: " 女素体\x00 ", Frame: &frame}
	out, err := ValidateNormalizePoseAsset(in)
	if err != nil {
		t.Fatal(err)
	}
	hips := out.Bones["hips"]
	if !slices.Equal(hips.Rotation, []float64{0, 0, 0, 1}) || !slices.Equal(hips.Position, []float64{0, 0, 0}) || math.Signbit(hips.Position[0]) ||
		!slices.Equal(out.Bones["head"].Rotation, []float64{1, 0, 0, 0}) || *out.LegLengthM != 0.89241 ||
		out.Source.DocumentID != "source" || out.Source.ModelName != "女素体" || *out.Source.Frame != 0 {
		t.Fatalf("normalized pose: %+v", out)
	}
	if in.Bones["hips"].Rotation[3] != -1 || !math.Signbit(in.Bones["hips"].Position[0]) || in.Source.DocumentID != " source " {
		t.Fatal("normalization mutated the input")
	}

	signVariant := humanoidPoseAsset()
	signVariant.Bones["hips"].Rotation[3] = 1
	signVariant.LegLengthM = &leg
	signVariant.Source = &creativecontent.PoseSource{ModelName: "另一角色"}
	second, err := ValidateNormalizePoseAsset(signVariant)
	if err != nil || !samePosePayload(out, second) {
		t.Fatalf("source or quaternion sign changed equality: %+v, %v", second, err)
	}
	second.Bones["hips"] = creativecontent.PoseBone{Rotation: hips.Rotation}
	if samePosePayload(out, second) {
		t.Fatal("explicit zero is different from absent displacement")
	}
}

func TestPoseAssetRotationRoundTrip(t *testing.T) {
	p := humanoidPoseAsset()
	p.Bones["head"] = creativecontent.PoseBone{
		Rotation: []float64{0.9461655129896609, 0.14512999225069367, 0.1863841527259978, 0.22128952752206174},
	}
	p.Bones["leftHand"] = creativecontent.PoseBone{Rotation: []float64{0, 0, 0, 1 - quaternionSlack}}
	p.Bones["rightHand"] = creativecontent.PoseBone{Rotation: []float64{0, 0, 0, 1 + quaternionSlack}}
	saved, err := ValidateNormalizePoseAsset(p)
	if err != nil {
		t.Fatal(err)
	}
	resubmitted, err := ValidateNormalizePoseAsset(saved)
	if err != nil || !samePosePayload(saved, resubmitted) {
		t.Fatalf("read and resubmit changed rotations: %v, %v, %v", saved.Bones, resubmitted.Bones, err)
	}
}

func TestPoseAssetValidation(t *testing.T) {
	leg := 5.00001
	fp, longFP := "s1-0123456789abcdef", "s1-"+strings.Repeat("a", 64)
	for _, tc := range []struct {
		name, path string
		mutate     func(*creativecontent.PosePayload)
	}{
		{"rig", "pose.rig_kind", func(p *creativecontent.PosePayload) { p.RigKind = "" }},
		{"empty bones", "pose.bones", func(p *creativecontent.PosePayload) { p.Bones = nil }},
		{"humanoid fingerprint", "pose.skeleton_fingerprint", func(p *creativecontent.PosePayload) { p.SkeletonFingerprint = &fp }},
		{"long fingerprint", "pose.skeleton_fingerprint", func(p *creativecontent.PosePayload) { p.RigKind, p.SkeletonFingerprint = "skeleton", &longFP }},
		{"missing fingerprint", "pose.skeleton_fingerprint", func(p *creativecontent.PosePayload) { p.RigKind = "skeleton" }},
		{"bad leg", "pose.leg_length_m", func(p *creativecontent.PosePayload) { p.LegLengthM = &leg }},
		{"skeleton leg", "pose.leg_length_m", func(p *creativecontent.PosePayload) {
			p.RigKind, p.SkeletonFingerprint, p.LegLengthM = "skeleton", &fp, &leg
		}},
		{"humanoid key", "pose.bones.node:0", func(p *creativecontent.PosePayload) { p.Bones["node:0"] = p.Bones["head"] }},
		{"rotation length", "pose.bones.head", func(p *creativecontent.PosePayload) {
			p.Bones["head"] = creativecontent.PoseBone{Rotation: []float64{0, 0, 0, 0.998}}
		}},
		{"rotation shape", "pose.bones.head", func(p *creativecontent.PosePayload) {
			p.Bones["head"] = creativecontent.PoseBone{Rotation: []float64{0, 0, 1}}
		}},
		{"nonfinite rotation", "pose.bones.head", func(p *creativecontent.PosePayload) {
			p.Bones["head"] = creativecontent.PoseBone{Rotation: []float64{math.NaN(), 0, 0, 1}}
		}},
		{"off-hips displacement", "pose.bones.head", func(p *creativecontent.PosePayload) {
			p.Bones["head"] = creativecontent.PoseBone{Position: []float64{0, 0, 0}}
		}},
		{"out-of-range displacement", "pose.bones.hips", func(p *creativecontent.PosePayload) {
			p.Bones["hips"] = creativecontent.PoseBone{Position: []float64{100.001, 0, 0}}
		}},
		{"source ID bytes", "pose.source.object_id", func(p *creativecontent.PosePayload) {
			p.Source = &creativecontent.PoseSource{ObjectID: strings.Repeat("骨", 27)}
		}},
		{"source name runes", "pose.source.model_name", func(p *creativecontent.PosePayload) {
			p.Source = &creativecontent.PoseSource{ModelName: strings.Repeat("骨", 121)}
		}},
		{"source frame", "pose.source.frame", func(p *creativecontent.PosePayload) {
			frame := -1
			p.Source = &creativecontent.PoseSource{Frame: &frame}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := humanoidPoseAsset()
			tc.mutate(&p)
			var field *creativeops.FieldError
			_, err := ValidateNormalizePoseAsset(p)
			if !errors.As(err, &field) || field.Path != tc.path {
				t.Fatalf("want %s validation error, got %v", tc.path, err)
			}
		})
	}

	in := creativecontent.PosePayload{RigKind: "skeleton", SkeletonFingerprint: &fp, Bones: map[string]creativecontent.PoseBone{}}
	for i := range maxPoseKeys {
		in.Bones[fmt.Sprintf("node:%d", i)] = creativecontent.PoseBone{Rotation: []float64{0, 0, 0, 1}}
	}
	if _, err := ValidateNormalizePoseAsset(in); err != nil {
		t.Fatal("512 skeleton bones rejected", err)
	}
	in.Bones["node:999999"] = in.Bones["node:0"]
	if _, err := ValidateNormalizePoseAsset(in); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("513 bones accepted", err)
	}
	for _, key := range []string{"node:00", "node:-1", "node:1000000", "hips"} {
		in.Bones = map[string]creativecontent.PoseBone{key: {Rotation: []float64{0, 0, 0, 1}}}
		if _, err := ValidateNormalizePoseAsset(in); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("invalid skeleton key %s accepted: %v", key, err)
		}
	}
	in.Bones = map[string]creativecontent.PoseBone{"node:1": {Rotation: []float64{0, 0, 0, 1}, Position: []float64{0, 0, 0}}}
	if _, err := ValidateNormalizePoseAsset(in); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatal("skeleton position accepted", err)
	}
}

func TestDecodePoseCommandRejectsNulls(t *testing.T) {
	for _, raw := range []string{
		`{"pose":null}`,
		`{"pose":{"rig_kind":"humanoid","bones":{"hips":{"rotation":[null,0,0,1]}}}}`,
		`{"pose":{"rig_kind":"humanoid","bones":{"hips":{"rotation":null,"position":[0,0,0]}}}}`,
		`{"pose":{"rig_kind":"humanoid","bones":{"hips":{"position":[0,0,0]}},"skeleton_fingerprint":null}}`,
		`{"pose":{"rig_kind":"humanoid","bones":{"hips":{"position":[0,0,0]}}},"thumbnail_upload_id":null}`,
	} {
		var in SavePoseRevisionInput
		if err := decodePoseCommand([]byte(raw), &in, &in.Pose); !errors.Is(err, creativeops.ErrValidation) {
			t.Fatalf("accepted %s: %v", raw, err)
		}
	}
}
