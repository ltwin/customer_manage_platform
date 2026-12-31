package creativescene

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	maxSolvePoseClamped    = 64
	maxSolvePoseIK         = 4
	maxClampReasonRunes    = 256
	worldDepsTol           = 1e-5
	ikReachedTolM          = 0.01
	poleHintMinVecLengthSq = 1e-12
)

// semanticBoneAxes defines the 25 non-finger core bones accepted by
// pose_character@1's joints parameter and each bone's valid anatomical axes
// (patterns: 人形关节语义与手势映射).
var semanticBoneAxes = map[string][]string{
	"hips":          {"pitch", "yaw", "roll"},
	"spine":         {"pitch", "yaw", "roll"},
	"chest":         {"pitch", "yaw", "roll"},
	"upperChest":    {"pitch", "yaw", "roll"},
	"neck":          {"pitch", "yaw", "roll"},
	"head":          {"pitch", "yaw", "roll"},
	"leftEye":       {"pitch", "yaw"},
	"rightEye":      {"pitch", "yaw"},
	"jaw":           {"open"},
	"leftShoulder":  {"shrug", "protract"},
	"rightShoulder": {"shrug", "protract"},
	"leftUpperArm":  {"raise", "abduct", "twist"},
	"rightUpperArm": {"raise", "abduct", "twist"},
	"leftLowerArm":  {"bend", "twist"},
	"rightLowerArm": {"bend", "twist"},
	"leftHand":      {"flex", "deviate", "roll"},
	"rightHand":     {"flex", "deviate", "roll"},
	"leftUpperLeg":  {"raise", "abduct", "twist"},
	"rightUpperLeg": {"raise", "abduct", "twist"},
	"leftLowerLeg":  {"bend"},
	"rightLowerLeg": {"bend"},
	"leftFoot":      {"pitch", "yaw", "roll"},
	"rightFoot":     {"pitch", "yaw", "roll"},
	"leftToes":      {"pitch"},
	"rightToes":     {"pitch"},
}

var (
	solvePoseParts     = []string{"all", "torso", "head", "upper", "lower", "left_arm", "right_arm", "left_hand", "right_hand", "legs"}
	handPosePresets    = []string{"relax", "open", "fist", "grip", "point", "pinch"}
	handFingerNames    = []string{"thumb", "index", "middle", "ring", "little"}
	ikEndNames         = []string{"leftHand", "rightHand", "leftFoot", "rightFoot"}
	poleHintDirections = []string{"out", "in", "back", "forward", "up", "down"}
	landmarkNames      = []string{"hips", "head", "leftHand", "rightHand", "leftFoot", "rightFoot"}
)

// SemanticBoneAxes returns the valid semantic axis names for a 25-core bone.
func SemanticBoneAxes(bone string) ([]string, bool) {
	axes, ok := semanticBoneAxes[bone]
	if !ok {
		return nil, false
	}
	return slices.Clone(axes), true
}

// SolvePoseBase selects Stage 1's base pose before semantic adjustments.
type SolvePoseBase struct {
	Mode              string   `json:"mode"`
	BuiltinID         string   `json:"builtin_id,omitempty"`
	ContentRevisionID string   `json:"content_revision_id,omitempty"`
	Blend             *float64 `json:"blend,omitempty"`
	Mirror            bool     `json:"mirror,omitempty"`
	Parts             []string `json:"parts,omitempty"`
	ResetUnlisted     bool     `json:"reset_unlisted,omitempty"`
}

// FingerPoseSpec overrides one finger's curl/spread in a hand pose.
type FingerPoseSpec struct {
	Curl   *float64 `json:"curl,omitempty"`
	Spread *float64 `json:"spread,omitempty"`
}

// HandPoseSpec specifies unilateral finger posing via preset and/or per-finger overrides.
type HandPoseSpec struct {
	Preset   string                    `json:"preset,omitempty"`
	Strength *float64                  `json:"strength,omitempty"`
	Fingers  map[string]FingerPoseSpec `json:"fingers,omitempty"`
}

// HeadLookAtSpec aims the character's neck and head at a world point or object/anchor.
type HeadLookAtSpec struct {
	Position []float64 `json:"position,omitempty"`
	ObjectID string    `json:"object_id,omitempty"`
	Anchor   string    `json:"anchor,omitempty"`
	OffsetM  []float64 `json:"offset_m,omitempty"`
}

// PoleHint is an IK bend-plane hint: either a character-space direction enum
// ("out"|"in"|"back"|"forward"|"up"|"down") or a non-zero world vector [x, y, z].
type PoleHint struct {
	Direction string
	Vector    []float64
}

func (h PoleHint) MarshalJSON() ([]byte, error) {
	if err := h.validate(); err != nil {
		return nil, err
	}
	if h.Direction != "" {
		return json.Marshal(h.Direction)
	}
	return json.Marshal(h.Vector)
}

func (h *PoleHint) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return invalid("pole_hint 不能为 null")
	}
	if trimmed[0] == '"' {
		var dir string
		if err := json.Unmarshal(trimmed, &dir); err != nil {
			return invalid("pole_hint 格式不正确")
		}
		if !slices.Contains(poleHintDirections, dir) {
			return invalid("pole_hint 须为 out、in、back、forward、up、down 或非零世界向量 [x, y, z]")
		}
		*h = PoleHint{Direction: dir}
		return nil
	}
	if trimmed[0] == '[' {
		var items []json.RawMessage
		if err := json.Unmarshal(trimmed, &items); err != nil || len(items) != 3 {
			return invalid("pole_hint 向量须为 3 个有限数值 [x, y, z]")
		}
		vec := make([]float64, 3)
		for i, raw := range items {
			if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
				return invalid("pole_hint 向量元素不能为 null")
			}
			if err := json.Unmarshal(raw, &vec[i]); err != nil || !finite(vec[i]) {
				return invalid("pole_hint 向量须为 3 个有限数值 [x, y, z]")
			}
		}
		if vec[0]*vec[0]+vec[1]*vec[1]+vec[2]*vec[2] <= poleHintMinVecLengthSq {
			return invalid("pole_hint 向量不能为零向量")
		}
		*h = PoleHint{Vector: vec}
		return nil
	}
	return invalid("pole_hint 须为 out、in、back、forward、up、down 或非零世界向量 [x, y, z]")
}

func (h PoleHint) validate() error {
	hasDir := h.Direction != ""
	hasVec := len(h.Vector) > 0
	if hasDir == hasVec {
		return invalid("pole_hint 须为方向枚举或非零世界向量 [x, y, z] 之一")
	}
	if hasDir {
		if !slices.Contains(poleHintDirections, h.Direction) {
			return invalid("pole_hint 须为 out、in、back、forward、up、down 或非零世界向量 [x, y, z]")
		}
		return nil
	}
	if len(h.Vector) != 3 || !allFinite(h.Vector) {
		return invalid("pole_hint 向量须为 3 个有限数值 [x, y, z]")
	}
	if h.Vector[0]*h.Vector[0]+h.Vector[1]*h.Vector[1]+h.Vector[2]*h.Vector[2] <= poleHintMinVecLengthSq {
		return invalid("pole_hint 向量不能为零向量")
	}
	return nil
}

// IKTargetSpec specifies one two-bone limb IK target.
type IKTargetSpec struct {
	End      string    `json:"end"`
	Position []float64 `json:"position,omitempty"`
	ObjectID string    `json:"object_id,omitempty"`
	Anchor   string    `json:"anchor,omitempty"`
	OffsetM  []float64 `json:"offset_m,omitempty"`
	PoleHint *PoleHint `json:"pole_hint,omitempty"`
}

// ResolvedPoseAsset carries the server-authorized humanoid pose data embedded
// directly into a solve_pose job request so the page host needs no extra auth.
type ResolvedPoseAsset struct {
	Bones      map[string]creativecontent.PoseBone `json:"bones"`
	LegLengthM *float64                            `json:"leg_length_m,omitempty"`
}

// SolvePoseWorldTarget freezes one referenced target's world transform and optional
// model anchor so completion detects parent-group movement or anchor changes.
type SolvePoseWorldTarget struct {
	ObjectID               string      `json:"object_id"`
	World                  [16]float64 `json:"world"`
	ModelContentRevisionID string      `json:"model_content_revision_id,omitempty"`
	ModelBuiltin           string      `json:"model_builtin,omitempty"`
	AnchorID               string      `json:"anchor_id,omitempty"`
	AnchorLocalM           *[3]float64 `json:"anchor_local_m,omitempty"`
}

// SolvePoseWorldDeps freezes world-space dependencies for head_look_at or ik jobs.
type SolvePoseWorldDeps struct {
	CharacterWorld [16]float64            `json:"character_world"`
	Targets        []SolvePoseWorldTarget `json:"targets,omitempty"`
}

// SolvePoseRequest is a solve_pose job's request stored in creative_scene_jobs.request.
type SolvePoseRequest struct {
	ObjectID            string                           `json:"object_id"`
	Frame               *int                             `json:"frame,omitempty"`
	PreserveFrames      []int                            `json:"preserve_frames,omitempty"`
	FrozenSceneRevision int64                            `json:"frozen_scene_revision"`
	Expected            map[string]*creativeops.Revision `json:"expected"`
	WorldDeps           *SolvePoseWorldDeps              `json:"world_deps,omitempty"`
	BasePose            SolvePoseBase                    `json:"base_pose"`
	ResolvedAsset       *ResolvedPoseAsset               `json:"resolved_asset,omitempty"`
	JointMode           string                           `json:"joint_mode"`
	Joints              map[string]map[string]float64    `json:"joints,omitempty"`
	HipsPosition        []float64                        `json:"hips_position,omitempty"`
	LeftHandPose        *HandPoseSpec                    `json:"left_hand_pose,omitempty"`
	RightHandPose       *HandPoseSpec                    `json:"right_hand_pose,omitempty"`
	HeadLookAt          *HeadLookAtSpec                  `json:"head_look_at,omitempty"`
	IK                  []IKTargetSpec                   `json:"ik,omitempty"`
}

// PoseClampInfo reports one anatomical ROM clamp performed by the solver.
type PoseClampInfo struct {
	Bone         string  `json:"bone"`
	Axis         string  `json:"axis"`
	RequestedDeg float64 `json:"requested_deg"`
	AppliedDeg   float64 `json:"applied_deg"`
	Reason       string  `json:"reason"`
}

// PoseIKResult reports one limb IK solve outcome in world metres.
type PoseIKResult struct {
	End           string     `json:"end"`
	TargetWorldM  [3]float64 `json:"target_world_m"`
	ReachedWorldM [3]float64 `json:"reached_world_m"`
	ResidualM     float64    `json:"residual_m"`
	Reached       bool       `json:"reached"`
}

// HeadLookAtResult reports the post-FK head gaze alignment diagnostics.
type HeadLookAtResult struct {
	TargetWorldM  [3]float64 `json:"target_world_m"`
	YawErrorDeg   float64    `json:"yaw_error_deg"`
	PitchErrorDeg float64    `json:"pitch_error_deg"`
	Clamped       bool       `json:"clamped"`
	Reached       *bool      `json:"reached,omitempty"`
}

