package creativecontent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	PoseKind            = "pose"
	MaxPosePayloadBytes = 64 << 10
	poseThumbnailSize   = 256
)

// PosePayload is an immutable snapshot of selected bone transforms.
type PosePayload struct {
	RigKind             string              `json:"rig_kind"`
	SkeletonFingerprint *string             `json:"skeleton_fingerprint,omitempty"`
	LegLengthM          *float64            `json:"leg_length_m,omitempty"`
	Bones               map[string]PoseBone `json:"bones"`
	Source              *PoseSource         `json:"source,omitempty"`
}

type PoseBone struct {
	Rotation []float64 `json:"rotation,omitempty"`
	Position []float64 `json:"position,omitempty"`
}

// PoseSource is display metadata. Its IDs never become owning references.
type PoseSource struct {
	ShotID          string                `json:"shot_id,omitempty"`
	DocumentID      string                `json:"document_id,omitempty"`
	ObjectID        string                `json:"object_id,omitempty"`
	Revision        *creativeops.Revision `json:"revision,omitempty"`
	Frame           *int                  `json:"frame,omitempty"`
	ModelRevisionID string                `json:"model_revision_id,omitempty"`
	BuiltinModelID  string                `json:"builtin_model_id,omitempty"`
	ModelName       string                `json:"model_name,omitempty"`
}

type PoseBrief struct {
	RigKind             string      `json:"rig_kind"`
	SkeletonFingerprint *string     `json:"skeleton_fingerprint,omitempty"`
	BoneCount           int         `json:"bone_count"`
	Regions             []string    `json:"regions"`
	HasHipsPosition     bool        `json:"has_hips_position"`
	HasFingers          bool        `json:"has_fingers"`
	Source              *PoseSource `json:"source,omitempty"`
}

func PoseBriefOf(p Payload) (PoseBrief, bool) {
	if p.Pose == nil {
		return PoseBrief{}, false
	}
	pose := p.Pose
	covered := map[string]bool{}
	if pose.RigKind == "humanoid" {
		for key := range pose.Bones {
			covered[poseRegion(key)] = true
		}
	}
	regions := []string{}
	for _, region := range []string{"torso", "arms", "legs", "head", "fingers"} {
		if covered[region] {
			regions = append(regions, region)
		}
	}
	return PoseBrief{
		RigKind: pose.RigKind, SkeletonFingerprint: pose.SkeletonFingerprint,
		BoneCount: len(pose.Bones), Regions: regions, HasFingers: covered["fingers"],
		HasHipsPosition: pose.Bones["hips"].Position != nil, Source: pose.Source,
	}, true
}

func poseRegion(key string) string {
	switch key {
	case "hips", "spine", "chest", "upperChest":
		return "torso"
	case "neck", "head", "leftEye", "rightEye", "jaw":
		return "head"
	}
	side := strings.TrimPrefix(strings.TrimPrefix(key, "left"), "right")
	switch side {
	case "Shoulder", "UpperArm", "LowerArm", "Hand":
		return "arms"
	case "UpperLeg", "LowerLeg", "Foot", "Toes":
		return "legs"
	}
	for _, digit := range []string{"Thumb", "Index", "Middle", "Ring", "Little"} {
		if strings.HasPrefix(side, digit) {
			return "fingers"
		}
	}
	return ""
}

func validPoseDraft(p Payload) bool {
	if p.Pose == nil || p.Body != nil || p.URL != nil || p.Title != nil || p.Description != nil || p.Caption != nil {
		return false
	}
	raw, err := json.Marshal(p.Pose)
	return err == nil && len(raw) <= MaxPosePayloadBytes
}

// IsPoseThumbnail checks the verified blob facts shared by staged and retained images.
func IsPoseThumbnail(m MediaObject) bool {
	return m.Mime == "image/png" && m.Width != nil && m.Height != nil &&
		*m.Width == poseThumbnailSize && *m.Height == poseThumbnailSize
}

// WritePoseAndRetain is the library pose writer. Its caller has normalized the
// bone data. The shared writer locks and verifies the account's thumbnail
// before it invokes retain to create or update the owning asset.
func WritePoseAndRetain(ctx context.Context, tx store.TxAccountScope, draft Draft, baseContentID string, objects []ObjectBinding, retain func(Revision) error) (Revision, error) {
	if draft.Kind != PoseKind || len(objects) != 1 || objects[0].Role != "thumbnail" || objects[0].Position != 0 || objects[0].BlobID == "" {
		return Revision{}, creativeops.ErrValidation
	}
	if retain == nil {
		return Revision{}, ErrMissingRoot
	}
	return write(ctx, tx, draft, writeOptions{objects: objects, baseContentID: baseContentID}, func(r Revision) error {
		if len(r.Media) != 1 || !IsPoseThumbnail(r.Media[0]) {
			return creativeops.ErrValidation
		}
		return retain(r)
	}, validate)
}
