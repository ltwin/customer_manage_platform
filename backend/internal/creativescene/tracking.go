package creativescene

import (
	"encoding/json"
	"slices"
)

// TrackPoint offsets are physical metres in the target's root axes. Bending
// a neck moves its anchor without rotating a photographer's feather offset.
type TrackPoint struct {
	ObjectID string    `json:"object_id"`
	Bone     string    `json:"bone,omitempty"`
	Offset   []float64 `json:"offset_m,omitempty"`
}

// Tracking is a placement channel. An empty key means free. The camera's
// depth target does not depend on the aim target or change its direction.
type Tracking struct {
	Target         *TrackPoint `json:"target,omitempty"`
	Focus          *TrackPoint `json:"focus,omitempty"`
	Mode           string      `json:"mode,omitempty"`
	Axis           string      `json:"axis,omitempty"`
	Disabled       bool        `json:"disabled,omitempty"`
	Influence      *float64    `json:"influence,omitempty"`
	Roll           float64     `json:"roll_deg,omitempty"`
	Anchor         []float64   `json:"anchor,omitempty"`
	Origin         []float64   `json:"origin_m,omitempty"`
	Basis          []float64   `json:"basis,omitempty"`
	RotationOffset []float64   `json:"rotation_offset,omitempty"`
}

func (t *Tracking) empty() bool { return t == nil || (t.Target == nil && t.Focus == nil) }

func (t *Tracking) check(o *Object, byID map[string]*Object) error {
	if t == nil {
		return nil
	}
	for _, point := range []*TrackPoint{t.Target, t.Focus} {
		if point == nil {
			continue
		}
		if !objectIDPattern.MatchString(point.ObjectID) || point.ObjectID == o.ID {
			return invalid("请选择其他物件作为目标")
		}
		dst := byID[point.ObjectID]
		if point.Bone != "" && (!validPoseKey(point.Bone) || (dst != nil && dst.Kind != KindModelInstance)) {
			return invalid("跟踪部位须为目标模型上的骨骼")
		}
		if point.Offset != nil && !validContact(point.Offset) {
			return invalid("跟踪偏移须为三个有效米数")
		}
	}
	if t.Target == nil && (t.Mode != "" || t.Origin != nil || t.Basis != nil) {
		return invalid("跟踪缺少目标")
	}
	if t.Mode != "" && t.Mode != "damped" && t.Mode != "upright" {
		return invalid("未知朝向跟踪方式")
	}
	if t.Mode == "" && (t.Anchor != nil || t.Axis != "" || t.RotationOffset != nil || t.Roll != 0) {
		return invalid("请先指定跟踪朝向")
	}
	if !slices.Contains([]string{"", "x", "y", "z", "-x", "-y", "-z"}, t.Axis) ||
		((o.Kind == KindLight || o.Kind == KindCamera) && t.Axis != "" && t.Axis != "-z") {
		return invalid("跟踪轴无效，摄影机和灯具使用 -Z")
	}
	if t.Mode != "" && o.Light != nil && o.Light.Type == "point" {
		return invalid("全向点光源没有照射方向")
	}
	if o.Kind != KindCamera && (t.Anchor != nil || t.Focus != nil) {
		return invalid("只有摄影机有构图和对焦目标")
	}
	if t.Anchor != nil && (len(t.Anchor) != 2 || !in(t.Anchor[0], 0, 1) || !in(t.Anchor[1], 0, 1)) {
		return invalid("构图锚点须在画框内")
	}
	if t.Influence != nil && !in(*t.Influence, 0, 1) || !in(t.Roll, -360, 360) {
		return invalid("约束权重或滚转角超出范围")
	}
	if t.Origin != nil && !validContact(t.Origin) {
		return invalid("无效的跟随原点")
	}
	for _, r := range [][]float64{t.Basis, t.RotationOffset} {
		if r != nil && validateTransform(Transform{Position: []float64{0, 0, 0}, Rotation: r, Scale: []float64{1, 1, 1}}) != nil {
			return invalid("跟踪旋转须为单位四元数")
		}
	}
	return nil
}