// SolvePoseOutput is what the page host submits in complete.payload.solve_pose.
type SolvePoseOutput struct {
	SceneRevision    creativeops.Revision  `json:"scene_revision"`
	Pose             map[string]*BonePose  `json:"pose"`
	Clamped          []PoseClampInfo       `json:"clamped,omitempty"`
	IKResults        []PoseIKResult        `json:"ik_results,omitempty"`
	HeadLookAtResult *HeadLookAtResult     `json:"head_look_at_result,omitempty"`
	Landmarks        map[string][3]float64 `json:"landmarks,omitempty"`
}

// SolvePoseResult is persisted in creative_scene_jobs.result on success and
// projected by creativeagent's sceneToolResult.
type SolvePoseResult struct {
	WrittenRevision  *creativeops.Revision `json:"written_revision,omitempty"`
	Unchanged        bool                  `json:"unchanged,omitempty"`
	ObjectID         string                `json:"object_id"`
	Frame            *int                  `json:"frame,omitempty"`
	AppliedBones     []string              `json:"applied_bones"`
	Clamped          []PoseClampInfo       `json:"clamped,omitempty"`
	IKResults        []PoseIKResult        `json:"ik_results,omitempty"`
	HeadLookAtResult *HeadLookAtResult     `json:"head_look_at_result,omitempty"`
	Landmarks        map[string][3]float64 `json:"landmarks,omitempty"`
}

// SolvePoseInput is pose_character@1's input to enqueue a solve_pose client job.
type SolvePoseInput struct {
	DocumentID     string
	RunID          string
	ToolCallID     string
	ObjectID       string
	BasedOn        int64
	Frame          *int
	PreserveFrames []int
	BasePose       *SolvePoseBase
	// ResolvedAsset supplies an authenticated personal humanoid pose asset when
	// BasePose.Mode == "asset" and BasePose.ContentRevisionID != "". Built-in
	// poses (BasePose.BuiltinID != "") are resolved automatically when nil.
	ResolvedAsset *ResolvedPoseAsset
	JointMode     string
	Joints        map[string]map[string]float64
	HipsPosition  []float64
	LeftHandPose  *HandPoseSpec
	RightHandPose *HandPoseSpec
	HeadLookAt    *HeadLookAtSpec
	IK            []IKTargetSpec
}

// ValidateSolvePoseInput checks argument shapes independent of database state.
// Personal pose assets referenced by content_revision_id need not be resolved yet.
func ValidateSolvePoseInput(in SolvePoseInput) error {
	_, err := normalizeSolvePoseInput(in, true)
	return err
}

func normalizeSolvePoseInput(in SolvePoseInput, allowUnresolvedPersonalAsset bool) (SolvePoseRequest, error) {
	if in.DocumentID == "" || in.RunID == "" || in.ToolCallID == "" {
		return SolvePoseRequest{}, creativeops.ErrValidation
	}
	if in.ObjectID == "" {
		return SolvePoseRequest{}, invalid("缺少目标角色 object_id")
	}
	if in.BasedOn == 0 {
		return SolvePoseRequest{}, invalid("缺少有效的 based_on_revision：先用 read_scene 读取这个场景，再传回它的 revision")
	}
	if in.Frame != nil && (*in.Frame < 0 || *in.Frame > maxFrame) {
		return SolvePoseRequest{}, invalid("frame 须在 0…%d 之间", maxFrame)
	}
	if len(in.PreserveFrames) > 0 && in.Frame == nil {
		return SolvePoseRequest{}, invalid("preserve_frames 只能与 frame 一起使用")
	}
	if len(in.PreserveFrames) > maxMarkers {
		return SolvePoseRequest{}, invalid("preserve_frames 最多 %d 项", maxMarkers)
	}
	var preserveFrames []int
	if in.Frame != nil && len(in.PreserveFrames) > 0 {
		seen := make(map[int]bool, len(in.PreserveFrames))
		for _, pf := range in.PreserveFrames {
			if pf < 0 || pf > maxFrame {
				return SolvePoseRequest{}, invalid("preserve_frames 帧号须在 0…%d 之间", maxFrame)
			}
			if pf == *in.Frame || seen[pf] {
				continue
			}
			seen[pf] = true
			preserveFrames = append(preserveFrames, pf)
		}
		slices.Sort(preserveFrames)
	}

	basePose, resolvedAsset, err := normalizeSolvePoseBase(in.BasePose, in.ResolvedAsset, allowUnresolvedPersonalAsset)
	if err != nil {
		return SolvePoseRequest{}, err
	}

	jointMode := in.JointMode
	if jointMode == "" {
		jointMode = "set"
	}
	if jointMode != "set" && jointMode != "add" {
		return SolvePoseRequest{}, invalid("joint_mode 须为 set 或 add")
	}

	if err := validateSemanticJoints(in.Joints); err != nil {
		return SolvePoseRequest{}, err
	}
	if in.HipsPosition != nil {
		if len(in.HipsPosition) != 3 || !allFinite(in.HipsPosition) {
			return SolvePoseRequest{}, invalid("hips_position 须为 3 个有限数值 [x, y, z]")
		}
		for _, v := range in.HipsPosition {
			if math.Abs(v) > maxPoseOffsetM {
				return SolvePoseRequest{}, invalid("hips_position 每轴须在 ±%d m 以内", maxPoseOffsetM)
			}
		}
	}

	leftHand, err := normalizeHandPose("left_hand_pose", in.LeftHandPose)
	if err != nil {
		return SolvePoseRequest{}, err
	}
	rightHand, err := normalizeHandPose("right_hand_pose", in.RightHandPose)
	if err != nil {
		return SolvePoseRequest{}, err
	}

	if in.HeadLookAt != nil {
		if err := validateHeadLookAt(in.HeadLookAt, in.ObjectID); err != nil {
			return SolvePoseRequest{}, err
		}
	}
	if err := validateIKTargets(in.IK); err != nil {
		return SolvePoseRequest{}, err
	}

	// Must have at least one effective posing operation.
	if basePose.Mode == "keep" &&
		len(in.Joints) == 0 &&
		in.HipsPosition == nil &&
		leftHand == nil &&
		rightHand == nil &&
		in.HeadLookAt == nil &&
		len(in.IK) == 0 {
		return SolvePoseRequest{}, invalid("至少提供一项姿态改动（base_pose 非 keep、joints、hips_position、手势、head_look_at 或 ik）")
	}

	req := SolvePoseRequest{
		ObjectID:       in.ObjectID,
		Frame:          cloneIntPtr(in.Frame),
		PreserveFrames: preserveFrames,
		Expected:       map[string]*creativeops.Revision{},
		BasePose:       basePose,
		ResolvedAsset:  resolvedAsset,
		JointMode:      jointMode,
		Joints:         cloneJoints(in.Joints),
		HipsPosition:   slices.Clone(in.HipsPosition),
		LeftHandPose:   leftHand,
		RightHandPose:  rightHand,
		HeadLookAt:     cloneHeadLookAt(in.HeadLookAt),
		IK:             cloneIKTargets(in.IK),
	}
	return req, nil
}

func normalizeSolvePoseBase(in *SolvePoseBase, provided *ResolvedPoseAsset, allowUnresolvedPersonal bool) (SolvePoseBase, *ResolvedPoseAsset, error) {
	if in == nil {
		if provided != nil {
			return SolvePoseBase{}, nil, invalid("非 asset 模式不能附带 resolved_asset")
		}
		return SolvePoseBase{Mode: "keep"}, nil, nil
	}
	mode := in.Mode
	if mode != "keep" && mode != "reset" && mode != "asset" {
		return SolvePoseBase{}, nil, invalid("base_pose.mode 须为 keep、reset 或 asset")
	}
	if mode != "asset" {
		if in.BuiltinID != "" || in.ContentRevisionID != "" || in.Blend != nil || in.Mirror || in.Parts != nil || in.ResetUnlisted || provided != nil {
			return SolvePoseBase{}, nil, invalid("base_pose.mode 为 %s 时不能传 builtin_id、content_revision_id、blend、mirror、parts 或 reset_unlisted", mode)
		}
		return SolvePoseBase{Mode: mode}, nil, nil
	}
	if (in.BuiltinID == "") == (in.ContentRevisionID == "") {
		return SolvePoseBase{}, nil, invalid("base_pose.mode 为 asset 时，builtin_id 与 content_revision_id 须二选一")
	}
	blend := 1.0
	if in.Blend != nil {
		if !finite(*in.Blend) || *in.Blend < 0 || *in.Blend > 1 {
			return SolvePoseBase{}, nil, invalid("base_pose.blend 须在 0 到 1 之间")
		}
		blend = *in.Blend
	}
	var parts []string
	if in.Parts == nil {
		parts = []string{"all"}
	} else {
		if len(in.Parts) == 0 {
			return SolvePoseBase{}, nil, invalid("base_pose.parts 不能为空数组")
		}
		seen := make(map[string]bool, len(in.Parts))
		for _, p := range in.Parts {
			if !slices.Contains(solvePoseParts, p) {
				return SolvePoseBase{}, nil, invalid("base_pose.parts 包含未知部位 %q", p)
			}
			if !seen[p] {
				seen[p] = true
				parts = append(parts, p)
			}
		}
	}

	var resolved *ResolvedPoseAsset
	switch {
	case in.BuiltinID != "":
		facts, ok := BuiltinPoseByID(in.BuiltinID)
		if !ok {
			return SolvePoseBase{}, nil, invalid("未知的内置姿态 %q；可用内置姿态：%s", in.BuiltinID, strings.Join(BuiltinPoseIDs(), "、"))
		}
		resolved = &ResolvedPoseAsset{Bones: facts.Bones, LegLengthM: facts.LegLengthM}
	case provided != nil:
		norm, err := ValidateNormalizePoseAsset(creativecontent.PosePayload{
			RigKind:    rigHumanoid,
			LegLengthM: provided.LegLengthM,
			Bones:      provided.Bones,
		})
		if err != nil {
			return SolvePoseBase{}, nil, err
		}
		resolved = &ResolvedPoseAsset{Bones: norm.Bones, LegLengthM: norm.LegLengthM}
	case !allowUnresolvedPersonal:
		return SolvePoseBase{}, nil, invalid("引用个人姿态资产 %s 时缺少已鉴权的姿态内容", in.ContentRevisionID)
	}

	out := SolvePoseBase{
		Mode:              mode,
		BuiltinID:         in.BuiltinID,
		ContentRevisionID: in.ContentRevisionID,
		Blend:             &blend,
		Mirror:            in.Mirror,
		Parts:             parts,
		ResetUnlisted:     in.ResetUnlisted,
	}
	return out, resolved, nil
}

