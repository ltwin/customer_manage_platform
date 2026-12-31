package creativescene

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

var poseFingerprint = regexp.MustCompile(`^s1-[0-9a-f]{16}$`)

// ValidateNormalizePoseAsset checks a pose independently of any scene or model.
func ValidateNormalizePoseAsset(p creativecontent.PosePayload) (creativecontent.PosePayload, error) {
	humanoid := p.RigKind == "humanoid"
	switch p.RigKind {
	case "humanoid":
		if p.SkeletonFingerprint != nil {
			return p, poseInvalidAt("pose.skeleton_fingerprint", "人形姿态不能指定骨架指纹")
		}
		if p.LegLengthM != nil {
			v := *p.LegLengthM
			if !(v >= 0.05 && v <= 5) {
				return p, poseInvalidAt("pose.leg_length_m", "静止腿长须在 0.05 至 5 米之间")
			}
			rounded := roundAll([]float64{v}, posePositionScale)
			p.LegLengthM = &rounded[0]
		}
	case "skeleton":
		if p.SkeletonFingerprint == nil || !poseFingerprint.MatchString(*p.SkeletonFingerprint) {
			return p, poseInvalidAt("pose.skeleton_fingerprint", "非人形姿态须提供 s1- 加 16 位小写十六进制的骨架指纹")
		}
		if p.LegLengthM != nil {
			return p, poseInvalidAt("pose.leg_length_m", "非人形姿态不能指定静止腿长")
		}
	default:
		return p, poseInvalidAt("pose.rig_kind", "骨架类型须为 humanoid 或 skeleton")
	}
	if len(p.Bones) < 1 || len(p.Bones) > maxPoseKeys {
		return p, poseInvalidAt("pose.bones", "姿态须包含 1 至 %d 根骨骼", maxPoseKeys)
	}
	normalized := make(map[string]creativecontent.PoseBone, len(p.Bones))
	for _, key := range slices.Sorted(maps.Keys(p.Bones)) {
		b := p.Bones[key]
		path := "pose.bones." + key
		if humanoid && !humanoidBoneSet[key] {
			return p, poseInvalidAt(path, "须使用标准人形骨骼名")
		}
		if !humanoid {
			if _, ok := poseNode(key); !ok {
				return p, poseInvalidAt(path, "须使用 node:0 至 node:999999 的节点键")
			}
			if b.Position != nil || b.Rotation == nil {
				return p, poseInvalidAt(path, "非人形骨骼只支持旋转")
			}
		}
		if err := validateBonePose(key, BonePose(b)); err != nil {
			return p, poseInvalidAt(path, "%v", err)
		}
		if b.Rotation != nil {
			b.Rotation = canonicalAssetRotation(b.Rotation)
		}
		if b.Position != nil {
			b.Position = roundAll(b.Position, posePositionScale)
		}
		normalized[key] = b
	}
	p.Bones = normalized
	source, err := normalizePoseSource(p.Source)
	if err != nil {
		return p, err
	}
	p.Source = source
	raw, err := json.Marshal(p)
	if err != nil {
		return p, err
	}
	if len(raw) > creativecontent.MaxPosePayloadBytes {
		return p, poseInvalidAt("pose", "姿态载荷不能超过 64 KiB")
	}
	return p, nil
}

// Canonical quaternions must survive a read and resubmit without a version
// change. Rounding can move a unit quaternion enough to shift a component
// one step again. Each projection moves the rounded point closer to the
// unit sphere until another projection rounds back to the same point.
func canonicalAssetRotation(q []float64) []float64 {
	q = canonicalQuaternion(q)
	for {
		next := canonicalQuaternion(q)
		if slices.Equal(q, next) {
			return q
		}
		q = next
	}
}

func normalizePoseSource(source *creativecontent.PoseSource) (*creativecontent.PoseSource, error) {
	if source == nil {
		return nil, nil
	}
	out := *source
	for _, field := range []struct {
		name  string
		value *string
	}{
		{"document_id", &out.DocumentID}, {"shot_id", &out.ShotID}, {"object_id", &out.ObjectID},
		{"model_revision_id", &out.ModelRevisionID}, {"builtin_model_id", &out.BuiltinModelID},
	} {
		if len(*field.value) > 80 {
			return nil, poseInvalidAt("pose.source."+field.name, "来源标识不能超过 80 字节")
		}
		*field.value = cleanPoseSourceText(*field.value)
	}
	if utf8.RuneCountInString(out.ModelName) > 120 {
		return nil, poseInvalidAt("pose.source.model_name", "模型名称不能超过 120 个字符")
	}
	out.ModelName = cleanPoseSourceText(out.ModelName)
	if out.Frame != nil && (*out.Frame < 0 || *out.Frame > 100000) {
		return nil, poseInvalidAt("pose.source.frame", "帧号须在 0 至 100000 之间")
	}
	if out.Revision != nil && *out.Revision < 1 {
		return nil, poseInvalidAt("pose.source.revision", "来源修订号须为正整数")
	}
	return &out, nil
}

