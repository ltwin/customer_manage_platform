package creativeagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/cloudwego/eino/schema"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativescene"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	poseMaxFrame          = 100000
	poseMaxPreserveFrames = 200
	poseMaxHipsOffsetM    = 100
	poseMaxIKTargets      = 4
)

var poseCoreBones = []string{
	"hips", "spine", "chest", "upperChest", "neck", "head", "leftEye", "rightEye", "jaw",
	"leftShoulder", "rightShoulder", "leftUpperArm", "rightUpperArm", "leftLowerArm", "rightLowerArm", "leftHand", "rightHand",
	"leftUpperLeg", "rightUpperLeg", "leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot", "leftToes", "rightToes",
}

var poseHandFingerNames = []string{"thumb", "index", "middle", "ring", "little"}

var posePartSet = map[string]bool{
	"all": true, "torso": true, "head": true, "upper": true, "lower": true,
	"left_arm": true, "right_arm": true, "left_hand": true, "right_hand": true, "legs": true,
}

var poseHandPresetSet = map[string]bool{
	"relax": true, "open": true, "fist": true, "grip": true, "point": true, "pinch": true,
}

var poseIKEndSet = map[string]bool{
	"leftHand": true, "rightHand": true, "leftFoot": true, "rightFoot": true,
}

type poseBaseArg struct {
	Mode              string   `json:"mode"`
	BuiltinID         string   `json:"builtin_id,omitempty"`
	ContentRevisionID string   `json:"content_revision_id,omitempty"`
	Blend             *float64 `json:"blend,omitempty"`
	Mirror            *bool    `json:"mirror,omitempty"`
	Parts             []string `json:"parts,omitempty"`
	ResetUnlisted     *bool    `json:"reset_unlisted,omitempty"`
}

type poseFingerArg struct {
	Curl   *float64 `json:"curl,omitempty"`
	Spread *float64 `json:"spread,omitempty"`
}

type poseFingersArg struct {
	Thumb  *poseFingerArg `json:"thumb,omitempty"`
	Index  *poseFingerArg `json:"index,omitempty"`
	Middle *poseFingerArg `json:"middle,omitempty"`
	Ring   *poseFingerArg `json:"ring,omitempty"`
	Little *poseFingerArg `json:"little,omitempty"`
}

type poseHandArg struct {
	Preset   string          `json:"preset,omitempty"`
	Strength *float64        `json:"strength,omitempty"`
	Fingers  *poseFingersArg `json:"fingers,omitempty"`
}

type poseLookAtArg struct {
	Position []float64 `json:"position,omitempty"`
	ObjectID string    `json:"object_id,omitempty"`
	Anchor   string    `json:"anchor,omitempty"`
	OffsetM  []float64 `json:"offset_m,omitempty"`
}

type poseIKArg struct {
	End        string                  `json:"end"`
	Position   []float64               `json:"position,omitempty"`
	ObjectID   string                  `json:"object_id,omitempty"`
	Anchor     string                  `json:"anchor,omitempty"`
	OffsetM    []float64               `json:"offset_m,omitempty"`
	PoleHint   *creativescene.PoleHint `json:"pole_hint,omitempty"`
	PoleVector []float64               `json:"pole_vector,omitempty"`
}

type poseCharacterArgs struct {
	DocumentID     string                        `json:"document_id"`
	ObjectID       string                        `json:"object_id"`
	BasedOn        revisionArg                   `json:"based_on_revision"`
	Frame          *int                          `json:"frame,omitempty"`
	PreserveFrames []int                         `json:"preserve_frames,omitempty"`
	BasePose       *poseBaseArg                  `json:"base_pose,omitempty"`
	JointMode      string                        `json:"joint_mode,omitempty"`
	Joints         map[string]map[string]float64 `json:"joints,omitempty"`
	HipsPosition   []float64                     `json:"hips_position,omitempty"`
	LeftHandPose   *poseHandArg                  `json:"left_hand_pose,omitempty"`
	RightHandPose  *poseHandArg                  `json:"right_hand_pose,omitempty"`
	HeadLookAt     *poseLookAtArg                `json:"head_look_at,omitempty"`
	IK             []poseIKArg                   `json:"ik,omitempty"`
}