func validateSemanticJoints(joints map[string]map[string]float64) error {
	for _, bone := range slices.Sorted(maps.Keys(joints)) {
		allowedAxes, ok := semanticBoneAxes[bone]
		if !ok {
			return invalid("joints 包含不支持的骨骼 %q：仅支持 25 根核心标准骨骼，手指请用 left_hand_pose / right_hand_pose", bone)
		}
		axes := joints[bone]
		if len(axes) == 0 {
			return invalid("joints.%s 至少填写一个角度轴（可用轴：%s）", bone, strings.Join(allowedAxes, "、"))
		}
		for _, axis := range slices.Sorted(maps.Keys(axes)) {
			if !slices.Contains(allowedAxes, axis) {
				return invalid("joints.%s 包含未知轴 %q（可用轴：%s）", bone, axis, strings.Join(allowedAxes, "、"))
			}
			if !finite(axes[axis]) {
				return invalid("joints.%s.%s 须为有限数值", bone, axis)
			}
		}
	}
	return nil
}

func normalizeHandPose(field string, in *HandPoseSpec) (*HandPoseSpec, error) {
	if in == nil {
		return nil, nil
	}
	if in.Preset == "" && len(in.Fingers) == 0 {
		return nil, invalid("%s 的 preset 与 fingers 至少填写一项", field)
	}
	if in.Preset != "" && !slices.Contains(handPosePresets, in.Preset) {
		return nil, invalid("%s.preset 须为 %s 之一", field, strings.Join(handPosePresets, "、"))
	}
	out := &HandPoseSpec{Preset: in.Preset}
	if in.Strength != nil {
		if !finite(*in.Strength) || *in.Strength < 0 || *in.Strength > 1 {
			return nil, invalid("%s.strength 须在 0 到 1 之间", field)
		}
		s := *in.Strength
		out.Strength = &s
	} else if in.Preset != "" {
		one := 1.0
		out.Strength = &one
	}
	if len(in.Fingers) > 0 {
		out.Fingers = make(map[string]FingerPoseSpec, len(in.Fingers))
		for _, finger := range slices.Sorted(maps.Keys(in.Fingers)) {
			if !slices.Contains(handFingerNames, finger) {
				return nil, invalid("%s.fingers 包含未知手指 %q（须为 thumb、index、middle、ring 或 little）", field, finger)
			}
			spec := in.Fingers[finger]
			if spec.Curl == nil && spec.Spread == nil {
				return nil, invalid("%s.fingers.%s 至少填写 curl 或 spread", field, finger)
			}
			var cloned FingerPoseSpec
			if spec.Curl != nil {
				if !finite(*spec.Curl) || *spec.Curl < 0 || *spec.Curl > 1 {
					return nil, invalid("%s.fingers.%s.curl 须在 0 到 1 之间", field, finger)
				}
				c := *spec.Curl
				cloned.Curl = &c
			}
			if spec.Spread != nil {
				if !finite(*spec.Spread) || *spec.Spread < -1 || *spec.Spread > 1 {
					return nil, invalid("%s.fingers.%s.spread 须在 -1 到 1 之间", field, finger)
				}
				s := *spec.Spread
				cloned.Spread = &s
			}
			out.Fingers[finger] = cloned
		}
	}
	return out, nil
}

func validateHeadLookAt(spec *HeadLookAtSpec, selfObjectID string) error {
	hasPos := len(spec.Position) > 0 || spec.Position != nil
	hasObj := spec.ObjectID != ""
	if hasPos == hasObj {
		return invalid("head_look_at 的 position 与 object_id 须二选一")
	}
	if hasPos {
		if len(spec.Position) != 3 || !allFinite(spec.Position) {
			return invalid("head_look_at.position 须为 3 个有限数值 [x, y, z]")
		}
		for _, v := range spec.Position {
			if !in(v, -maxPositionM, maxPositionM) {
				return invalid("head_look_at.position 每轴须在 ±%d m 以内", maxPositionM)
			}
		}
	}
	if hasObj && spec.ObjectID == selfObjectID {
		return invalid("head_look_at.object_id 不能指向角色自身")
	}
	if spec.Anchor != "" && !hasObj {
		return invalid("head_look_at.anchor 只能与 object_id 一起使用")
	}
	if spec.OffsetM != nil {
		if len(spec.OffsetM) != 3 || !allFinite(spec.OffsetM) {
			return invalid("head_look_at.offset_m 须为 3 个有限数值 [x, y, z]")
		}
		for _, v := range spec.OffsetM {
			if !in(v, -maxPositionM, maxPositionM) {
				return invalid("head_look_at.offset_m 每轴须在 ±%d m 以内", maxPositionM)
			}
		}
	}
	return nil
}

func validateIKTargets(targets []IKTargetSpec) error {
	if len(targets) > maxSolvePoseIK {
		return invalid("ik 最多 %d 项", maxSolvePoseIK)
	}
	seen := make(map[string]bool, len(targets))
	for i, t := range targets {
		if !slices.Contains(ikEndNames, t.End) {
			return invalid("ik[%d].end 须为 leftHand、rightHand、leftFoot 或 rightFoot", i)
		}
		if seen[t.End] {
			return invalid("ik 的末端 %s 重复", t.End)
		}
		seen[t.End] = true
		hasPos := len(t.Position) > 0 || t.Position != nil
		hasObj := t.ObjectID != ""
		if hasPos == hasObj {
			return invalid("ik[%d] 的 position 与 object_id 须二选一", i)
		}
		if hasPos {
			if len(t.Position) != 3 || !allFinite(t.Position) {
				return invalid("ik[%d].position 须为 3 个有限数值 [x, y, z]", i)
			}
			for _, v := range t.Position {
				if !in(v, -maxPositionM, maxPositionM) {
					return invalid("ik[%d].position 每轴须在 ±%d m 以内", i, maxPositionM)
				}
			}
		}
		if t.Anchor != "" && !hasObj {
			return invalid("ik[%d].anchor 只能与 object_id 一起使用", i)
		}
		if t.OffsetM != nil {
			if len(t.OffsetM) != 3 || !allFinite(t.OffsetM) {
				return invalid("ik[%d].offset_m 须为 3 个有限数值 [x, y, z]", i)
			}
			for _, v := range t.OffsetM {
				if !in(v, -maxPositionM, maxPositionM) {
					return invalid("ik[%d].offset_m 每轴须在 ±%d m 以内", i, maxPositionM)
				}
			}
		}
		if t.PoleHint != nil {
			if err := t.PoleHint.validate(); err != nil {
				return invalid("ik[%d].pole_hint：%v", i, err)
			}
		}
	}
	return nil
}

// CreateSolvePoseJobInTx validates pose_character@1 arguments against the scene
// under a document lock, checks baseline and world-space dependencies for
// conflicts, freezes expected/world_deps/frozen_scene_revision, and queues a
// solve_pose client job. Replayed tool calls return the existing job.
func CreateSolvePoseJobInTx(ctx context.Context, tx store.TxAccountScope, in SolvePoseInput) (Job, *WriteConflict, error) {
	if existing, err := ReadRunJob(ctx, tx, in.RunID, in.ToolCallID); err == nil {
		return existing, nil, nil
	} else if !errors.Is(err, creativedocument.ErrNotFound) {
		return Job{}, nil, err
	}

	req, err := normalizeSolvePoseInput(in, false)
	if err != nil {
		return Job{}, nil, err
	}

	cur, err := creativedocument.LockCurrentInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return Job{}, nil, err
	}
	if cur.Document.TrashedAt != nil {
		return Job{}, nil, creativedocument.ErrTrashed
	}
	if in.BasedOn < 1 || in.BasedOn > cur.Revision {
		return Job{}, nil, invalid("based_on_revision 须在 1 到当前修订 %d 之间", cur.Revision)
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return Job{}, nil, err
	}
	others, err := othersSince(ctx, tx, cur.Document.ID, in.BasedOn, in.RunID)
	if err != nil {
		return Job{}, nil, err
	}
	idx := indexObjects(scene.Objects)

	// Collect all account model revision IDs needed for the target character and
	// any anchored target objects in one batch.
	targetRefs := collectWorldTargetRefs(req.HeadLookAt, req.IK)
	modelIDs := collectNeededModelRevs(scene, idx, in.ObjectID, targetRefs)
	models, err := placedModelsInTx(ctx, tx, modelIDs)
	if err != nil {
		return Job{}, nil, err
	}

	// Lazy-load the baseline snapshot at in.BasedOn only when another writer
	// modified the scene after in.BasedOn, so concurrent deletion or anchor
	// removal turns into a structured WriteConflict rather than a validation error.
	var (
		baseLoaded bool
		baseScene  Scene
		baseIdx    map[string]int
	)
	loadBaseScene := func() error {
		if baseLoaded {
			return nil
		}
		baseSnap, err := creativedocument.ReadAtInTx(ctx, tx, in.DocumentID, TypeKey, in.BasedOn)
		if err != nil {
			return err
		}
		baseScene, err = decodeScene(baseSnap.Content.Payload)
		if err != nil {
			return err
		}
		baseIdx = indexObjects(baseScene.Objects)
		extraModelIDs := collectNeededModelRevs(baseScene, baseIdx, in.ObjectID, targetRefs)
		var missingIDs []string
		for _, id := range extraModelIDs {
			if _, ok := models[id]; !ok {
				missingIDs = append(missingIDs, id)
			}
		}
		if len(missingIDs) > 0 {
			extraModels, err := placedModelsInTx(ctx, tx, missingIDs)
			if err != nil {
				return err
			}
			maps.Copy(models, extraModels)
		}
		baseLoaded = true
		return nil
	}
	hasOthersChanges := in.BasedOn < cur.Revision && (others.whole != nil || len(others.units) > 0)

	var conflictUnits []string
	addConflictUnit := func(u string) {
		if !slices.Contains(conflictUnits, u) {
			conflictUnits = append(conflictUnits, u)
		}
	}

	// Validate target character exists and is a usable humanoid model; if it was
	// concurrently deleted or swapped away by another writer after in.BasedOn,
	// report structured WriteConflict instead of validation_failed.
	charObj, charRig, charErr := validateTargetCharacterInScene(scene, idx, models, in.ObjectID)
	if charErr != nil {
		if hasOthersChanges {
			if err := loadBaseScene(); err != nil {
				return Job{}, nil, err
			}
			if _, _, baseCharErr := validateTargetCharacterInScene(baseScene, baseIdx, models, in.ObjectID); baseCharErr == nil {
				if _, ok := idx[in.ObjectID]; !ok {
					if _, hit := others.by(placementUnit(in.ObjectID)); hit {
						addConflictUnit(placementUnit(in.ObjectID))
					} else if _, hit := others.by(contentUnit(in.ObjectID)); hit {
						addConflictUnit(contentUnit(in.ObjectID))
					}
				} else if _, hit := others.by(contentUnit(in.ObjectID)); hit {
					addConflictUnit(contentUnit(in.ObjectID))
				}
			}
		}
		if len(conflictUnits) > 0 {
			c, err := describeConflict(ctx, tx, cur, in.BasedOn, in.RunID, conflictUnits, others)
			if err != nil {
				return Job{}, nil, err
			}
			return Job{}, &c, nil
		}
		return Job{}, nil, charErr
	}

	// Validate all referenced target objects and anchors exist in current scene;
	// if a target object or anchor existed in baseSnap and another writer
	// removed/changed it after in.BasedOn, report structured WriteConflict.
	for _, ref := range targetRefs {
		targetErr := validateWorldTargetInScene(scene, idx, models, ref)
		if targetErr == nil {
			continue
		}
		if hasOthersChanges {
			if err := loadBaseScene(); err != nil {
				return Job{}, nil, err
			}
			if validateWorldTargetInScene(baseScene, baseIdx, models, ref) == nil {
				_, existsInCur := idx[ref.objectID]
				added := false
				if !existsInCur {
					if _, hit := others.by(placementUnit(ref.objectID)); hit {
						addConflictUnit(placementUnit(ref.objectID))
						added = true
					} else {
						for _, id := range objectChainIDs(ref.objectID, baseScene, scene) {
							if _, hit := others.by(placementUnit(id)); hit {
								addConflictUnit(placementUnit(id))
								added = true
							}
						}
					}
					if !added {
						if _, hit := others.by(contentUnit(ref.objectID)); hit {
							addConflictUnit(contentUnit(ref.objectID))
							added = true
						}
					}
				} else if _, hit := others.by(contentUnit(ref.objectID)); hit {
					addConflictUnit(contentUnit(ref.objectID))
					added = true
				}
				if added {
					continue
				}
			}
		}
		return Job{}, nil, targetErr
	}

	charContent := contentUnit(charObj.ID)
	if _, hit := others.by(charContent); hit {
		addConflictUnit(charContent)
	}
	if len(conflictUnits) > 0 {
		c, err := describeConflict(ctx, tx, cur, in.BasedOn, in.RunID, conflictUnits, others)
		if err != nil {
			return Job{}, nil, err
		}
		return Job{}, &c, nil
	}

	// Compute current world dependencies when head_look_at or ik is present.
	var curWorldDeps *SolvePoseWorldDeps
	hasWorldDeps := req.HeadLookAt != nil || len(req.IK) > 0
	if hasWorldDeps {
		curWorldDeps, err = computeWorldDeps(scene, req.Frame, charObj.ID, targetRefs, models)
		if err != nil {
			return Job{}, nil, err
		}
	}

	// Baseline conflict check: world-space deps drift by others.
	if hasWorldDeps && hasOthersChanges {
		if err := loadBaseScene(); err != nil {
			return Job{}, nil, err
		}
		drifted := detectWorldDepsDriftByOthers(baseScene, scene, req.Frame, charObj.ID, curWorldDeps, models, others)
		for _, u := range drifted {
			addConflictUnit(u)
		}
	}
	if len(conflictUnits) > 0 {
		c, err := describeConflict(ctx, tx, cur, in.BasedOn, in.RunID, conflictUnits, others)
		if err != nil {
			return Job{}, nil, err
		}
		return Job{}, &c, nil
	}

	// When writing base pose (frame omitted), refuse if any targeted bone field
	// already has a keyframe channel on this character.
	if req.Frame == nil && len(charObj.Animation) > 0 {
		if keyed := existingKeyedPoseChannels(enqueueTouchedPoseChannels(req, charObj, charRig), charObj.Animation); len(keyed) > 0 {
			return Job{}, nil, invalid("骨骼字段 %s 已有关键帧通道，请传 frame 参数修改指定帧，或先用 edit_scene 清除对应通道", strings.Join(keyed, "、"))
		}
	}

	req.FrozenSceneRevision = cur.Revision
	req.Expected[charContent] = currentRev(cur.UnitRevs, charContent)
	req.WorldDeps = curWorldDeps

	job, err := CreateJob(ctx, tx, NewJob{
		DocumentID:        in.DocumentID,
		EvaluatedRevision: cur.Revision,
		Kind:              KindSolvePose,
		Request:           req,
		RunID:             in.RunID,
		ToolCallID:        in.ToolCallID,
	})
	return job, nil, err
}

