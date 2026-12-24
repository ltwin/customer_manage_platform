package creativescene

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativeglb"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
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
// leading zeros or signs so one bone has one key (matching TS /^node:(0|[1-9][0-9]{0,5})$/);
// ok is false for any other key.
func poseNode(key string) (int, bool) {
	digits, ok := strings.CutPrefix(key, poseNodePrefix)
	if !ok || digits == "" || len(digits) > 6 || (len(digits) > 1 && digits[0] == '0') {
		return 0, false
	}
	n := 0
	for i := 0; i < len(digits); i++ {
		c := digits[i]
		if c < '0' || c > '9' {
			return 0, false
		}
		n = n*10 + int(c-'0')
	}
	return n, true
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
		if n := quatLength(b.Rotation); n < 1-quaternionSlack || n > 1+quaternionSlack {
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

// mergePose applies patch to p, which it does not change. Only fields written
// by patch are normalized so already-stored bones are never re-rounded.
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
			if q := canonicalQuaternion(b.Rotation); !slices.Equal(q, []float64{0, 0, 0, 1}) {
				cur.Rotation = q
			} else {
				cur.Rotation = nil
			}
		}
		if b.Position != nil {
			if v := roundAll(b.Position, posePositionScale); slices.ContainsFunc(v, func(x float64) bool { return x != 0 }) {
				cur.Position = v
			} else {
				cur.Position = nil
			}
		}
		if cur.Rotation != nil || cur.Position != nil {
			out[key] = cur
		} else {
			delete(out, key)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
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

// PoseConflict is a pose key, or a bone channel's path, that an instance's
// model cannot take.
type PoseConflict struct {
	ObjectID string `json:"object_id"`
	Key      string `json:"key"`
}

// PoseIncompatibleError is a batch that leaves a model instance with pose
// keys or bone channels its model does not have (api: 场景时间线命令「姿态与
// 模型的兼容」). Field is where the first one came from in the batch.
type PoseIncompatibleError struct {
	Incompatible []PoseConflict
	Field        string
	message      string
}

func (e *PoseIncompatibleError) Error() string {
	return creativeops.ErrValidation.Error() + ": " + e.message
}
func (e *PoseIncompatibleError) Unwrap() error         { return creativeops.ErrValidation }
func (e *PoseIncompatibleError) PublicMessage() string { return e.message }

const maxConflictsReported = 50

// poseRig is what of a model the pose keys depend on; known is false when
// the model could not be read, which other checks report.
type poseRig struct {
	known       bool
	skeleton    bool
	humanoid    bool
	bones       map[string]int
	joints      map[int]bool
	fingerprint string
}

func newPoseRig(m *creativeglb.Manifest, rig *Rig) poseRig {
	r := poseRig{known: true}
	if m == nil || m.Skeleton == nil {
		return r
	}
	r.skeleton, r.fingerprint = true, m.Skeleton.Fingerprint
	r.humanoid = rig != nil && len(rig.Humanoid) > 0
	if r.humanoid {
		r.bones = rig.Humanoid
	}
	r.joints = make(map[int]bool, len(m.Skeleton.Joints))
	for _, j := range m.Skeleton.Joints {
		r.joints[j.Node] = true
	}
	return r
}

// takes says whether the model has bone; a node key also needs the skeleton
// it was written for, which a model swap to another fingerprint ends.
func (r poseRig) takes(bone string, swapped bool) bool {
	if !r.skeleton {
		return false
	}
	if n, node := poseNode(bone); node {
		return r.joints[n] && !swapped
	}
	return r.humanoid
}

// checkPoses runs after the batch over the model instances whose content it
// changed and that have a pose or bone channels: each key must suit the
// model the instance has now. It removes nothing: set_instance_model's
// drop_incompatible_pose is how a caller asks for that. before is the
// objects as the batch found them.
func checkPoses(ctx context.Context, tx store.TxAccountScope, before []Object, s Scene, changed map[string]bool, ops []sceneOp) error {
	old := make(map[string]*ModelRef, len(before))
	for _, o := range before {
		old[o.ID] = o.Model
	}
	var check []Object
	var refs []*ModelRef
	for _, o := range s.Objects {
		if o.Kind != KindModelInstance || o.Model == nil || !changed[contentUnit(o.ID)] || len(poseKeys(o)) == 0 {
			continue
		}
		check = append(check, o)
		refs = append(refs, o.Model, old[o.ID])
	}
	bindings := changedBindings(s.Objects, changed)
	models := map[string]*ModelRef{}
	if len(bindings) > 0 {
		for _, obj := range s.Objects {
			if _, needed := bindings[obj.ID]; needed {
				models[obj.ID] = obj.Model
				refs = append(refs, obj.Model, old[obj.ID])
			}
		}
	}
	if len(check) == 0 && len(bindings) == 0 {
		return nil
	}
	rigOf, err := readPoseRigs(ctx, tx, refs)
	if err != nil {
		return err
	}
	if err := checkBindingRigs(bindings, models, old, rigOf); err != nil {
		return err
	}
	var bad []PoseConflict
	for _, o := range check {
		for _, k := range incompatibleKeys(o, old[o.ID], rigOf) {
			bad = append(bad, PoseConflict{ObjectID: o.ID, Key: k.key})
		}
	}
	if len(bad) == 0 {
		return nil
	}
	first := bad[0]
	return &PoseIncompatibleError{
		Incompatible: bad[:min(len(bad), maxConflictsReported)],
		Field:        conflictField(ops, first),
		message:      fmt.Sprintf("物件 %s 的姿态与它的模型不兼容（%s 等 %d 处）：换模型时给 set_instance_model 带上 drop_incompatible_pose: true 去掉它们", first.ObjectID, first.Key, len(bad)),
	}
}

// dropIncompatiblePose removes from o, whose model was prev until now, the
// pose keys and bone channels its model cannot take, and returns them.
func dropIncompatiblePose(o *Object, prev *ModelRef, rigOf func(*ModelRef) poseRig) []PoseConflict {
	keys := incompatibleKeys(*o, prev, rigOf)
	if len(keys) == 0 {
		return nil
	}
	// The maps may be shared with the scene as the batch found it.
	o.Pose, o.Animation = maps.Clone(o.Pose), maps.Clone(o.Animation)
	var out []PoseConflict
	for _, k := range keys {
		if k.key == k.bone {
			delete(o.Pose, k.key)
		} else {
			delete(o.Animation, k.key)
		}
		out = append(out, PoseConflict{ObjectID: o.ID, Key: k.key})
	}
	if len(o.Pose) == 0 {
		o.Pose = nil
	}
	if len(o.Animation) == 0 {
		o.Animation = nil
	}
	return out
}

// incompatibleKeys are o's pose keys and bone channels its model cannot
// take; prev is the model it had before, which ends node keys when the
// skeleton differs. Nothing is reported for a model that cannot be read.
func incompatibleKeys(o Object, prev *ModelRef, rigOf func(*ModelRef) poseRig) []poseKey {
	r := rigOf(o.Model)
	if !r.known {
		return nil
	}
	swapped := false
	if prev != nil && *prev != *o.Model {
		p := rigOf(prev)
		swapped = !p.known || p.fingerprint != r.fingerprint
	}
	var out []poseKey
	for _, k := range poseKeys(o) {
		if !r.takes(k.bone, swapped) {
			out = append(out, k)
		}
	}
	return out
}

// readPoseRigs reads the listed models, nil ones skipped, in one query and
// gives each one's poseRig; built-in models come from the catalog.
func readPoseRigs(ctx context.Context, tx store.TxAccountScope, refs []*ModelRef) (func(*ModelRef) poseRig, error) {
	var ids []string
	for _, m := range refs {
		if m != nil && m.ContentRevisionID != "" && !slices.Contains(ids, m.ContentRevisionID) {
			ids = append(ids, m.ContentRevisionID)
		}
	}
	views, err := readModelsInTx(ctx, tx, ids)
	if err != nil {
		return nil, err
	}
	return func(m *ModelRef) poseRig {
		if b, ok := builtinModels.byID[m.Builtin]; ok && m.Builtin != "" {
			return newPoseRig(&b.Manifest, b.Rig)
		}
		if v, ok := views[m.ContentRevisionID]; ok && v.Usable {
			return newPoseRig(v.Manifest, v.Rig)
		}
		return poseRig{}
	}, nil
}

type poseKey struct {
	// key is the pose key, or the bone channel's path; bone is the pose key
	// either way.
	key, bone string
}

// poseKeys are o's pose keys and then its bone channels, each sorted.
func poseKeys(o Object) []poseKey {
	var out []poseKey
	for _, k := range slices.Sorted(maps.Keys(o.Pose)) {
		out = append(out, poseKey{k, k})
	}
	for _, path := range slices.Sorted(maps.Keys(o.Animation)) {
		if spec := lookupChannel(path); spec != nil && spec.rig != "" {
			out = append(out, poseKey{path, spec.bone})
		}
	}
	return out
}

// conflictField is where in the batch c came from: the last model swap of
// its object, else the last write of the key.
func conflictField(ops []sceneOp, c PoseConflict) string {
	var swap, write string
	for i, op := range ops {
		switch op := op.(type) {
		case *setInstanceModelOp:
			if op.ObjectID == c.ObjectID || op.Scope == "all_instances" && slices.Contains(op.ObjectIDs, c.ObjectID) {
				swap = fmt.Sprintf("operations[%d].model", i)
			}
		case *updateObjectsOp:
			for j, u := range op.Updates {
				switch {
				case u.ObjectID != c.ObjectID:
				case u.Pose[c.Key] != nil:
					write = fmt.Sprintf("operations[%d].updates[%d].pose.%s", i, j, c.Key)
				case u.Animation != nil && slices.Contains(u.Animation.paths(), c.Key):
					write = fmt.Sprintf("operations[%d].updates[%d].animation", i, j)
				}
			}
		case *addObjectsOp:
			for j, o := range op.Objects {
				if o.ID == c.ObjectID {
					write = fmt.Sprintf("operations[%d].objects[%d]", i, j)
				}
			}
		case *replaceObjectsOp:
			for j, o := range op.AddObjects {
				if o.ID == c.ObjectID {
					write = fmt.Sprintf("operations[%d].add_objects[%d]", i, j)
				}
			}
		}
	}
	if swap != "" {
		return swap
	}
	return write
}

// withDropIncompatiblePose has every set_instance_model the assistant sends drop
// the pose the new model cannot hold, as the editor's do (scene-pose-mode
// design「助手换模型」): the receipt's poses_cleared says what went, for the
// assistant to pass on. An operation that says otherwise is left as it is.
func withDropIncompatiblePose(ops []json.RawMessage) ([]json.RawMessage, error) {
	out := slices.Clone(ops)
	for i, raw := range ops {
		var op map[string]json.RawMessage
		var name string
		if json.Unmarshal(raw, &op) != nil || json.Unmarshal(op["op"], &name) != nil || name != "set_instance_model" {
			continue
		}
		if _, set := op["drop_incompatible_pose"]; set {
			continue
		}
		op["drop_incompatible_pose"] = json.RawMessage("true")
		var err error
		if out[i], err = json.Marshal(op); err != nil {
			return nil, err
		}
	}
	return out, nil
}