func poseJointsSubParams() map[string]*schema.ParameterInfo {
	bones := make(map[string]*schema.ParameterInfo, len(poseCoreBones))
	for _, bone := range poseCoreBones {
		axes, ok := creativescene.SemanticBoneAxes(bone)
		if !ok {
			continue
		}
		axisParams := make(map[string]*schema.ParameterInfo, len(axes))
		for _, axis := range axes {
			axisParams[axis] = &schema.ParameterInfo{Type: schema.Number}
		}
		bones[bone] = &schema.ParameterInfo{Type: schema.Object, SubParams: axisParams}
	}
	return bones
}

func poseFingersSubParams() map[string]*schema.ParameterInfo {
	fingers := make(map[string]*schema.ParameterInfo, len(poseHandFingerNames))
	for _, name := range poseHandFingerNames {
		fingers[name] = &schema.ParameterInfo{
			Type: schema.Object,
			SubParams: map[string]*schema.ParameterInfo{
				"curl":   {Type: schema.Number},
				"spread": {Type: schema.Number},
			},
		}
	}
	return fingers
}

func (h *runtimeHandler) poseCharacterInfo() *schema.ToolInfo {
	vec3 := func(desc string) *schema.ParameterInfo {
		return &schema.ParameterInfo{Type: schema.Array, Desc: desc, ElemInfo: &schema.ParameterInfo{Type: schema.Number}}
	}
	handPose := func(desc string) *schema.ParameterInfo {
		return &schema.ParameterInfo{
			Type: schema.Object,
			Desc: desc,
			SubParams: map[string]*schema.ParameterInfo{
				"preset":   {Type: schema.String, Enum: []string{"relax", "open", "fist", "grip", "point", "pinch"}},
				"strength": {Type: schema.Number, Desc: "0…1，默认 1"},
				"fingers":  {Type: schema.Object, Desc: "逐指覆盖 {curl?:0…1,spread?:-1…1}", SubParams: poseFingersSubParams()},
			},
		}
	}
	params := map[string]*schema.ParameterInfo{
		"document_id":       {Type: schema.String, Required: true, Desc: "场景文档 ID"},
		"object_id":         {Type: schema.String, Required: true, Desc: "标准人形角色物件 ID"},
		"based_on_revision": {Type: schema.Integer, Required: true, Desc: "read_scene 或冲突结果给出的 revision"},
		"frame":             {Type: schema.Integer, Desc: "目标帧（0…100000）；省略写基础姿态"},
		"preserve_frames":   {Type: schema.Array, Desc: "仅配 frame：需保持不变的其他帧（≤200）", ElemInfo: &schema.ParameterInfo{Type: schema.Integer}},
		"base_pose": {
			Type: schema.Object,
			Desc: "阶段 1 底姿，默认 keep",
			SubParams: map[string]*schema.ParameterInfo{
				"mode":                {Type: schema.String, Required: true, Enum: []string{"keep", "reset", "asset"}},
				"builtin_id":          {Type: schema.String, Desc: "内置姿态 ID（asset 时二选一）"},
				"content_revision_id": {Type: schema.String, Desc: "个人姿态修订 ID（asset 时二选一）"},
				"blend":               {Type: schema.Number, Desc: "0…1，默认 1"},
				"mirror":              {Type: schema.Boolean, Desc: "左右镜像"},
				"parts": {
					Type:     schema.Array,
					Desc:     "按镜像后目标骨过滤，默认 all",
					ElemInfo: &schema.ParameterInfo{Type: schema.String, Enum: []string{"all", "torso", "head", "upper", "lower", "left_arm", "right_arm", "left_hand", "right_hand", "legs"}},
				},
				"reset_unlisted": {Type: schema.Boolean, Desc: "先复位未命中骨"},
			},
		},
		"joint_mode":      {Type: schema.String, Enum: []string{"set", "add"}, Desc: "默认 set 覆盖，add 增量"},
		"joints":          {Type: schema.Object, Desc: "25 核心骨→语义角（度），上臂垂臂 0°", SubParams: poseJointsSubParams()},
		"hips_position":   vec3("骨盆位移 [x,y,z]（米，±100 内）"),
		"left_hand_pose":  handPose("左手手势（preset/fingers 至少一项）"),
		"right_hand_pose": handPose("右手手势（preset/fingers 至少一项）"),
		"head_look_at": {
			Type: schema.Object,
			Desc: "阶段 3 头部注视（position/object_id 二选一，非自身）",
			SubParams: map[string]*schema.ParameterInfo{
				"position":  vec3("世界坐标 [x,y,z]"),
				"object_id": {Type: schema.String, Desc: "目标物件或摄像机 ID"},
				"anchor":    {Type: schema.String, Desc: "挂点 ID"},
				"offset_m":  vec3("世界偏移 [x,y,z]（米）"),
			},
		},
		"ik": {
			Type: schema.Array,
			Desc: "阶段 4 四肢 IK（≤4，end 不重复；Hand 为腕、Foot 为踝）",
			ElemInfo: &schema.ParameterInfo{
				Type: schema.Object,
				SubParams: map[string]*schema.ParameterInfo{
					"end":         {Type: schema.String, Required: true, Enum: []string{"leftHand", "rightHand", "leftFoot", "rightFoot"}},
					"position":    vec3("世界坐标 [x,y,z]"),
					"object_id":   {Type: schema.String, Desc: "目标物件 ID"},
					"anchor":      {Type: schema.String, Desc: "挂点 ID"},
					"offset_m":    vec3("世界偏移（握持道具从握点偏回手腕）"),
					"pole_hint":   {Type: schema.String, Enum: []string{"out", "in", "back", "forward", "up", "down"}, Desc: "肘/膝朝向枚举（与 pole_vector 二选一）"},
					"pole_vector": vec3("肘/膝世界方向向量 [x,y,z]（与 pole_hint 二选一）"),
				},
			},
		},
	}
	desc := "给标准人形角色摆姿态：按底姿→25骨语义角/手势→头部注视→四肢IK四阶段在页面纯 CPU 求解并原子写入目标帧或基础姿态。" +
		"上臂自然垂臂为 0°，左右自动镜像（双眼 yaw 共同视向除外），超 ROM 自动钳位；Hand IK 落点为腕关节，握持道具用 offset_m 偏移；非人形骨架用 edit_scene 的 node:<下标>。" +
		"返回 applied_bones、clamped、ik_results、head_look_at_result 与 landmarks。"
	return &schema.ToolInfo{
		Name:        poseCharacterTool,
		Desc:        h.offerBackground(desc, params, sceneBackgroundNote),
		ParamsOneOf: schema.NewParamsOneOfByParams(params),
	}
}