func validateTargetCharacterInScene(scene Scene, idx map[string]int, models map[string]placedModel, objectID string) (Object, *Rig, error) {
	charIdx, ok := idx[objectID]
	if !ok {
		return Object{}, nil, invalid("目标物件 %s 不存在", objectID)
	}
	charObj := scene.Objects[charIdx]
	if charObj.Kind != KindModelInstance || charObj.Model == nil {
		return Object{}, nil, invalid("物件 %s 不是模型实例，pose_character 只支持标准人形角色模型", objectID)
	}
	charManifest, charRig, charUsable := resolveModelInfo(charObj, models)
	if !charUsable {
		return Object{}, nil, invalid("目标角色物件 %s 的模型当前不可用", objectID)
	}
	if charManifest == nil || charManifest.Skeleton == nil || charRig == nil || len(charRig.Humanoid) == 0 {
		return Object{}, nil, invalid("物件 %s 不是标准人形模型（无标准人形骨骼映射）：非人形骨架请用 edit_scene 的 pose（node:<节点下标>）调整姿态", objectID)
	}
	return charObj, charRig, nil
}

func validateWorldTargetInScene(scene Scene, idx map[string]int, models map[string]placedModel, ref worldTargetRef) error {
	ti, ok := idx[ref.objectID]
	if !ok {
		return invalid("目标物件 %s 不存在", ref.objectID)
	}
	if ref.anchorID == "" {
		return nil
	}
	to := scene.Objects[ti]
	if to.Kind != KindModelInstance || to.Model == nil {
		return invalid("目标物件 %s 不是模型实例，没有挂点 %s", ref.objectID, ref.anchorID)
	}
	tm, _, usable := resolveModelInfo(to, models)
	if !usable || tm == nil {
		return invalid("目标物件 %s 的模型不可用，无法读取挂点 %s", ref.objectID, ref.anchorID)
	}
	if _, found := findAnchor(tm, ref.anchorID); !found {
		if len(tm.Anchors) == 0 {
			return invalid("目标物件 %s 的模型没有定义任何挂点（请求了 %s）", ref.objectID, ref.anchorID)
		}
		avail := make([]string, len(tm.Anchors))
		for i, a := range tm.Anchors {
			avail[i] = a.ID
		}
		sort.Strings(avail)
		return invalid("目标物件 %s 没有挂点 %q（可用挂点：%s）", ref.objectID, ref.anchorID, strings.Join(avail, "、"))
	}
	return nil
}

// ---------------------------------------------------------------------------
// Complete validation & transactional commit
// ---------------------------------------------------------------------------

// validateSolvePoseJSON checks the raw JSON of payload.solve_pose before typed
// decoding to catch explicit nulls and malformed fixed-length coordinate arrays
// that Go's encoding/json would otherwise coerce into zeros.
func validateSolvePoseJSON(raw json.RawMessage) error {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return invalid("solve_pose 不能为 null")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return invalid("solve_pose 须为 JSON 对象")
	}
	for _, key := range []string{"scene_revision", "clamped", "ik_results", "head_look_at_result", "landmarks"} {
		if v, ok := fields[key]; ok && isJSONNull(v) {
			return invalid("solve_pose.%s 不能为 null", key)
		}
	}
	poseRaw, hasPose := fields["pose"]
	if !hasPose || isJSONNull(poseRaw) {
		return invalid("solve_pose.pose 必填且不能为 null")
	}
	var poseMap map[string]json.RawMessage
	if err := json.Unmarshal(poseRaw, &poseMap); err != nil {
		return invalid("solve_pose.pose 须为 JSON 对象")
	}
	for _, bone := range slices.Sorted(maps.Keys(poseMap)) {
		bRaw := poseMap[bone]
		if isJSONNull(bRaw) {
			continue // null resets bone to rest
		}
		var bf map[string]json.RawMessage
		if err := json.Unmarshal(bRaw, &bf); err != nil {
			return invalid("solve_pose.pose.%s 须为对象或 null", bone)
		}
		for _, f := range []string{"rotation", "position"} {
			v, ok := bf[f]
			if !ok {
				continue
			}
			if isJSONNull(v) {
				return invalid("solve_pose.pose.%s.%s 不能为 null", bone, f)
			}
			var elems []json.RawMessage
			if err := json.Unmarshal(v, &elems); err != nil {
				return invalid("solve_pose.pose.%s.%s 须为数值数组", bone, f)
			}
			for _, el := range elems {
				if isJSONNull(el) {
					return invalid("solve_pose.pose.%s.%s 不能包含 null", bone, f)
				}
			}
		}
	}
	if clampedRaw, ok := fields["clamped"]; ok {
		var items []json.RawMessage
		if err := json.Unmarshal(clampedRaw, &items); err != nil {
			return invalid("solve_pose.clamped 须为数组")
		}
		for i, item := range items {
			if isJSONNull(item) {
				return invalid("solve_pose.clamped[%d] 不能为 null", i)
			}
			var cf map[string]json.RawMessage
			if err := json.Unmarshal(item, &cf); err != nil {
				return invalid("solve_pose.clamped[%d] 须为对象", i)
			}
			for _, k := range []string{"bone", "axis", "requested_deg", "applied_deg", "reason"} {
				v, exists := cf[k]
				if !exists || isJSONNull(v) {
					return invalid("solve_pose.clamped[%d].%s 必填且不能为 null", i, k)
				}
			}
		}
	}
	if ikRaw, ok := fields["ik_results"]; ok {
		var items []json.RawMessage
		if err := json.Unmarshal(ikRaw, &items); err != nil {
			return invalid("solve_pose.ik_results 须为数组")
		}
		for i, item := range items {
			if isJSONNull(item) {
				return invalid("solve_pose.ik_results[%d] 不能为 null", i)
			}
			var rf map[string]json.RawMessage
			if err := json.Unmarshal(item, &rf); err != nil {
				return invalid("solve_pose.ik_results[%d] 须为对象", i)
			}
			for _, k := range []string{"end", "residual_m", "reached"} {
				v, exists := rf[k]
				if !exists || isJSONNull(v) {
					return invalid("solve_pose.ik_results[%d].%s 必填且不能为 null", i, k)
				}
			}
			for _, k := range []string{"target_world_m", "reached_world_m"} {
				v, exists := rf[k]
				if !exists {
					return invalid("solve_pose.ik_results[%d].%s 必填", i, k)
				}
				if err := checkJSONVec3(v, fmt.Sprintf("solve_pose.ik_results[%d].%s", i, k)); err != nil {
					return err
				}
			}
		}
	}
	if hlaRaw, ok := fields["head_look_at_result"]; ok {
		var hf map[string]json.RawMessage
		if err := json.Unmarshal(hlaRaw, &hf); err != nil {
			return invalid("solve_pose.head_look_at_result 须为对象")
		}
		if v, exists := hf["target_world_m"]; !exists {
			return invalid("solve_pose.head_look_at_result.target_world_m 必填")
		} else if err := checkJSONVec3(v, "solve_pose.head_look_at_result.target_world_m"); err != nil {
			return err
		}
		for _, k := range []string{"yaw_error_deg", "pitch_error_deg", "clamped"} {
			v, exists := hf[k]
			if !exists || isJSONNull(v) {
				return invalid("solve_pose.head_look_at_result.%s 必填且不能为 null", k)
			}
		}
		if v, exists := hf["reached"]; exists && isJSONNull(v) {
			return invalid("solve_pose.head_look_at_result.reached 不能为 null")
		}
	}
	if lmRaw, ok := fields["landmarks"]; ok {
		var lm map[string]json.RawMessage
		if err := json.Unmarshal(lmRaw, &lm); err != nil {
			return invalid("solve_pose.landmarks 须为对象")
		}
		for _, k := range slices.Sorted(maps.Keys(lm)) {
			if err := checkJSONVec3(lm[k], "solve_pose.landmarks."+k); err != nil {
				return err
			}
		}
	}
	return nil
}

func isJSONNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

func checkJSONVec3(raw json.RawMessage, at string) error {
	if isJSONNull(raw) {
		return invalid("%s 不能为 null", at)
	}
	var elems []json.RawMessage
	if err := json.Unmarshal(raw, &elems); err != nil || len(elems) != 3 {
		return invalid("%s 须为 3 个有限数值 [x, y, z]", at)
	}
	for _, el := range elems {
		if isJSONNull(el) {
			return invalid("%s 不能包含 null", at)
		}
		var n float64
		if err := json.Unmarshal(el, &n); err != nil || !finite(n) {
			return invalid("%s 须为 3 个有限数值 [x, y, z]", at)
		}
	}
	return nil
}

func (o SolvePoseOutput) validate() error {
	if o.SceneRevision < 1 {
		return invalid("solve_pose 缺少有效的 scene_revision")
	}
	if o.Pose == nil {
		return invalid("solve_pose 缺少 pose")
	}
	if len(o.Pose) > maxPoseKeys {
		return invalid("solve_pose.pose 不能超过 %d 根骨骼", maxPoseKeys)
	}
	for _, key := range slices.Sorted(maps.Keys(o.Pose)) {
		if !humanoidBoneSet[key] {
			return invalid("solve_pose.pose.%s 须为标准人形骨骼名（禁止 node:<节点下标> 或未知骨骼）", key)
		}
		if bp := o.Pose[key]; bp != nil {
			if err := validateBonePose(key, *bp); err != nil {
				return invalid("solve_pose.pose.%s：%v", key, err)
			}
		}
	}
	if len(o.Clamped) > maxSolvePoseClamped {
		return invalid("solve_pose.clamped 最多 %d 项", maxSolvePoseClamped)
	}
	for i, c := range o.Clamped {
		if !humanoidBoneSet[c.Bone] {
			return invalid("solve_pose.clamped[%d].bone %q 不是标准人形骨骼名", i, c.Bone)
		}
		if strings.TrimSpace(c.Axis) == "" {
			return invalid("solve_pose.clamped[%d].axis 不能为空", i)
		}
		if !finite(c.RequestedDeg) || !finite(c.AppliedDeg) {
			return invalid("solve_pose.clamped[%d] 角度须为有限数值", i)
		}
		if strings.TrimSpace(c.Reason) == "" || utf8.RuneCountInString(c.Reason) > maxClampReasonRunes {
			return invalid("solve_pose.clamped[%d].reason 须为 1 到 %d 个字符", i, maxClampReasonRunes)
		}
	}
	if len(o.IKResults) > maxSolvePoseIK {
		return invalid("solve_pose.ik_results 最多 %d 项", maxSolvePoseIK)
	}
	seenEnd := make(map[string]bool, len(o.IKResults))
	for i, r := range o.IKResults {
		if !slices.Contains(ikEndNames, r.End) {
			return invalid("solve_pose.ik_results[%d].end %q 不合法", i, r.End)
		}
		if seenEnd[r.End] {
			return invalid("solve_pose.ik_results 的末端 %s 重复", r.End)
		}
		seenEnd[r.End] = true
		if !allFinite3(r.TargetWorldM) || !allFinite3(r.ReachedWorldM) {
			return invalid("solve_pose.ik_results[%d] 坐标须为有限数值", i)
		}
		if !finite(r.ResidualM) || r.ResidualM < 0 {
			return invalid("solve_pose.ik_results[%d].residual_m 须为非负有限数值", i)
		}
		if wantReached := r.ResidualM <= ikReachedTolM; r.Reached != wantReached {
			return invalid("solve_pose.ik_results[%d].reached 与 residual_m（%.4f m）不一致", i, r.ResidualM)
		}
	}
	if o.HeadLookAtResult != nil {
		h := o.HeadLookAtResult
		if !allFinite3(h.TargetWorldM) || !finite(h.YawErrorDeg) || !finite(h.PitchErrorDeg) {
			return invalid("solve_pose.head_look_at_result 包含非有限数值")
		}
	}
	for _, k := range slices.Sorted(maps.Keys(o.Landmarks)) {
		if !slices.Contains(landmarkNames, k) {
			return invalid("solve_pose.landmarks 包含未知部位 %q", k)
		}
		if !allFinite3(o.Landmarks[k]) {
			return invalid("solve_pose.landmarks.%s 坐标须为有限数值", k)
		}
	}
	return nil
}

func allFinite3(v [3]float64) bool {
	return finite(v[0]) && finite(v[1]) && finite(v[2])
}

type boneFieldKey struct {
	bone  string
	field string // "rotation" or "position"
}

func validateSolvePoseAgainstRequest(req SolvePoseRequest, out SolvePoseOutput) error {
	// 1. Validate pose keys/fields against server-derived (bone, field) whitelist.
	allowed := allowedSolvePoseFields(req)
	for _, bone := range slices.Sorted(maps.Keys(out.Pose)) {
		if !humanoidBoneSet[bone] {
			return invalid("solve_pose.pose.%s 须为标准人形骨骼名", bone)
		}
		bp := out.Pose[bone]
		if bp == nil {
			if !allowed[boneFieldKey{bone, "rotation"}] {
				return invalid("骨骼 %s 的 rotation 不在本次请求的允许写入白名单内", bone)
			}
			if bone == hipsBone && !allowed[boneFieldKey{hipsBone, "position"}] {
				return invalid("本次请求未允许修改 hips.position，清零 hips.rotation 须写 {rotation:[0,0,0,1]} 而非 null")
			}
			continue
		}
		if bp.Rotation != nil && !allowed[boneFieldKey{bone, "rotation"}] {
			return invalid("骨骼 %s 的 rotation 不在本次请求的允许写入白名单内", bone)
		}
		if bp.Position != nil && (bone != hipsBone || !allowed[boneFieldKey{hipsBone, "position"}]) {
			return invalid("骨骼 %s 的 position 不在本次请求的允许写入白名单内", bone)
		}
	}

	// 2. Validate ik_results 1:1 with req.IK ends.
	if len(out.IKResults) != len(req.IK) {
		return invalid("solve_pose.ik_results 数量须与请求的 ik（%d 项）一致", len(req.IK))
	}
	reqEnds := make(map[string]bool, len(req.IK))
	for _, t := range req.IK {
		reqEnds[t.End] = true
	}
	for _, r := range out.IKResults {
		if !reqEnds[r.End] {
			return invalid("solve_pose.ik_results 包含未请求的末端 %s", r.End)
		}
	}

	// 3. Validate head_look_at_result presence matches req.HeadLookAt.
	if req.HeadLookAt != nil && out.HeadLookAtResult == nil {
		return invalid("请求含 head_look_at，solve_pose.head_look_at_result 必填")
	}
	if req.HeadLookAt == nil && out.HeadLookAtResult != nil {
		return invalid("请求未含 head_look_at，不能返回 head_look_at_result")
	}
	return nil
}

// allowedSolvePoseFields derives the exact (bone, field) write whitelist purely
// from req without touching any skeleton geometry.
func allowedSolvePoseFields(req SolvePoseRequest) map[boneFieldKey]bool {
	allowed := map[boneFieldKey]bool{}

	// Stage 1: base_pose
	switch req.BasePose.Mode {
	case "reset":
		for _, b := range humanoidBones {
			allowed[boneFieldKey{b, "rotation"}] = true
		}
		allowed[boneFieldKey{hipsBone, "position"}] = true
	case "asset":
		blend := 1.0
		if req.BasePose.Blend != nil {
			blend = *req.BasePose.Blend
		}
		parts := req.BasePose.Parts
		if len(parts) == 0 {
			parts = []string{"all"}
		}
		hitRot := map[string]bool{}
		hitHipsPos := false
		if req.ResolvedAsset != nil {
			for srcBone, bp := range req.ResolvedAsset.Bones {
				target := srcBone
				if req.BasePose.Mirror {
					target = mirrorHumanoidBone(srcBone)
				}
				if bp.Rotation != nil && boneInParts(target, parts) {
					hitRot[target] = true
				}
				if target == hipsBone && bp.Position != nil && hipsPositionInParts(parts) {
					hitHipsPos = true
				}
			}
		}
		if blend > 0 {
			for b := range hitRot {
				allowed[boneFieldKey{b, "rotation"}] = true
			}
			if hitHipsPos {
				allowed[boneFieldKey{hipsBone, "position"}] = true
			}
		}
		if req.BasePose.ResetUnlisted {
			for _, b := range humanoidBones {
				if !hitRot[b] {
					allowed[boneFieldKey{b, "rotation"}] = true
				}
			}
			if !hitHipsPos {
				allowed[boneFieldKey{hipsBone, "position"}] = true
			}
		}
	}

	// Stage 2: semantic joints, hips_position, unilateral hand poses
	for bone := range req.Joints {
		allowed[boneFieldKey{bone, "rotation"}] = true
	}
	if len(req.HipsPosition) == 3 {
		allowed[boneFieldKey{hipsBone, "position"}] = true
	}
	for _, b := range fingerBonesFor("left", req.LeftHandPose) {
		allowed[boneFieldKey{b, "rotation"}] = true
	}
	for _, b := range fingerBonesFor("right", req.RightHandPose) {
		allowed[boneFieldKey{b, "rotation"}] = true
	}

	// Stage 3: head_look_at
	if req.HeadLookAt != nil {
		allowed[boneFieldKey{"neck", "rotation"}] = true
		allowed[boneFieldKey{"head", "rotation"}] = true
	}

	// Stage 4: two-bone limb IK
	for _, t := range req.IK {
		for _, b := range ikLimbBones(t.End) {
			allowed[boneFieldKey{b, "rotation"}] = true
		}
	}
	return allowed
}