func cleanPoseSourceText(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, s))
}

func samePosePayload(a, b creativecontent.PosePayload) bool {
	return a.RigKind == b.RigKind && samePoseValue(a.SkeletonFingerprint, b.SkeletonFingerprint) &&
		samePoseValue(a.LegLengthM, b.LegLengthM) &&
		maps.EqualFunc(a.Bones, b.Bones, func(a, b creativecontent.PoseBone) bool {
			return slices.Equal(a.Rotation, b.Rotation) && slices.Equal(a.Position, b.Position)
		})
}

func samePoseValue[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

type SavePoseInput struct {
	Pose              creativecontent.PosePayload  `json:"pose"`
	ThumbnailUploadID string                       `json:"thumbnail_upload_id"`
	Target            creativelibrary.ImportTarget `json:"target"`
}

type SavePoseRevisionInput struct {
	AssetID           string                      `json:"asset_id"`
	ExpectedRevision  creativeops.Revision        `json:"expected_revision"`
	Pose              creativecontent.PosePayload `json:"pose"`
	ThumbnailUploadID *string                     `json:"thumbnail_upload_id,omitempty"`
}

// decodePoseCommand also checks for explicit nulls, which Go's scalar and
// slice decoding can otherwise turn into omitted fields or zero components.
func decodePoseCommand(raw json.RawMessage, input any, pose *creativecontent.PosePayload) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return creativeops.ErrValidation
	}
	poseRaw := fields["pose"]
	if len(poseRaw) > creativecontent.MaxPosePayloadBytes {
		return poseInvalidAt("pose", "姿态载荷不能超过 64 KiB")
	}
	var value any
	if len(poseRaw) == 0 || json.Unmarshal(poseRaw, &value) != nil {
		return poseInvalidAt("pose", "须提供完整姿态")
	}
	if path := poseNullField("pose", value); path != "" {
		return poseInvalidAt(path, "字段不能为 null")
	}
	if string(fields["thumbnail_upload_id"]) == "null" {
		return poseInvalidAt("thumbnail_upload_id", "上传标识不能为 null")
	}
	if err := creativeops.Decode(raw, input); err != nil {
		return err
	}
	var err error
	*pose, err = ValidateNormalizePoseAsset(*pose)
	return err
}

func poseNullField(path string, value any) string {
	switch v := value.(type) {
	case nil:
		return path
	case map[string]any:
		for _, key := range slices.Sorted(maps.Keys(v)) {
			if field := poseNullField(path+"."+key, v[key]); field != "" {
				return field
			}
		}
	case []any:
		for _, item := range v {
			if field := poseNullField(path, item); field != "" {
				return field
			}
		}
	}
	return ""
}

// SavePoseToLibrary creates a new asset and consumes its staged thumbnail.
func SavePoseToLibrary(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	var in SavePoseInput
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: "library.create_pose", Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			if err := decodePoseCommand(raw, &in, &in.Pose); err != nil {
				return err
			}
			if strings.TrimSpace(in.ThumbnailUploadID) == "" {
				return poseInvalidAt("thumbnail_upload_id", "须提供缩略图上传标识")
			}
			if err := creativelibrary.ValidateImportTarget(in.Target); err != nil {
				return poseInvalidAt("target", "资产标题、描述或归类不合法")
			}
			return nil
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
			revision, err := creativelibrary.LockLibraryInTx(ctx, tx)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			staged, thumb, err := lockPoseThumbnail(ctx, tx, in.ThumbnailUploadID)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			var result creativelibrary.AssetResult
			if err := writePose(ctx, tx, in.Pose, "", thumb, func(r creativecontent.Revision) error {
				result, err = creativelibrary.CreateFromPoseRevisionInTx(ctx, tx, r, in.Target, revision)
				if errors.Is(err, creativeops.ErrValidation) {
					return poseInvalidAt("target", "资产标题、描述或归类不合法")
				}
				return err
			}); err != nil {
				return creativeops.Outcome{}, err
			}
			if err := creativestaging.ConsumeForAsset(ctx, tx, staged, result.ID); err != nil {
				return creativeops.Outcome{}, err
			}
			return poseOutcome(201, result)
		},
	}, command)
}

// SavePoseRevision replaces the core pose, optionally with a new thumbnail.
func SavePoseRevision(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	var in SavePoseRevisionInput
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: "library.save_pose_revision", Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			if err := decodePoseCommand(raw, &in, &in.Pose); err != nil {
				return err
			}
			if in.AssetID == "" || in.ExpectedRevision < 1 {
				return poseInvalidAt("expected_revision", "须提供目标资产和当前修订号")
			}
			if in.ThumbnailUploadID != nil && strings.TrimSpace(*in.ThumbnailUploadID) == "" {
				return poseInvalidAt("thumbnail_upload_id", "上传标识不能为空")
			}
			return nil
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
			result, err := savePoseRevisionInTx(ctx, tx, in)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			return poseOutcome(200, result)
		},
	}, command)
}