// A relation on another cut cannot form a cycle here. Check only the
// boundaries of step channels, including the extrapolated first key.
func validateTracking(objects []Object, byID map[string]*Object) error {
	if !slices.ContainsFunc(objects, func(o Object) bool { return o.Tracking != nil || len(o.Animation["tracking"].Keys) > 0 }) {
		return nil
	}
	type edge struct {
		owner, to string
		bone      bool
	}
	changes := map[int][]edge{}
	active := map[string]string{}
	bone := map[string]string{}
	for i := range objects {
		o := &objects[i]
		if err := o.Tracking.check(o, byID); err != nil {
			return err
		}
		if !o.Tracking.empty() && o.Tracking.Target != nil {
			active[o.ID] = o.Tracking.Target.ObjectID
		}
		for j, k := range o.Animation["tracking"].Keys {
			var t Tracking
			if err := json.Unmarshal(k.Value, &t); err != nil {
				return invalid("无效的跟踪关键帧")
			}
			if err := t.check(o, byID); err != nil {
				return err
			}
			to := ""
			if t.Target != nil {
				to = t.Target.ObjectID
			}
			at := k.Frame
			if j == 0 {
				at = 0
			}
			changes[at] = append(changes[at], edge{o.ID, to, false})
		}
		for _, k := range o.BoneLinks {
			changes[k.Frame] = append(changes[k.Frame], edge{o.ID, k.ActorID, true})
		}
	}
	frames := []int{0}
	for f := range changes {
		if f != 0 {
			frames = append(frames, f)
		}
	}
	slices.Sort(frames)
	for _, f := range frames {
		for _, e := range changes[f] {
			if e.bone {
				bone[e.owner] = e.to
			} else {
				active[e.owner] = e.to
			}
		}
		if err := checkTrackGraph(byID, active, bone, f); err != nil {
			return err
		}
	}
	return nil
}

func checkTrackGraph(objects map[string]*Object, active, bone map[string]string, frame int) error {
	visiting := make(map[string]uint8)
	var visit func(string) bool
	visit = func(id string) bool {
		o := objects[id]
		if o == nil {
			return true
		}
		if s := visiting[id]; s != 0 {
			return s == 2
		}
		visiting[id] = 1
		if o.ParentID != nil && !visit(*o.ParentID) || !visit(active[id]) || !visit(bone[id]) {
			return false
		}
		visiting[id] = 2
		return true
	}
	for id, to := range active {
		if to == "" {
			continue
		}
		if bone[id] != "" {
			return invalid("第 %d 帧该物件已由骨骼驱动，请先解除绑定", frame)
		}
		if !visit(id) {
			return invalid("第 %d 帧存在循环跟踪，请检查父级与跟踪目标", frame)
		}
	}
	return nil
}

// Like object focus, a deleted target can be restored by undo. Reject
// invented references on write without blocking edits to an orphaned shot.
func checkNewTrackTargets(before, after []Object) error {
	byID := indexObjects(after)
	previous := indexObjects(before)
	for i := range after {
		o := &after[i]
		for id := range trackingRefs(o) {
			if _, ok := byID[id]; ok {
				continue
			}
			j, ok := previous[o.ID]
			if !ok || !trackingRefs(&before[j])[id] {
				return invalid("跟踪目标已移除，请重新选择")
			}
		}
	}
	return nil
}

func trackingRefs(o *Object) map[string]bool {
	if o.Tracking == nil && len(o.Animation["tracking"].Keys) == 0 {
		return nil
	}
	refs := map[string]bool{}
	add := func(t *Tracking) {
		if t == nil {
			return
		}
		if t.Target != nil {
			refs[t.Target.ObjectID] = true
		}
		if t.Focus != nil {
			refs[t.Focus.ObjectID] = true
		}
	}
	add(o.Tracking)
	for _, k := range o.Animation["tracking"].Keys {
		var t Tracking
		if json.Unmarshal(k.Value, &t) == nil {
			add(&t)
		}
	}
	return refs
}