func completeSolvePose(ctx context.Context, tx store.TxAccountScope, job Job, out SolvePoseOutput) (JobResult, error) {
	var req SolvePoseRequest
	if err := json.Unmarshal(job.Request, &req); err != nil {
		return JobResult{}, err
	}
	if err := validateSolvePoseAgainstRequest(req, out); err != nil {
		return JobResult{}, err
	}

	cur, err := creativedocument.LockCurrentInTx(ctx, tx, job.DocumentID, TypeKey)
	if err != nil {
		if errors.Is(err, creativedocument.ErrNotFound) {
			return JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(err)}}, nil
		}
		return JobResult{}, err
	}
	if cur.Document.TrashedAt != nil {
		return JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(creativedocument.ErrTrashed)}}, nil
	}
	if int64(out.SceneRevision) < req.FrozenSceneRevision || int64(out.SceneRevision) > cur.Revision {
		return JobResult{}, invalid("scene_revision %d 须在冻结基线 %d 到当前修订 %d 之间", out.SceneRevision, req.FrozenSceneRevision, cur.Revision)
	}

	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return JobResult{}, err
	}

	var result JobResult
	var commitErr error
	err = tx.Savepoint(ctx, "scene_job_pose", func() error {
		// 1. Re-verify expected object:<id>:content unit and world_deps under scene lock
		//    (including intermediate snapshot out.SceneRevision to catch ABA races).
		conflicts, err := checkSolvePoseConflictsInTx(ctx, tx, job.DocumentID, req, cur, scene, int64(out.SceneRevision))
		if err != nil {
			return err
		}
		if len(conflicts) > 0 {
			result = JobResult{Failure: &JobFailure{
				Code:      "conflict",
				Message:   "提交修改期间，场景里你要改的内容已被他人更新，本次没有写入。",
				Conflicts: conflicts,
			}}
			return errRollbackSolvePose
		}

		// 2. Empty pose patch: succeed directly without checkPosePatch or advancing revision.
		if len(out.Pose) == 0 {
			result = JobResult{SolvePose: &SolvePoseResult{
				Unchanged:        true,
				ObjectID:         req.ObjectID,
				Frame:            cloneIntPtr(req.Frame),
				AppliedBones:     []string{},
				Clamped:          out.Clamped,
				IKResults:        out.IKResults,
				HeadLookAtResult: out.HeadLookAtResult,
				Landmarks:        out.Landmarks,
			}}
			return nil
		}

		idx := indexObjects(scene.Objects)
		charIdx, ok := idx[req.ObjectID]
		if !ok {
			result = JobResult{Failure: &JobFailure{Code: "invalid_result", Message: fmt.Sprintf("目标物件 %s 已不存在", req.ObjectID)}}
			return errRollbackSolvePose
		}
		charObj := scene.Objects[charIdx]

		// 3. When frame == nil, reject if any touched bone field already has a keyframe channel.
		patch := posePatch(out.Pose)
		if req.Frame == nil {
			touched := slices.Sorted(maps.Keys(poseChannels(patch)))
			if keyed := existingKeyedPoseChannels(touched, charObj.Animation); len(keyed) > 0 {
				result = JobResult{Failure: &JobFailure{
					Code:    "invalid_result",
					Message: fmt.Sprintf("骨骼字段 %s 已有关键帧通道，请传 frame 参数或先用 edit_scene 清除对应通道", strings.Join(keyed, "、")),
				}}
				return errRollbackSolvePose
			}
		}

		// 4. Build single update_objects command (base pose or frame-isolated animation channels).
		if err := checkPosePatch(patch, "pose"); err != nil {
			result = JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(err)}}
			return errRollbackSolvePose
		}

		var updateItem map[string]any
		var appliedBones []string
		if req.Frame == nil {
			updateItem = map[string]any{"object_id": req.ObjectID, "pose": patch}
			appliedBones = slices.Sorted(maps.Keys(out.Pose))
		} else {
			shown := EvaluateAt(scene, *req.Frame)
			shownChar := shown.Objects[indexObjects(shown.Objects)[req.ObjectID]]
			chValues := poseChannels(patch)
			var animPatch animationPatch
			boneSet := map[string]bool{}
			for _, path := range slices.Sorted(maps.Keys(chValues)) {
				spec := channelOf(path, charObj.Kind)
				if spec == nil {
					result = JobResult{Failure: &JobFailure{Code: "invalid_result", Message: fmt.Sprintf("物件 %s 的 %s 不能打关键帧", charObj.ID, path)}}
					return errRollbackSolvePose
				}
				before, err := baseValue(charObj, spec)
				if err != nil {
					result = JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(err)}}
					return errRollbackSolvePose
				}
				current, err := baseValue(shownChar, spec)
				if err != nil {
					result = JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(err)}}
					return errRollbackSolvePose
				}
				value := chValues[path]
				if jsonEqual(current, value) {
					continue
				}
				if err := validateFrameKey(spec, *req.Frame, value, func(k Key) error { return checkObjectKey(&charObj, spec, k) }); err != nil {
					result = JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(err)}}
					return errRollbackSolvePose
				}
				if err := animPatch.isolate(spec, charObj.Animation[path], before, value, *req.Frame, req.PreserveFrames); err != nil {
					result = JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(err)}}
					return errRollbackSolvePose
				}
				boneSet[spec.bone] = true
			}
			if len(animPatch.Set) == 0 {
				result = JobResult{SolvePose: &SolvePoseResult{
					Unchanged:        true,
					ObjectID:         req.ObjectID,
					Frame:            cloneIntPtr(req.Frame),
					AppliedBones:     []string{},
					Clamped:          out.Clamped,
					IKResults:        out.IKResults,
					HeadLookAtResult: out.HeadLookAtResult,
					Landmarks:        out.Landmarks,
				}}
				return nil
			}
			updateItem = map[string]any{"object_id": req.ObjectID, "animation": animPatch}
			appliedBones = slices.Sorted(maps.Keys(boneSet))
		}

		actor := creativedocument.Photographer
		if job.RunID != nil {
			actor = creativedocument.Actor{Kind: "agent", RunID: job.RunID}
		}
		charContent := contentUnit(req.ObjectID)
		expected := map[string]*creativeops.Revision{charContent: currentRev(cur.UnitRevs, charContent)}
		payload, err := json.Marshal(map[string]any{
			"document_id": job.DocumentID,
			"expected":    expected,
			"operations":  []any{map[string]any{"op": "update_objects", "updates": []any{updateItem}}},
		})
		if err != nil {
			return err
		}
		written, err := creativedocument.CommandInTx(ctx, tx, actor, payload)
		if err != nil {
			commitErr = err
			return errRollbackSolvePose
		}
		rev := creativeops.Revision(written.Revision)
		result = JobResult{SolvePose: &SolvePoseResult{
			WrittenRevision:  &rev,
			ObjectID:         req.ObjectID,
			Frame:            cloneIntPtr(req.Frame),
			AppliedBones:     appliedBones,
			Clamped:          out.Clamped,
			IKResults:        out.IKResults,
			HeadLookAtResult: out.HeadLookAtResult,
			Landmarks:        out.Landmarks,
		}}
		return nil
	})
	if errors.Is(err, errRollbackSolvePose) {
		if commitErr != nil {
			return failedSolvePoseWrite(commitErr)
		}
		return result, nil
	}
	if err != nil {
		return JobResult{}, err
	}
	return result, nil
}

// completeSolvePoseFailure handles host-reported solve_error on solve_pose jobs:
// if frozen expected units or world_deps drifted after enqueue (e.g. target object
// or anchor was concurrently deleted or swapped), upgrade the failure into a
// structured conflict so the assistant sees the new revision and changes_since.
func completeSolvePoseFailure(ctx context.Context, tx store.TxAccountScope, job Job, hostErr HostError) (JobResult, error) {
	var req SolvePoseRequest
	if err := json.Unmarshal(job.Request, &req); err != nil {
		return JobResult{}, err
	}
	cur, err := creativedocument.LockCurrentInTx(ctx, tx, job.DocumentID, TypeKey)
	if err != nil {
		if errors.Is(err, creativedocument.ErrNotFound) {
			return JobResult{Failure: &JobFailure{Code: hostErr.Code, Message: hostErr.Message}}, nil
		}
		return JobResult{}, err
	}
	if cur.Document.TrashedAt != nil {
		return JobResult{Failure: &JobFailure{Code: hostErr.Code, Message: hostErr.Message}}, nil
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return JobResult{}, err
	}
	conflicts, err := checkSolvePoseConflictsInTx(ctx, tx, job.DocumentID, req, cur, scene, 0)
	if err != nil {
		return JobResult{}, err
	}
	if len(conflicts) > 0 {
		return JobResult{Failure: &JobFailure{
			Code:      "conflict",
			Message:   "提交修改期间，场景里你要改的内容已被他人更新，本次没有写入。",
			Conflicts: conflicts,
		}}, nil
	}
	return JobResult{Failure: &JobFailure{Code: hostErr.Code, Message: hostErr.Message}}, nil
}

var errRollbackSolvePose = errors.New("rollback solve_pose savepoint")

func failedSolvePoseWrite(err error) (JobResult, error) {
	if c, ok := creativedocument.IsPublicConflict(err); ok {
		conflicts := make([]Conflict, 0, len(c.Conflicts))
		for _, u := range c.Conflicts {
			conflicts = append(conflicts, Conflict{Unit: u.Unit, Expected: u.ExpectedRev, Current: u.CurrentRev})
		}
		return JobResult{Failure: &JobFailure{
			Code:      "conflict",
			Message:   "提交修改期间，场景里你要改的内容已被他人更新，本次没有写入。",
			Conflicts: conflicts,
		}}, nil
	}
	for _, refused := range []error{creativeops.ErrValidation, creativedocument.ErrSizeLimit, ErrModelUnavailable, ErrImageUnavailable, ErrHDRIUnavailable, creativedocument.ErrTrashed, creativedocument.ErrNotFound} {
		if errors.Is(err, refused) {
			return JobResult{Failure: &JobFailure{Code: "invalid_result", Message: reasonOf(err)}}, nil
		}
	}
	return JobResult{}, err
}

// ---------------------------------------------------------------------------
// World-space dependency helpers & conflict detection
// ---------------------------------------------------------------------------

type worldTargetRef struct {
	objectID string
	anchorID string
}

func collectWorldTargetRefs(head *HeadLookAtSpec, ik []IKTargetSpec) []worldTargetRef {
	seen := map[worldTargetRef]bool{}
	var out []worldTargetRef
	add := func(objID, anchorID string) {
		if objID == "" {
			return
		}
		ref := worldTargetRef{objectID: objID, anchorID: anchorID}
		if !seen[ref] {
			seen[ref] = true
			out = append(out, ref)
		}
	}
	if head != nil {
		add(head.ObjectID, head.Anchor)
	}
	for _, t := range ik {
		add(t.ObjectID, t.Anchor)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].objectID != out[j].objectID {
			return out[i].objectID < out[j].objectID
		}
		return out[i].anchorID < out[j].anchorID
	})
	return out
}

