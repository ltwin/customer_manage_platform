package creativescene

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
)

// Pose is a model instance's base pose (data: 场景文档「姿态」): each key, a
// standard bone or node:<index>, holds that bone's change from rest. A bone
// with a channel takes the channel's value instead (channels.go).
type Pose map[string]BonePose

// BonePose is one bone's change: Rotation a unit quaternion [x, y, z, w],
// Position the hips' offset in metres. A stored entry has at least one.
type BonePose struct {
	Rotation []float64 `json:"rotation,omitempty"`
	Position []float64 `json:"position,omitempty"`
}

// posePatch is update_objects' pose: written bones merge by field, a null
// one goes back to rest, the rest stay as they are.
type posePatch map[string]*BonePose

func (posePatch) nullableItems() {}

const (
	maxPoseKeys    = 512
	maxPoseOffsetM = 100
	poseNodePrefix = "node:"
	hipsBone       = "hips"
	// Stored decimals: about 1e-4° and 0.01 mm.
	poseRotationScale = 1e6
	posePositionScale = 1e5
)

var humanoidBoneSet = func() map[string]bool {
	set := make(map[string]bool, len(humanoidBones))
	for _, b := range humanoidBones {
		set[b] = true
	}
	return set
}()

// poseNode is the node index a node:<index> key names, written without
// leading zeros so one bone has one key; ok is false for any other key.
func poseNode(key string) (int, bool) {
	digits, ok := strings.CutPrefix(key, poseNodePrefix)
	if !ok || digits == "" || len(digits) > 6 || digits != "0" && digits[0] == '0' {
		return 0, false
	}
	n, err := strconv.Atoi(digits)
	return n, err == nil && n >= 0
}

func validPoseKey(key string) bool {
	_, node := poseNode(key)
	return node || humanoidBoneSet[key]
}

// validateBonePose checks one entry's shape; whether the instance's model has
// the bone is checkPoses' concern, after the whole batch.
func validateBonePose(key string, b BonePose) error {
	if !validPoseKey(key) {
		return errors.New("键须为标准人形骨骼名或 node:<节点下标>")
	}
	if b.Rotation == nil && b.Position == nil {
		return errors.New("至少写 rotation 或 position")
	}
	if b.Rotation != nil {
		if len(b.Rotation) != 4 || !allFinite(b.Rotation) {
			return errors.New("rotation 须为四元数 [x, y, z, w]")
		}
		if math.Abs(quatLength(b.Rotation)-1) > quaternionSlack {
			return fmt.Errorf("rotation 须为单位四元数，长度与 1 的差不能超过 %g", quaternionSlack)
		}
	}
	if b.Position != nil {
		if key != hipsBone {
			return errors.New("只有 hips 能写 position")
		}
		if len(b.Position) != 3 || !allFinite(b.Position) {
			return errors.New("position 须为 [x, y, z]")
		}
		for _, v := range b.Position {
			if math.Abs(v) > maxPoseOffsetM {
				return fmt.Errorf("position 每轴须在 ±%d m 以内", maxPoseOffsetM)
			}
		}
	}
	return nil
}

// checkPosePatch is validateBonePose for update_objects' pose, at the field
// the error names.
func checkPosePatch(p posePatch, at string) error {
	if len(p) == 0 {
		return invalidAt(at, "pose 至少写一根骨骼")
	}
	if len(p) > maxPoseKeys {
		return invalidAt(at, "pose 不能超过 %d 根骨骼", maxPoseKeys)
	}
	for _, key := range slices.Sorted(maps.Keys(p)) {
		if b := p[key]; b != nil {
			if err := validateBonePose(key, *b); err != nil {
				return invalidAt(at+"."+key, "姿态 %s：%v", key, err)
			}
		} else if !validPoseKey(key) {
			return invalidAt(at+"."+key, "姿态 %s：键须为标准人形骨骼名或 node:<节点下标>", key)
		}
	}
	return nil
}

// validatePose checks a whole pose; at is where it sits, for the error.
func validatePose(p Pose, at string) error {
	if len(p) > maxPoseKeys {
		return invalidAt(at, "pose 不能超过 %d 根骨骼", maxPoseKeys)
	}
	for _, key := range slices.Sorted(maps.Keys(p)) {
		if err := validateBonePose(key, p[key]); err != nil {
			return invalidAt(at+"."+key, "姿态 %s：%v", key, err)
		}
	}
	return nil
}

// mergePose applies patch to p, which it does not change.
func mergePose(p Pose, patch posePatch) Pose {
	out := maps.Clone(p)
	if out == nil {
		out = Pose{}
	}
	for key, b := range patch {
		if b == nil {
			delete(out, key)
			continue
		}
		cur := out[key]
		if b.Rotation != nil {
			cur.Rotation = b.Rotation
		}
		if b.Position != nil {
			cur.Position = b.Position
		}
		out[key] = cur
	}
	return normalizePose(out)
}

// normalizePose gives a pose its one stored form: quaternions unit length
// with w ≥ 0 (q and −q are one rotation) to 6 decimals, offsets to 5, and
// whatever is at rest left out; an empty pose is nil.
func normalizePose(p Pose) Pose {
	out := Pose{}
	for key, b := range p {
		var n BonePose
		if b.Rotation != nil {
			if q := canonicalQuaternion(b.Rotation); !slices.Equal(q, []float64{0, 0, 0, 1}) {
				n.Rotation = q
			}
		}
		if b.Position != nil {
			if v := roundAll(b.Position, posePositionScale); slices.ContainsFunc(v, func(x float64) bool { return x != 0 }) {
				n.Position = v
			}
		}
		if n.Rotation != nil || n.Position != nil {
			out[key] = n
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// canonicalQuaternion normalizes q, rounds it to the stored decimals and
// picks the half with w > 0, or, when w is 0, the first non-zero of x, y, z
// positive.
func canonicalQuaternion(q []float64) []float64 {
	n := quatLength(q)
	out := roundAll([]float64{q[0] / n, q[1] / n, q[2] / n, q[3] / n}, poseRotationScale)
	for _, c := range []float64{out[3], out[0], out[1], out[2]} {
		if c == 0 {
			continue
		}
		if c < 0 {
			for i := range out {
				out[i] = -out[i] + 0 // + 0 turns −0 into 0
			}
		}
		break
	}
	return out
}

func roundAll(v []float64, scale float64) []float64 {
	out := make([]float64, len(v))
	for i, x := range v {
		r := math.Round(x*scale) / scale
		if r == 0 {
			r = 0 // no −0 in the snapshot
		}
		out[i] = r
	}
	return out
}

func quatLength(q []float64) float64 {
	return math.Sqrt(q[0]*q[0] + q[1]*q[1] + q[2]*q[2] + q[3]*q[3])
}

func allFinite(v []float64) bool {
	return !slices.ContainsFunc(v, func(x float64) bool { return !finite(x) })
}