func findJSONNull(path string, value any) string {
	switch v := value.(type) {
	case nil:
		return path
	case map[string]any:
		for _, k := range slices.Sorted(maps.Keys(v)) {
			next := k
			if path != "" {
				next = path + "." + k
			}
			if found := findJSONNull(next, v[k]); found != "" {
				return found
			}
		}
	case []any:
		for i, item := range v {
			next := fmt.Sprintf("%s[%d]", path, i)
			if found := findJSONNull(next, item); found != "" {
				return found
			}
		}
	}
	return ""
}

func isFiniteNumber(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func checkFiniteVec3(name string, v []float64, limit float64) error {
	if len(v) != 3 {
		return refuseTool("%s 须为 3 元素数值数组 [x, y, z]", name)
	}
	for _, x := range v {
		if !isFiniteNumber(x) {
			return refuseTool("%s 须包含有限数值", name)
		}
		if limit > 0 && math.Abs(x) > limit {
			return refuseTool("%s 每轴须在 ±%g m 以内", name, limit)
		}
	}
	return nil
}

func toHandPoseSpec(field string, hand *poseHandArg) (*creativescene.HandPoseSpec, error) {
	if hand == nil {
		return nil, nil
	}
	if hand.Preset != "" && !poseHandPresetSet[hand.Preset] {
		return nil, refuseTool("%s.preset 不支持 %q，须为 relax、open、fist、grip、point 或 pinch", field, hand.Preset)
	}
	if hand.Strength != nil {
		if hand.Preset == "" {
			return nil, refuseTool("%s.strength 须配合 preset 使用", field)
		}
		if !isFiniteNumber(*hand.Strength) || *hand.Strength < 0 || *hand.Strength > 1 {
			return nil, refuseTool("%s.strength 须在 0 到 1 之间", field)
		}
	}
	var fingers map[string]creativescene.FingerPoseSpec
	if hand.Fingers != nil {
		entries := []struct {
			name string
			val  *poseFingerArg
		}{
			{"thumb", hand.Fingers.Thumb},
			{"index", hand.Fingers.Index},
			{"middle", hand.Fingers.Middle},
			{"ring", hand.Fingers.Ring},
			{"little", hand.Fingers.Little},
		}
		for _, e := range entries {
			if e.val == nil {
				continue
			}
			if e.val.Curl == nil && e.val.Spread == nil {
				return nil, refuseTool("%s.fingers.%s 至少须指定 curl 或 spread", field, e.name)
			}
			if e.val.Curl != nil && (!isFiniteNumber(*e.val.Curl) || *e.val.Curl < 0 || *e.val.Curl > 1) {
				return nil, refuseTool("%s.fingers.%s.curl 须在 0 到 1 之间", field, e.name)
			}
			if e.val.Spread != nil && (!isFiniteNumber(*e.val.Spread) || *e.val.Spread < -1 || *e.val.Spread > 1) {
				return nil, refuseTool("%s.fingers.%s.spread 须在 -1 到 1 之间", field, e.name)
			}
			if fingers == nil {
				fingers = make(map[string]creativescene.FingerPoseSpec)
			}
			fingers[e.name] = creativescene.FingerPoseSpec{Curl: e.val.Curl, Spread: e.val.Spread}
		}
	}
	if hand.Preset == "" && len(fingers) == 0 {
		return nil, refuseTool("%s 须至少指定 preset 或 fingers 中的一根手指", field)
	}
	return &creativescene.HandPoseSpec{
		Preset:   hand.Preset,
		Strength: hand.Strength,
		Fingers:  fingers,
	}, nil
}

func parsePoseCharacterArgs(raw string) (creativescene.SolvePoseInput, error) {
	var generic any
	if err := json.Unmarshal([]byte(raw), &generic); err != nil {
		return creativescene.SolvePoseInput{}, errToolArguments
	}
	obj, ok := generic.(map[string]any)
	if !ok {
		return creativescene.SolvePoseInput{}, errToolArguments
	}
	if nullPath := findJSONNull("", obj); nullPath != "" {
		return creativescene.SolvePoseInput{}, refuseTool("%s 不能为 null", nullPath)
	}

	var args poseCharacterArgs
	if err := strictArguments(raw, &args); err != nil {
		return creativescene.SolvePoseInput{}, err
	}
	if strings.TrimSpace(args.DocumentID) == "" {
		return creativescene.SolvePoseInput{}, refuseTool("缺少有效的 document_id")
	}
	if strings.TrimSpace(args.ObjectID) == "" {
		return creativescene.SolvePoseInput{}, refuseTool("缺少有效的 object_id")
	}
	if args.BasedOn < 1 {
		return creativescene.SolvePoseInput{}, refuseTool("缺少有效的 based_on_revision：先用 read_scene 读取这个场景，再传回它的 revision")
	}
	if args.Frame != nil && (*args.Frame < 0 || *args.Frame > poseMaxFrame) {
		return creativescene.SolvePoseInput{}, refuseTool("frame 须在 0 到 100000 之间")
	}
	if args.PreserveFrames != nil {
		if args.Frame == nil {
			return creativescene.SolvePoseInput{}, refuseTool("preserve_frames 只能与 frame 一起传入")
		}
		if len(args.PreserveFrames) > poseMaxPreserveFrames {
			return creativescene.SolvePoseInput{}, refuseTool("preserve_frames 最多 200 项")
		}
		for _, f := range args.PreserveFrames {
			if f < 0 || f > poseMaxFrame {
				return creativescene.SolvePoseInput{}, refuseTool("preserve_frames 每项帧号须在 0 到 100000 之间")
			}
		}
	}

	var base *creativescene.SolvePoseBase
	if args.BasePose == nil {
		base = &creativescene.SolvePoseBase{Mode: "keep"}
	} else {
		switch args.BasePose.Mode {
		case "keep", "reset":
			if args.BasePose.BuiltinID != "" || args.BasePose.ContentRevisionID != "" ||
				args.BasePose.Blend != nil || args.BasePose.Mirror != nil ||
				args.BasePose.Parts != nil || args.BasePose.ResetUnlisted != nil {
				return creativescene.SolvePoseInput{}, refuseTool("只有 base_pose.mode 为 asset 时才能传 builtin_id、content_revision_id、blend、mirror、parts 或 reset_unlisted")
			}
			base = &creativescene.SolvePoseBase{Mode: args.BasePose.Mode}
		case "asset":
			hasBuiltin := strings.TrimSpace(args.BasePose.BuiltinID) != ""
			hasRev := strings.TrimSpace(args.BasePose.ContentRevisionID) != ""
			if hasBuiltin == hasRev {
				return creativescene.SolvePoseInput{}, refuseTool("base_pose.mode 为 asset 时，builtin_id 与 content_revision_id 须二选一")
			}
			if args.BasePose.Blend != nil && (!isFiniteNumber(*args.BasePose.Blend) || *args.BasePose.Blend < 0 || *args.BasePose.Blend > 1) {
				return creativescene.SolvePoseInput{}, refuseTool("base_pose.blend 须在 0 到 1 之间")
			}
			if args.BasePose.Parts != nil {
				if len(args.BasePose.Parts) == 0 {
					return creativescene.SolvePoseInput{}, refuseTool("base_pose.parts 至少指定一个部位，或省略以默认 all")
				}
				for _, p := range args.BasePose.Parts {
					if !posePartSet[p] {
						return creativescene.SolvePoseInput{}, refuseTool("base_pose.parts 不支持 %q", p)
					}
				}
			}
			base = &creativescene.SolvePoseBase{
				Mode:              "asset",
				BuiltinID:         args.BasePose.BuiltinID,
				ContentRevisionID: args.BasePose.ContentRevisionID,
				Blend:             args.BasePose.Blend,
				Mirror:            args.BasePose.Mirror != nil && *args.BasePose.Mirror,
				Parts:             args.BasePose.Parts,
				ResetUnlisted:     args.BasePose.ResetUnlisted != nil && *args.BasePose.ResetUnlisted,
			}
		default:
			return creativescene.SolvePoseInput{}, refuseTool("base_pose.mode 须为 keep、reset 或 asset")
		}
	}

	jointMode := args.JointMode
	if jointMode == "" {
		jointMode = "set"
	} else if jointMode != "set" && jointMode != "add" {
		return creativescene.SolvePoseInput{}, refuseTool("joint_mode 须为 set 或 add")
	}

	for _, bone := range slices.Sorted(maps.Keys(args.Joints)) {
		allowedAxes, ok := creativescene.SemanticBoneAxes(bone)
		if !ok {
			return creativescene.SolvePoseInput{}, refuseTool("joints 不支持骨骼 %q（仅支持 25 根非指标准核心骨骼；手指请用 left_hand_pose/right_hand_pose，非人形请用 edit_scene）", bone)
		}
		axes := args.Joints[bone]
		if len(axes) == 0 {
			return creativescene.SolvePoseInput{}, refuseTool("joints.%s 至少须指定一个角度轴（可用轴：%s）", bone, strings.Join(allowedAxes, "、"))
		}
		for _, axis := range slices.Sorted(maps.Keys(axes)) {
			if !slices.Contains(allowedAxes, axis) {
				return creativescene.SolvePoseInput{}, refuseTool("joints.%s 不支持语义轴 %q", bone, axis)
			}
			if !isFiniteNumber(axes[axis]) {
				return creativescene.SolvePoseInput{}, refuseTool("joints.%s.%s 须为有限数值", bone, axis)
			}
		}
	}

	if args.HipsPosition != nil {
		if err := checkFiniteVec3("hips_position", args.HipsPosition, poseMaxHipsOffsetM); err != nil {
			return creativescene.SolvePoseInput{}, err
		}
	}
	leftHand, err := toHandPoseSpec("left_hand_pose", args.LeftHandPose)
	if err != nil {
		return creativescene.SolvePoseInput{}, err
	}
	rightHand, err := toHandPoseSpec("right_hand_pose", args.RightHandPose)
	if err != nil {
		return creativescene.SolvePoseInput{}, err
	}

	var headLookAt *creativescene.HeadLookAtSpec
	if args.HeadLookAt != nil {
		hasPos := args.HeadLookAt.Position != nil
		hasObj := strings.TrimSpace(args.HeadLookAt.ObjectID) != ""
		if hasPos == hasObj {
			return creativescene.SolvePoseInput{}, refuseTool("head_look_at 的 position 与 object_id 须二选一")
		}
		if hasPos {
			if err := checkFiniteVec3("head_look_at.position", args.HeadLookAt.Position, 0); err != nil {
				return creativescene.SolvePoseInput{}, err
			}
			if args.HeadLookAt.Anchor != "" {
				return creativescene.SolvePoseInput{}, refuseTool("head_look_at.anchor 须配合 object_id 使用")
			}
		} else if args.HeadLookAt.ObjectID == args.ObjectID {
			return creativescene.SolvePoseInput{}, refuseTool("head_look_at 不能指向目标角色自身")
		}
		if args.HeadLookAt.OffsetM != nil {
			if err := checkFiniteVec3("head_look_at.offset_m", args.HeadLookAt.OffsetM, 0); err != nil {
				return creativescene.SolvePoseInput{}, err
			}
		}
		headLookAt = &creativescene.HeadLookAtSpec{
			Position: args.HeadLookAt.Position,
			ObjectID: args.HeadLookAt.ObjectID,
			Anchor:   args.HeadLookAt.Anchor,
			OffsetM:  args.HeadLookAt.OffsetM,
		}
	}

	if len(args.IK) > poseMaxIKTargets {
		return creativescene.SolvePoseInput{}, refuseTool("ik 最多 4 项")
	}
	seenEnds := make(map[string]bool, len(args.IK))
	var ikTargets []creativescene.IKTargetSpec
	if len(args.IK) > 0 {
		ikTargets = make([]creativescene.IKTargetSpec, 0, len(args.IK))
	}
	for i, item := range args.IK {
		if !poseIKEndSet[item.End] {
			return creativescene.SolvePoseInput{}, refuseTool("ik[%d].end 不支持 %q，须为 leftHand、rightHand、leftFoot 或 rightFoot", i, item.End)
		}
		if seenEnds[item.End] {
			return creativescene.SolvePoseInput{}, refuseTool("ik.end %q 重复，每个末端最多指定一次", item.End)
		}
		seenEnds[item.End] = true
		hasPos := item.Position != nil
		hasObj := strings.TrimSpace(item.ObjectID) != ""
		if hasPos == hasObj {
			return creativescene.SolvePoseInput{}, refuseTool("ik[%d] 的 position 与 object_id 须二选一", i)
		}
		if hasPos {
			if err := checkFiniteVec3(fmt.Sprintf("ik[%d].position", i), item.Position, 0); err != nil {
				return creativescene.SolvePoseInput{}, err
			}
			if item.Anchor != "" {
				return creativescene.SolvePoseInput{}, refuseTool("ik[%d].anchor 须配合 object_id 使用", i)
			}
		}
		if item.OffsetM != nil {
			if err := checkFiniteVec3(fmt.Sprintf("ik[%d].offset_m", i), item.OffsetM, 0); err != nil {
				return creativescene.SolvePoseInput{}, err
			}
		}
		if item.PoleHint != nil && item.PoleVector != nil {
			return creativescene.SolvePoseInput{}, refuseTool("ik[%d] 的 pole_hint 与 pole_vector 须二选一", i)
		}
		poleHint := item.PoleHint
		if item.PoleVector != nil {
			if err := checkFiniteVec3(fmt.Sprintf("ik[%d].pole_vector", i), item.PoleVector, 0); err != nil {
				return creativescene.SolvePoseInput{}, err
			}
			if item.PoleVector[0]*item.PoleVector[0]+item.PoleVector[1]*item.PoleVector[1]+item.PoleVector[2]*item.PoleVector[2] <= 1e-12 {
				return creativescene.SolvePoseInput{}, refuseTool("ik[%d].pole_vector 向量不能为零向量", i)
			}
			poleHint = &creativescene.PoleHint{Vector: slices.Clone(item.PoleVector)}
		}
		ikTargets = append(ikTargets, creativescene.IKTargetSpec{
			End:      item.End,
			Position: item.Position,
			ObjectID: item.ObjectID,
			Anchor:   item.Anchor,
			OffsetM:  item.OffsetM,
			PoleHint: poleHint,
		})
	}

	input := creativescene.SolvePoseInput{
		DocumentID:     args.DocumentID,
		ObjectID:       args.ObjectID,
		BasedOn:        int64(args.BasedOn),
		Frame:          args.Frame,
		PreserveFrames: args.PreserveFrames,
		BasePose:       base,
		JointMode:      jointMode,
		Joints:         args.Joints,
		HipsPosition:   args.HipsPosition,
		LeftHandPose:   leftHand,
		RightHandPose:  rightHand,
		HeadLookAt:     headLookAt,
		IK:             ikTargets,
	}
	// Delegate shared bounds & no-op checks to creativescene using placeholder
	// run/call identifiers so agent pre-validation stays 100% aligned with domain.
	check := input
	check.RunID, check.ToolCallID = "validate", "validate"
	if err := creativescene.ValidateSolvePoseInput(check); err != nil {
		return creativescene.SolvePoseInput{}, err
	}
	return input, nil
}

// resolvePersonalPoseAssetInTx authorizes and loads a personal humanoid pose
// asset inside the enqueue transaction. Built-in poses require no personal
// library auth and are resolved directly by creativescene via BuiltinPoseByID.
// Personal poses strictly require:
//  1. standing personal library scope + media_metadata egress consent;
//  2. account-scoped usable pose content revision (so valid older revisions of
//     an updated active pose asset remain usable);
//  3. an active (deleted_at IS NULL) pose asset row in the caller's account
//     owning rev.ContentID (never relying on historical message refs, and
//     refusing all revisions once the asset is trashed);
//  4. rig_kind == "humanoid" and valid normalized payload within the 64 KiB cap.
func (h *runtimeHandler) resolvePersonalPoseAssetInTx(ctx context.Context, tx store.TxAccountScope, base *creativescene.SolvePoseBase) (*creativescene.ResolvedPoseAsset, error) {
	if base == nil || base.Mode != "asset" || base.ContentRevisionID == "" {
		return nil, nil
	}
	consent, err := effectiveConsentInTx(ctx, tx, h.held.ConsentID)
	if err != nil {
		return nil, err
	}
	if consent.Scope.Mode != ScopeAccountLibrary || !consentHas(consent, "media_metadata") {
		return nil, refuseTool("引用个人姿态资产需要开启个人素材库检索并授权媒体元信息（media_metadata）；内置姿态可直接传 builtin_id 使用")
	}
	rev, err := creativecontent.RequireUsable(ctx, tx, base.ContentRevisionID, "display")
	if err != nil {
		if errors.Is(err, creativecontent.ErrNotFound) || errors.Is(err, creativecontent.ErrMissingRoot) || errors.Is(err, creativecontent.ErrUsageDenied) {
			return nil, refuseTool("找不到可用的个人姿态资产修订（不存在、不属于本账号或不可用），请用 search_assets 重新查询")
		}
		return nil, err
	}
	if rev.Kind != creativecontent.PoseKind || rev.Payload.Pose == nil {
		return nil, refuseTool("所引用的内容修订不是有效的姿态资产")
	}
	active, err := tx.Exists(ctx, "creative_assets",
		"kind=$2 AND deleted_at IS NULL AND content_id=$3",
		creativecontent.PoseKind, rev.ContentID)
	if err != nil {
		return nil, err
	}
	if !active {
		return nil, refuseTool("找不到可用的个人姿态资产修订（不存在、不属于本账号或已移入回收站），请用 search_assets 重新查询")
	}
	if rev.Payload.Pose.RigKind != "humanoid" {
		return nil, refuseTool("所引用的姿态资产不是标准人形姿态（rig_kind 须为 humanoid），不能用于 pose_character")
	}
	normalized, err := creativescene.ValidateNormalizePoseAsset(*rev.Payload.Pose)
	if err != nil {
		return nil, refuseTool("姿态资产内容校验未通过：%v", err)
	}
	resolved := &creativescene.ResolvedPoseAsset{
		Bones:      normalized.Bones,
		LegLengthM: normalized.LegLengthM,
	}
	encoded, err := json.Marshal(resolved)
	if err != nil {
		return nil, err
	}
	if len(encoded) > creativecontent.MaxPosePayloadBytes {
		return nil, refuseTool("姿态资产载荷超过 64 KiB 上限，无法下发求解")
	}
	return resolved, nil
}

// poseSucceeded projects SolvePoseResult for the model: status="succeeded",
// numeric written_revision (omitted when unchanged=true), and diagnostics.
func poseSucceeded(r creativescene.SolvePoseResult) any {
	applied := r.AppliedBones
	if applied == nil {
		applied = []string{}
	}
	var written *int64
	if !r.Unchanged && r.WrittenRevision != nil {
		v := int64(*r.WrittenRevision)
		written = &v
	}
	return struct {
		Status           string                          `json:"status"`
		WrittenRevision  *int64                          `json:"written_revision,omitempty"`
		Unchanged        bool                            `json:"unchanged,omitempty"`
		ObjectID         string                          `json:"object_id"`
		Frame            *int                            `json:"frame,omitempty"`
		AppliedBones     []string                        `json:"applied_bones"`
		Clamped          []creativescene.PoseClampInfo   `json:"clamped,omitempty"`
		IKResults        []creativescene.PoseIKResult    `json:"ik_results,omitempty"`
		HeadLookAtResult *creativescene.HeadLookAtResult `json:"head_look_at_result,omitempty"`
		Landmarks        map[string][3]float64           `json:"landmarks,omitempty"`
	}{
		Status:           "succeeded",
		WrittenRevision:  written,
		Unchanged:        r.Unchanged,
		ObjectID:         r.ObjectID,
		Frame:            r.Frame,
		AppliedBones:     applied,
		Clamped:          r.Clamped,
		IKResults:        r.IKResults,
		HeadLookAtResult: r.HeadLookAtResult,
		Landmarks:        r.Landmarks,
	}
}

func (h *runtimeHandler) poseCharacter(ctx context.Context, step, raw string) (any, error) {
	raw, background, err := h.backgroundArgument(ctx, raw)
	if err != nil {
		return nil, err
	}
	input, err := parsePoseCharacterArgs(raw)
	if err != nil {
		return nil, err
	}
	input.RunID = h.held.RunID
	input.ToolCallID = step
	return h.parkOnJob(ctx, func(ctx context.Context, tx store.TxAccountScope) (creativescene.Job, any, error) {
		// Replay an existing job for this step atomically inside parkOnJob's
		// transaction before re-checking mutable personal pose assets or enqueueing.
		if existing, err := creativescene.ReadRunJob(ctx, tx, h.held.RunID, step); err == nil {
			return existing, nil, nil
		} else if !errors.Is(err, creativedocument.ErrNotFound) {
			return creativescene.Job{}, nil, err
		}
		resolved, err := h.resolvePersonalPoseAssetInTx(ctx, tx, input.BasePose)
		if err != nil {
			return creativescene.Job{}, nil, err
		}
		in := input
		in.ResolvedAsset = resolved
		job, conflict, err := creativescene.CreateSolvePoseJobInTx(ctx, tx, in)
		if conflict != nil {
			return job, conflict, err
		}
		return job, nil, err
	}, raw, background)
}