func collectNeededModelRevs(scene Scene, idx map[string]int, charID string, refs []worldTargetRef) []string {
	var ids []string
	addObj := func(objID string) {
		i, ok := idx[objID]
		if !ok {
			return
		}
		o := scene.Objects[i]
		if o.Kind == KindModelInstance && o.Model != nil && o.Model.ContentRevisionID != "" && !slices.Contains(ids, o.Model.ContentRevisionID) {
			ids = append(ids, o.Model.ContentRevisionID)
		}
	}
	addObj(charID)
	for _, ref := range refs {
		if ref.anchorID != "" {
			addObj(ref.objectID)
		}
	}
	return ids
}

func resolveModelInfo(o Object, models map[string]placedModel) (*creativeglb.Manifest, *Rig, bool) {
	if o.Kind != KindModelInstance || o.Model == nil {
		return nil, nil, false
	}
	if o.Model.Builtin != "" {
		b, ok := builtinModels.byID[o.Model.Builtin]
		if !ok {
			return nil, nil, false
		}
		m := b.Manifest
		return &m, b.Rig, true
	}
	m, ok := models[o.Model.ContentRevisionID]
	if !ok || !m.usable {
		return nil, nil, false
	}
	man := m.payload.Manifest
	return &man, m.payload.Rig, true
}

func findAnchor(m *creativeglb.Manifest, anchorID string) (creativeglb.Anchor, bool) {
	if m == nil {
		return creativeglb.Anchor{}, false
	}
	for _, a := range m.Anchors {
		if a.ID == anchorID {
			return a, true
		}
	}
	return creativeglb.Anchor{}, false
}

func computeWorldDeps(scene Scene, frame *int, charID string, refs []worldTargetRef, models map[string]placedModel) (*SolvePoseWorldDeps, error) {
	shown := scene
	if frame != nil {
		shown = EvaluateAt(scene, *frame)
	}
	world := sceneWorld(shown.Objects)
	charW, ok := world.worldMatrix(charID)
	if !ok {
		return nil, invalid("无法计算目标角色 %s 的世界变换", charID)
	}
	idx := indexObjects(shown.Objects)
	deps := &SolvePoseWorldDeps{CharacterWorld: charW}
	for _, ref := range refs {
		tw, ok := world.worldMatrix(ref.objectID)
		if !ok {
			return nil, invalid("无法计算目标物件 %s 的世界变换", ref.objectID)
		}
		target := SolvePoseWorldTarget{ObjectID: ref.objectID, World: tw}
		if ref.anchorID != "" {
			o := shown.Objects[idx[ref.objectID]]
			m, _, usable := resolveModelInfo(o, models)
			if !usable {
				return nil, invalid("目标物件 %s 的模型不可用", ref.objectID)
			}
			a, found := findAnchor(m, ref.anchorID)
			if !found {
				return nil, invalid("目标物件 %s 缺少挂点 %s", ref.objectID, ref.anchorID)
			}
			pos := a.Position
			target.ModelContentRevisionID = o.Model.ContentRevisionID
			target.ModelBuiltin = o.Model.Builtin
			target.AnchorID = ref.anchorID
			target.AnchorLocalM = &pos
		}
		deps.Targets = append(deps.Targets, target)
	}
	return deps, nil
}

func mat4Drifted(a, b [16]float64) bool {
	for i := range a {
		if math.Abs(a[i]-b[i]) > worldDepsTol {
			return true
		}
	}
	return false
}

func vec3Drifted(a, b [3]float64) bool {
	for i := range a {
		if math.Abs(a[i]-b[i]) > worldDepsTol {
			return true
		}
	}
	return false
}

