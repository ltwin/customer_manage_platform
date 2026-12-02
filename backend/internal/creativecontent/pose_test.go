package creativecontent_test

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

func poseDraft() creativecontent.Draft {
	return creativecontent.Draft{Kind: creativecontent.PoseKind, Payload: creativecontent.Payload{Pose: &creativecontent.PosePayload{
		RigKind: "humanoid", Bones: map[string]creativecontent.PoseBone{"hips": {Rotation: []float64{0, 0, 0, 1}}},
	}}}
}

func TestPoseGenericWritersRejectRestrictedPayload(t *testing.T) {
	ctx := t.Context()
	var tx store.TxAccountScope
	retain := func(creativecontent.Revision) error {
		t.Fatal("invalid write reached retain")
		return nil
	}
	objects := []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: "blob"}}
	pose := poseDraft()
	text := textDraft("正文")
	text.Payload.Pose = pose.Payload.Pose
	image := creativecontent.Draft{Kind: "image", Payload: creativecontent.Payload{Pose: pose.Payload.Pose}}
	scene := creativecontent.Draft{Kind: "scene", Payload: creativecontent.Payload{Scene: json.RawMessage(`{}`), Pose: pose.Payload.Pose}}
	mixed := poseDraft()
	mixed.Payload.Body = text.Payload.Body

	for _, tc := range []struct {
		name string
		call func() error
	}{
		{"public validation pose", func() error { return creativecontent.Validate(pose) }},
		{"public validation text with pose", func() error { return creativecontent.Validate(text) }},
		{"generic write pose", func() error {
			_, err := creativecontent.WriteAndRetain(ctx, tx, pose, "existing", nil, retain)
			return err
		}},
		{"generic write text with pose", func() error {
			_, err := creativecontent.WriteAndRetain(ctx, tx, text, "", nil, retain)
			return err
		}},
		{"media write pose", func() error {
			_, err := creativecontent.WriteMediaAndRetain(ctx, tx, pose, objects, retain)
			return err
		}},
		{"media write image with pose", func() error {
			_, err := creativecontent.WriteMediaAndRetain(ctx, tx, image, objects, retain)
			return err
		}},
		{"document write pose", func() error {
			_, err := creativecontent.WriteDocumentAndRetain(ctx, tx, pose, retain)
			return err
		}},
		{"document write scene with pose", func() error {
			_, err := creativecontent.WriteDocumentAndRetain(ctx, tx, scene, retain)
			return err
		}},
		{"pose write with text", func() error {
			_, err := creativecontent.WritePoseAndRetain(ctx, tx, mixed, "", objects, retain)
			return err
		}},
		{"pose write wrong kind", func() error {
			_, err := creativecontent.WritePoseAndRetain(ctx, tx, image, "", objects, retain)
			return err
		}},
		{"pose write without thumbnail", func() error {
			_, err := creativecontent.WritePoseAndRetain(ctx, tx, pose, "", nil, retain)
			return err
		}},
		{"pose write with multiple thumbnails", func() error {
			_, err := creativecontent.WritePoseAndRetain(ctx, tx, pose, "", append(slices.Clone(objects), objects[0]), retain)
			return err
		}},
		{"pose write with wrong role", func() error {
			_, err := creativecontent.WritePoseAndRetain(ctx, tx, pose, "", []creativecontent.ObjectBinding{{Role: "original", BlobID: "blob"}}, retain)
			return err
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.call(); !errors.Is(err, creativeops.ErrValidation) {
				t.Fatalf("want validation failure, got %v", err)
			}
		})
	}
}

func TestPoseWriteRequiresOwnedReadyThumbnail(t *testing.T) {
	db, a, _ := setup(t)
	if _, err := db.Exec(`
INSERT INTO creative_blobs(id,account_id,storage_driver,object_key,object_version,sha256,byte_size,mime,width,height,state,verified_at) VALUES
 ('pose-ready','content-a','local','pose-ready','v1','sha256-'||repeat('1',64),50,'image/png',256,256,'ready',clock_timestamp()),
 ('pose-foreign','content-b','local','pose-foreign','v1','sha256-'||repeat('2',64),50,'image/png',256,256,'ready',clock_timestamp()),
 ('pose-pending','content-a','local','pose-pending','v1','sha256-'||repeat('3',64),50,'image/png',256,256,'verifying',NULL),
 ('pose-small','content-a','local','pose-small','v1','sha256-'||repeat('4',64),50,'image/png',128,128,'ready',clock_timestamp())`); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	save := func(blob string) (creativecontent.Revision, error) {
		var r creativecontent.Revision
		err := a.WithTxScope(ctx, func(tx store.TxAccountScope) error {
			var err error
			r, err = creativecontent.WritePoseAndRetain(ctx, tx, poseDraft(), "", []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: blob}},
				func(r creativecontent.Revision) error { return asset(ctx, tx, r) })
			return err
		})
		return r, err
	}
	for _, tc := range []struct {
		blob string
		err  error
	}{{"pose-foreign", creativecontent.ErrNotFound}, {"pose-pending", creativecontent.ErrNotFound}, {"pose-small", creativeops.ErrValidation}} {
		if _, err := save(tc.blob); !errors.Is(err, tc.err) {
			t.Fatalf("%s: %v", tc.blob, err)
		}
	}
	r, err := save("pose-ready")
	if err != nil {
		t.Fatal(err)
	}
	got, err := creativecontent.Read(ctx, a, r.ID)
	if err != nil || got.Payload.Pose == nil || len(got.Media) != 1 || got.Media[0].BlobID != "pose-ready" || got.Media[0].Role != "thumbnail" {
		t.Fatalf("read pose: %+v, %v", got, err)
	}
}

func TestPoseFacts(t *testing.T) {
	p := poseDraft().Payload
	p.Pose.Bones = map[string]creativecontent.PoseBone{
		"hips": {Position: []float64{0, 0, 0}}, "head": {}, "leftHand": {}, "rightFoot": {}, "leftThumbDistal": {},
	}
	p.Pose.Source = &creativecontent.PoseSource{ModelName: "女素体"}
	facts, ok := creativecontent.PoseFactsOf(p)
	if !ok || facts.BoneCount != 5 || !facts.HasFingers || !facts.HasHipsPosition || facts.Source.ModelName != "女素体" ||
		!slices.Equal(facts.Regions, []string{"torso", "arms", "legs", "head", "fingers"}) ||
		!slices.Equal(facts.BonesPreview, []string{"hips", "head", "leftHand", "rightFoot", "leftThumbDistal"}) {
		t.Fatalf("pose facts: %+v", facts)
	}
	p.Pose.RigKind = "skeleton"
	p.Pose.Bones = map[string]creativecontent.PoseBone{"node:10": {}, "node:2": {}, "node:100": {}, "node:0": {}}
	skeletonFacts, ok := creativecontent.PoseFactsOf(p)
	if !ok || skeletonFacts.Regions == nil || len(skeletonFacts.Regions) != 0 || skeletonFacts.HasFingers || skeletonFacts.HasHipsPosition ||
		!slices.Equal(skeletonFacts.BonesPreview, []string{"node:0", "node:2", "node:10", "node:100"}) {
		t.Fatalf("skeleton facts: %+v", skeletonFacts)
	}
}