func poseOutcome(status int, result creativelibrary.AssetResult) (creativeops.Outcome, error) {
	// The shared result omits false for legacy asset endpoints; both pose APIs
	// always serialize reused explicitly.
	body, err := json.Marshal(struct {
		creativelibrary.AssetResult
		Reused bool `json:"reused"`
	}{AssetResult: result, Reused: result.Reused})
	if err != nil {
		return creativeops.Outcome{}, err
	}
	return creativeops.Outcome{
		HTTPStatus: status, Response: body, ResultKind: "asset", ResultID: &result.ID, ResultRevision: &result.Revision,
	}, nil
}

func savePoseRevisionInTx(ctx context.Context, tx store.TxAccountScope, in SavePoseRevisionInput) (creativelibrary.AssetResult, error) {
	libraryRevision, err := creativelibrary.LockLibraryInTx(ctx, tx)
	if err != nil {
		return creativelibrary.AssetResult{}, err
	}
	a, err := creativelibrary.LockPoseAssetForRevisionInTx(ctx, tx, in.AssetID, in.ExpectedRevision)
	if err != nil {
		return creativelibrary.AssetResult{}, err
	}
	current, err := creativecontent.RequireUsable(ctx, tx, a.ContentRevisionID, "display")
	if err != nil {
		return creativelibrary.AssetResult{}, err
	}
	if current.Kind != a.Kind || current.ContentID != a.ContentID || current.Payload.Pose == nil {
		return creativelibrary.AssetResult{}, creativecontent.ErrMissingRoot
	}
	if in.ThumbnailUploadID == nil && samePosePayload(*current.Payload.Pose, in.Pose) {
		return creativelibrary.AssetResult{
			ID: a.ID, Revision: a.Revision, ContentRevisionID: a.ContentRevisionID, LibraryRevision: libraryRevision,
			Title: a.Title, Description: a.Description, TagMapping: map[string]string{}, Reused: true,
			TagsCreated: []creativelibrary.TagFact{}, TagsReused: []creativelibrary.TagFact{},
		}, nil
	}

	var staged creativestaging.Staged
	var thumb creativecontent.MediaObject
	if in.ThumbnailUploadID != nil {
		staged, thumb, err = lockPoseThumbnail(ctx, tx, *in.ThumbnailUploadID)
		if err != nil {
			return creativelibrary.AssetResult{}, err
		}
	} else {
		var ok bool
		thumb, ok = mediaObject(current, "thumbnail")
		if !ok || !creativecontent.IsPoseThumbnail(thumb) {
			return creativelibrary.AssetResult{}, creativecontent.ErrMissingRoot
		}
	}
	var result creativelibrary.AssetResult
	if err := writePose(ctx, tx, in.Pose, a.ContentID, thumb, func(r creativecontent.Revision) error {
		result, err = creativelibrary.UpdatePoseRevisionInTx(ctx, tx, a, r, libraryRevision)
		return err
	}); err != nil {
		return creativelibrary.AssetResult{}, err
	}
	if in.ThumbnailUploadID != nil {
		return result, creativestaging.ConsumeForAssetRevision(ctx, tx, staged, a.ID, int64(result.Revision))
	}
	return result, nil
}

func lockPoseThumbnail(ctx context.Context, tx store.TxAccountScope, id string) (creativestaging.Staged, creativecontent.MediaObject, error) {
	staged, r, err := lockStaged(ctx, tx, id, "image")
	if errors.Is(err, creativeops.ErrValidation) {
		return staged, creativecontent.MediaObject{}, poseInvalidAt("thumbnail_upload_id", "缩略图须为经过验证的 256 × 256 PNG 图片")
	}
	if err != nil {
		return staged, creativecontent.MediaObject{}, err
	}
	thumb, ok := original(r)
	if !ok || !creativecontent.IsPoseThumbnail(thumb) {
		return staged, creativecontent.MediaObject{}, poseInvalidAt("thumbnail_upload_id", "缩略图须为经过验证的 256 × 256 PNG 图片")
	}
	return staged, thumb, nil
}

func writePose(ctx context.Context, tx store.TxAccountScope, p creativecontent.PosePayload, baseContentID string, thumb creativecontent.MediaObject, retain func(creativecontent.Revision) error) error {
	draft := creativecontent.Draft{Kind: creativecontent.PoseKind, Payload: creativecontent.Payload{Pose: &p}}
	_, err := creativecontent.WritePoseAndRetain(ctx, tx, draft, baseContentID, []creativecontent.ObjectBinding{{Role: "thumbnail", BlobID: thumb.BlobID}}, retain)
	return err
}

func poseInvalidAt(path, format string, args ...any) error {
	return &creativeops.FieldError{
		Err:     creativeops.ErrValidation,
		Op:      -1,
		Path:    path,
		Message: fmt.Sprintf(format, args...),
	}
}