func objectChainIDs(objID string, scenes ...Scene) []string {
	var ids []string
	add := func(id string) {
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	add(objID)
	for _, s := range scenes {
		w := sceneWorld(s.Objects)
		if o, ok := w.objects[objID]; ok {
			if anc, ok := w.ancestors(objID, o.ParentID); ok {
				for _, a := range anc {
					add(a)
				}
			}
		}
	}
	return ids
}

func detectWorldDepsDriftByOthers(baseScene, curScene Scene, frame *int, charID string, curDeps *SolvePoseWorldDeps, models map[string]placedModel, others othersChanges) []string {
	baseShown := baseScene
	if frame != nil {
		baseShown = EvaluateAt(baseScene, *frame)
	}
	baseWorld := sceneWorld(baseShown.Objects)
	baseIdx := indexObjects(baseShown.Objects)
	var units []string
	addUnit := func(u string) {
		if !slices.Contains(units, u) {
			units = append(units, u)
		}
	}
	recordChainIfOthersTouched := func(objID string, includeContent bool) {
		var matched []string
		for _, id := range objectChainIDs(objID, baseScene, curScene) {
			u := placementUnit(id)
			if _, ok := others.by(u); ok {
				matched = append(matched, u)
			}
		}
		if includeContent {
			cu := contentUnit(objID)
			if _, ok := others.by(cu); ok {
				matched = append(matched, cu)
			}
		}
		for _, u := range matched {
			addUnit(u)
		}
	}

	if baseCharW, ok := baseWorld.worldMatrix(charID); !ok || mat4Drifted(baseCharW, curDeps.CharacterWorld) {
		recordChainIfOthersTouched(charID, false)
	}

	for _, t := range curDeps.Targets {
		worldChanged := false
		anchorChanged := false
		baseTW, ok := baseWorld.worldMatrix(t.ObjectID)
		if !ok || mat4Drifted(baseTW, t.World) {
			worldChanged = true
		}
		if t.AnchorID != "" {
			bi, exists := baseIdx[t.ObjectID]
			if !exists {
				anchorChanged = true
			} else {
				bo := baseShown.Objects[bi]
				bm, _, usable := resolveModelInfo(bo, models)
				if !usable || bo.Model == nil || bo.Model.ContentRevisionID != t.ModelContentRevisionID || bo.Model.Builtin != t.ModelBuiltin {
					anchorChanged = true
				} else if ba, found := findAnchor(bm, t.AnchorID); !found || t.AnchorLocalM == nil || vec3Drifted(ba.Position, *t.AnchorLocalM) {
					anchorChanged = true
				}
			}
		}
		if worldChanged || anchorChanged {
			recordChainIfOthersTouched(t.ObjectID, anchorChanged)
		}
	}
	return units
}

type driftedWorldEntity struct {
	objectID      string
	anchorDrifted bool
}

func findWorldDepsDrift(ctx context.Context, tx store.TxAccountScope, req SolvePoseRequest, scene Scene) ([]driftedWorldEntity, error) {
	shown := scene
	if req.Frame != nil {
		shown = EvaluateAt(scene, *req.Frame)
	}
	world := sceneWorld(shown.Objects)
	idx := indexObjects(shown.Objects)

	refs := make([]worldTargetRef, len(req.WorldDeps.Targets))
	for i, t := range req.WorldDeps.Targets {
		refs[i] = worldTargetRef{objectID: t.ObjectID, anchorID: t.AnchorID}
	}
	modelIDs := collectNeededModelRevs(scene, idx, req.ObjectID, refs)
	models, err := placedModelsInTx(ctx, tx, modelIDs)
	if err != nil {
		return nil, err
	}

	var drifted []driftedWorldEntity
	if charW, ok := world.worldMatrix(req.ObjectID); !ok || mat4Drifted(charW, req.WorldDeps.CharacterWorld) {
		drifted = append(drifted, driftedWorldEntity{objectID: req.ObjectID})
	}
	for _, t := range req.WorldDeps.Targets {
		wDrifted := false
		aDrifted := false
		if tw, ok := world.worldMatrix(t.ObjectID); !ok || mat4Drifted(tw, t.World) {
			wDrifted = true
		}
		if t.AnchorID != "" {
			ci, exists := idx[t.ObjectID]
			if !exists {
				aDrifted = true
			} else {
				co := shown.Objects[ci]
				cm, _, usable := resolveModelInfo(co, models)
				if !usable || co.Model == nil || co.Model.ContentRevisionID != t.ModelContentRevisionID || co.Model.Builtin != t.ModelBuiltin {
					aDrifted = true
				} else if ca, found := findAnchor(cm, t.AnchorID); !found || t.AnchorLocalM == nil || vec3Drifted(ca.Position, *t.AnchorLocalM) {
					aDrifted = true
				}
			}
		}
		if wDrifted || aDrifted {
			drifted = append(drifted, driftedWorldEntity{objectID: t.ObjectID, anchorDrifted: aDrifted})
		}
	}
	return drifted, nil
}

func mergeDriftedEntities(lists ...[]driftedWorldEntity) []driftedWorldEntity {
	var out []driftedWorldEntity
	index := map[string]int{}
	for _, list := range lists {
		for _, d := range list {
			if i, ok := index[d.objectID]; ok {
				out[i].anchorDrifted = out[i].anchorDrifted || d.anchorDrifted
				continue
			}
			index[d.objectID] = len(out)
			out = append(out, d)
		}
	}
	return out
}

func checkSolvePoseConflictsInTx(ctx context.Context, tx store.TxAccountScope, documentID string, req SolvePoseRequest, cur creativedocument.Current, curScene Scene, solvedRev int64) ([]Conflict, error) {
	var conflicts []Conflict
	seen := map[string]bool{}
	addConflict := func(unit string, expected, current *creativeops.Revision) {
		if seen[unit] {
			return
		}
		seen[unit] = true
		conflicts = append(conflicts, Conflict{Unit: unit, Expected: expected, Current: current})
	}

	// 1. Check frozen expected unit(s) (object:<id>:content).
	for _, unit := range slices.Sorted(maps.Keys(req.Expected)) {
		exp := req.Expected[unit]
		got := currentRev(cur.UnitRevs, unit)
		if !sameRevPtr(exp, got) {
			addConflict(unit, exp, got)
		}
	}

	// 2. Re-verify world_deps if present against curScene and, when the host solved
	//    on an intermediate revision (frozen < solvedRev < cur), against solvedRev
	//    as well to catch ABA world-space movement (A -> B -> A).
	if req.WorldDeps == nil {
		return conflicts, nil
	}
	curDrifted, err := findWorldDepsDrift(ctx, tx, req, curScene)
	if err != nil {
		return nil, err
	}
	var (
		solvedDrifted []driftedWorldEntity
		solvedScene   Scene
		solvedRevs    map[string]int64
		hasSolvedSnap bool
	)
	if solvedRev > 0 && solvedRev != req.FrozenSceneRevision && solvedRev != cur.Revision {
		solvedSnap, err := creativedocument.ReadAtInTx(ctx, tx, documentID, TypeKey, solvedRev)
		if err != nil {
			return nil, err
		}
		solvedScene, err = decodeScene(solvedSnap.Content.Payload)
		if err != nil {
			return nil, err
		}
		solvedRevs = solvedSnap.UnitRevs
		hasSolvedSnap = true
		solvedDrifted, err = findWorldDepsDrift(ctx, tx, req, solvedScene)
		if err != nil {
			return nil, err
		}
	}
	drifted := mergeDriftedEntities(curDrifted, solvedDrifted)
	if len(drifted) == 0 {
		return conflicts, nil
	}

	// Read frozen snapshot to pinpoint the exact unit(s) (e.g. a moved parent
	// group or deleted target) that changed since FrozenSceneRevision.
	var frozenScene Scene
	var frozenRevs map[string]int64
	if req.FrozenSceneRevision > 0 {
		if snap, err := creativedocument.ReadAtInTx(ctx, tx, documentID, TypeKey, req.FrozenSceneRevision); err == nil {
			frozenRevs = snap.UnitRevs
			frozenScene, _ = decodeScene(snap.Content.Payload)
		}
	}
	scenes := []Scene{frozenScene, curScene}
	if hasSolvedSnap {
		scenes = append(scenes, solvedScene)
	}
	unitChanged := func(u string) bool {
		exp, got := currentRev(frozenRevs, u), currentRev(cur.UnitRevs, u)
		if !sameRevPtr(exp, got) {
			return true
		}
		return hasSolvedSnap && !sameRevPtr(exp, currentRev(solvedRevs, u))
	}

	curIdx := indexObjects(curScene.Objects)
	for _, d := range drifted {
		addedAny := false
		_, existsInCur := curIdx[d.objectID]
		if !existsInCur {
			u := placementUnit(d.objectID)
			if unitChanged(u) {
				addConflict(u, currentRev(frozenRevs, u), currentRev(cur.UnitRevs, u))
				addedAny = true
			}
		}
		if !addedAny {
			for _, id := range objectChainIDs(d.objectID, scenes...) {
				u := placementUnit(id)
				if unitChanged(u) {
					addConflict(u, currentRev(frozenRevs, u), currentRev(cur.UnitRevs, u))
					addedAny = true
				}
			}
		}
		if d.anchorDrifted && existsInCur {
			cu := contentUnit(d.objectID)
			if unitChanged(cu) {
				addConflict(cu, currentRev(frozenRevs, cu), currentRev(cur.UnitRevs, cu))
				addedAny = true
			}
		}
		if !addedAny {
			fallback := placementUnit(d.objectID)
			if d.anchorDrifted && existsInCur {
				fallback = contentUnit(d.objectID)
			}
			addConflict(fallback, currentRev(frozenRevs, fallback), currentRev(cur.UnitRevs, fallback))
		}
	}
	return conflicts, nil
}

func sameRevPtr(a, b *creativeops.Revision) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// ---------------------------------------------------------------------------
// Bone/part mapping & enqueue-time channel helpers
// ---------------------------------------------------------------------------

func mirrorHumanoidBone(bone string) string {
	if rest, ok := strings.CutPrefix(bone, "left"); ok {
		return "right" + rest
	}
	if rest, ok := strings.CutPrefix(bone, "right"); ok {
		return "left" + rest
	}
	return bone
}

// hipsPositionInParts matches contracts.md L1652: hips.position belongs to
// torso, lower, and all (NOT upper).
func hipsPositionInParts(parts []string) bool {
	for _, p := range parts {
		if p == "all" || p == "torso" || p == "lower" {
			return true
		}
	}
	return false
}

func boneInPart(bone, part string) bool {
	switch part {
	case "all":
		return humanoidBoneSet[bone]
	case "torso":
		return bone == "hips" || bone == "spine" || bone == "chest" || bone == "upperChest"
	case "head":
		return bone == "neck" || bone == "head" || bone == "jaw" || bone == "leftEye" || bone == "rightEye"
	case "left_arm":
		return bone == "leftShoulder" || bone == "leftUpperArm" || bone == "leftLowerArm" || bone == "leftHand"
	case "right_arm":
		return bone == "rightShoulder" || bone == "rightUpperArm" || bone == "rightLowerArm" || bone == "rightHand"
	case "left_hand":
		return strings.HasPrefix(bone, "left") && isFingerBone(bone)
	case "right_hand":
		return strings.HasPrefix(bone, "right") && isFingerBone(bone)
	case "legs":
		switch bone {
		case "leftUpperLeg", "leftLowerLeg", "leftFoot", "leftToes",
			"rightUpperLeg", "rightLowerLeg", "rightFoot", "rightToes":
			return true
		}
		return false
	case "upper":
		return boneInPart(bone, "torso") || boneInPart(bone, "head") ||
			boneInPart(bone, "left_arm") || boneInPart(bone, "right_arm") ||
			boneInPart(bone, "left_hand") || boneInPart(bone, "right_hand")
	case "lower":
		return bone == "hips" || boneInPart(bone, "legs")
	}
	return false
}

func boneInParts(bone string, parts []string) bool {
	for _, p := range parts {
		if boneInPart(bone, p) {
			return true
		}
	}
	return false
}

func fingerBonesFor(side string, spec *HandPoseSpec) []string {
	if spec == nil {
		return nil
	}
	var out []string
	addFinger := func(finger string) {
		switch finger {
		case "thumb":
			out = append(out, side+"ThumbMetacarpal", side+"ThumbProximal", side+"ThumbDistal")
		case "index":
			out = append(out, side+"IndexProximal", side+"IndexIntermediate", side+"IndexDistal")
		case "middle":
			out = append(out, side+"MiddleProximal", side+"MiddleIntermediate", side+"MiddleDistal")
		case "ring":
			out = append(out, side+"RingProximal", side+"RingIntermediate", side+"RingDistal")
		case "little":
			out = append(out, side+"LittleProximal", side+"LittleIntermediate", side+"LittleDistal")
		}
	}
	if spec.Preset != "" {
		for _, f := range handFingerNames {
			addFinger(f)
		}
		return out
	}
	for _, f := range slices.Sorted(maps.Keys(spec.Fingers)) {
		addFinger(f)
	}
	return out
}

func ikLimbBones(end string) [2]string {
	switch end {
	case "leftHand":
		return [2]string{"leftUpperArm", "leftLowerArm"}
	case "rightHand":
		return [2]string{"rightUpperArm", "rightLowerArm"}
	case "leftFoot":
		return [2]string{"leftUpperLeg", "leftLowerLeg"}
	case "rightFoot":
		return [2]string{"rightUpperLeg", "rightLowerLeg"}
	}
	return [2]string{}
}

// enqueueTouchedPoseChannels lists the field-level pose.* channel paths that
// this request targets on charObj when writing base pose (frame == nil).
func enqueueTouchedPoseChannels(req SolvePoseRequest, charObj Object, charRig *Rig) []string {
	paths := map[string]bool{}
	mapped := func(bone string) bool {
		if charRig == nil {
			return false
		}
		_, ok := charRig.Humanoid[bone]
		return ok
	}

	switch req.BasePose.Mode {
	case "reset":
		for bone, bp := range charObj.Pose {
			if !humanoidBoneSet[bone] {
				continue
			}
			if bp.Rotation != nil {
				paths[posePrefix+bone+".rotation"] = true
			}
			if bone == hipsBone && bp.Position != nil {
				paths[posePrefix+hipsBone+".position"] = true
			}
		}
	case "asset":
		blend := 1.0
		if req.BasePose.Blend != nil {
			blend = *req.BasePose.Blend
		}
		parts := req.BasePose.Parts
		if len(parts) == 0 {
			parts = []string{"all"}
		}
		hitRot := map[string]bool{}
		hitHipsPos := false
		if req.ResolvedAsset != nil {
			for srcBone, bp := range req.ResolvedAsset.Bones {
				target := srcBone
				if req.BasePose.Mirror {
					target = mirrorHumanoidBone(srcBone)
				}
				if !mapped(target) {
					continue
				}
				if bp.Rotation != nil && boneInParts(target, parts) {
					hitRot[target] = true
				}
				if target == hipsBone && bp.Position != nil && hipsPositionInParts(parts) {
					hitHipsPos = true
				}
			}
		}
		if blend > 0 {
			for b := range hitRot {
				paths[posePrefix+b+".rotation"] = true
			}
			if hitHipsPos {
				paths[posePrefix+hipsBone+".position"] = true
			}
		}
		if req.BasePose.ResetUnlisted {
			for bone, bp := range charObj.Pose {
				if !humanoidBoneSet[bone] {
					continue
				}
				if bp.Rotation != nil && !hitRot[bone] {
					paths[posePrefix+bone+".rotation"] = true
				}
				if bone == hipsBone && bp.Position != nil && !hitHipsPos {
					paths[posePrefix+hipsBone+".position"] = true
				}
			}
		}
	}

	for bone := range req.Joints {
		if mapped(bone) {
			paths[posePrefix+bone+".rotation"] = true
		}
	}
	if len(req.HipsPosition) == 3 {
		paths[posePrefix+hipsBone+".position"] = true
	}
	for _, b := range fingerBonesFor("left", req.LeftHandPose) {
		if mapped(b) {
			paths[posePrefix+b+".rotation"] = true
		}
	}
	for _, b := range fingerBonesFor("right", req.RightHandPose) {
		if mapped(b) {
			paths[posePrefix+b+".rotation"] = true
		}
	}
	if req.HeadLookAt != nil {
		if mapped("neck") {
			paths[posePrefix+"neck.rotation"] = true
		}
		if mapped("head") {
			paths[posePrefix+"head.rotation"] = true
		}
	}
	for _, t := range req.IK {
		for _, b := range ikLimbBones(t.End) {
			if mapped(b) {
				paths[posePrefix+b+".rotation"] = true
			}
		}
	}
	return slices.Sorted(maps.Keys(paths))
}

func existingKeyedPoseChannels(paths []string, anim map[string]Channel) []string {
	var hits []string
	for _, p := range paths {
		if _, exists := anim[p]; exists {
			hits = append(hits, p)
		}
	}
	return hits
}

// ---------------------------------------------------------------------------
// Deep-copy helpers
// ---------------------------------------------------------------------------

func cloneIntPtr(p *int) *int {
	if p == nil {
		return nil
	}
	v := *p
	return &v
}

func cloneJoints(in map[string]map[string]float64) map[string]map[string]float64 {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]map[string]float64, len(in))
	for bone, axes := range in {
		out[bone] = maps.Clone(axes)
	}
	return out
}

func cloneHeadLookAt(in *HeadLookAtSpec) *HeadLookAtSpec {
	if in == nil {
		return nil
	}
	return &HeadLookAtSpec{
		Position: slices.Clone(in.Position),
		ObjectID: in.ObjectID,
		Anchor:   in.Anchor,
		OffsetM:  slices.Clone(in.OffsetM),
	}
}

func cloneIKTargets(in []IKTargetSpec) []IKTargetSpec {
	if len(in) == 0 {
		return nil
	}
	out := make([]IKTargetSpec, len(in))
	for i, t := range in {
		var ph *PoleHint
		if t.PoleHint != nil {
			ph = &PoleHint{Direction: t.PoleHint.Direction, Vector: slices.Clone(t.PoleHint.Vector)}
		}
		out[i] = IKTargetSpec{
			End:      t.End,
			Position: slices.Clone(t.Position),
			ObjectID: t.ObjectID,
			Anchor:   t.Anchor,
			OffsetM:  slices.Clone(t.OffsetM),
			PoleHint: ph,
		}
	}
	return out
}
