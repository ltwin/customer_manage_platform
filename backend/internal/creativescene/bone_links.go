package creativescene

import (
	"cmp"
	"slices"
)

type BoneSocket struct {
	Bone         string    `json:"bone"`
	Point        []float64 `json:"point"`
	Position     []float64 `json:"position"`
	Rotation     []float64 `json:"rotation"`
	Pole         []float64 `json:"pole,omitempty"`
	PositionOnly bool      `json:"position_only,omitempty"`
	GripAxis     string    `json:"grip_axis,omitempty"`
}

// BoneLink is a discrete change of attachment. A free step releases the
// object without erasing earlier shots. These are placement-unit data.
type BoneLink struct {
	Frame     int          `json:"frame"`
	Mode      string       `json:"mode"`
	ActorID   string       `json:"actor_id,omitempty"`
	Driver    *BoneSocket  `json:"driver,omitempty"`
	Targets   []BoneSocket `json:"targets,omitempty"`
	Placement *Transform   `json:"placement,omitempty"`
}

func validContact(v []float64) bool {
	return len(v) == 3 && allFinite(v) && !slices.ContainsFunc(v, func(x float64) bool { return !in(x, -maxPositionM, maxPositionM) })
}
func validSocket(s BoneSocket) bool {
	return slices.Contains([]string{"", "x", "y", "z", "-x", "-y", "-z"}, s.GripAxis) && validPoseKey(s.Bone) && validContact(s.Point) && (s.Pole == nil || validContact(s.Pole)) &&
		validateTransform(Transform{Position: s.Position, Rotation: s.Rotation, Scale: []float64{1, 1, 1}}) == nil
}
func (k BoneLink) check(o Object, byID map[string]*Object) error {
	if k.Placement != nil {
		if err := validateTransform(*k.Placement); err != nil {
			return err
		}
	}
	if k.Mode == "free" {
		if k.Driver != nil || k.ActorID != "" || len(k.Targets) > 0 {
			return invalid("松开后不能再指定骨骼或手部目标")
		}
		return nil
	}
	if k.Mode != "parent" && (o.Kind == KindCamera || o.Kind == KindLight) {
		return invalid("灯光和摄像机只能跟随骨骼或解除关系")
	}
	if !k.validDirection() {
		return invalid("请检查骨骼父级、握持或接触的驱动方向")
	}
	if err := k.validateActor(o, byID); err != nil {
		return err
	}
	return k.checkSockets()
}

func (k BoneLink) validDirection() bool {
	switch k.Mode {
	case "parent":
		return k.Driver != nil && len(k.Targets) == 0
	case "follow":
		return k.Driver != nil && len(k.Targets) <= 1
	case "fixed":
		return k.Driver == nil && len(k.Targets) > 0 && len(k.Targets) <= 2
	default:
		return false
	}
}

func (k BoneLink) validateActor(o Object, byID map[string]*Object) error {
	actor := byID[k.ActorID]
	if actor == nil || actor.Kind != KindModelInstance || actor.Model == nil || actor.ID == o.ID {
		return invalid("请指定同场景中独立的骨架模型")
	}
	for p := actor; p != nil; p = parentOfLink(p, byID) {
		if p.ID == o.ID || len(p.BoneLinks) > 0 {
			return invalid("骨架不能由绑定物件驱动，请先解除依赖")
		}
	}
	return nil
}

func (k BoneLink) checkSockets() error {
	if k.Driver != nil && k.Placement != nil {
		return invalid("骨骼跟随与固定位置不能同时生效")
	}
	if k.Driver != nil && (!validSocket(*k.Driver) || k.Driver.PositionOnly || k.Driver.Pole != nil) {
		return invalid("骨骼或挂点偏移无效")
	}
	if k.Driver != nil && len(k.Targets) > 0 && (len(k.Targets) > 1 || (k.Driver.Bone != "leftHand" && k.Driver.Bone != "rightHand")) {
		return invalid("双手握持必须由一只主手带动物件")
	}
	for _, h := range k.Targets {
		if h.Bone != "leftHand" && h.Bone != "rightHand" || !validSocket(h) {
			return invalid("手部目标无效")
		}
	}
	return nil
}

func parentOfLink(o *Object, byID map[string]*Object) *Object {
	if o.ParentID == nil {
		return nil
	}
	return byID[*o.ParentID]
}

// No hand can both drive an object and be solved back from it, or
// receive two IK goals. Compare time intervals, not just the first frame.
type armUse struct {
	from, until int
}

func validateBoneLinks(objects []Object, byID map[string]*Object) error {
	var claims map[string][]armUse
	for _, o := range objects {
		if len(o.BoneLinks) == 0 {
			continue
		}
		if claims == nil {
			claims = make(map[string][]armUse)
		}
		if err := claimHands(o, byID, claims); err != nil {
			return err
		}
	}
	return checkArmClaims(claims)
}
func claimHands(o Object, byID map[string]*Object, claims map[string][]armUse) error {
	previous := -1
	for i, k := range o.BoneLinks {
		if k.Frame <= previous || k.Frame > maxFrame {
			return invalid("物件 %s 的绑定帧须按 0…%d 严格递增", o.ID, maxFrame)
		}
		previous = k.Frame
		if err := k.check(o, byID); err != nil {
			return invalid("物件 %s 第 %d 帧：%v", o.ID, k.Frame, err)
		}
		// Rigid children read the final pose without owning an IK slot.
		if k.Mode == "parent" || k.Mode == "free" {
			continue
		}
		until := maxFrame + 1
		if i+1 < len(o.BoneLinks) {
			until = o.BoneLinks[i+1].Frame
		}
		claim := func(bone string) {
			key := k.ActorID + "/" + bone
			claims[key] = append(claims[key], armUse{k.Frame, until})
		}
		if k.Driver != nil && (k.Driver.Bone == "leftHand" || k.Driver.Bone == "rightHand") {
			claim(k.Driver.Bone)
		}
		for _, h := range k.Targets {
			claim(h.Bone)
		}
	}
	return nil
}
func checkArmClaims(claims map[string][]armUse) error {
	for _, spans := range claims {
		slices.SortFunc(spans, func(a, b armUse) int { return cmp.Compare(a.from, b.from) })
		for i := 1; i < len(spans); i++ {
			if spans[i].from < spans[i-1].until {
				return invalid("第 %d 帧同一只手已有握持关系，请先松开", spans[i].from)
			}
		}
	}
	return nil
}

// Even when the character has no pose yet the referenced bone must exist.
// Recheck on user model changes, but leave unrelated placements untouched.
func changedBindings(objects []Object, changed map[string]bool) map[string][]BoneLink {
	var out map[string][]BoneLink
	for _, o := range objects {
		for _, k := range o.BoneLinks {
			if k.ActorID == "" || (!changed[placementUnit(o.ID)] && !changed[contentUnit(k.ActorID)]) {
				continue
			}
			if out == nil {
				out = make(map[string][]BoneLink)
			}
			out[k.ActorID] = append(out[k.ActorID], k)
		}
	}
	return out
}

func checkBindingRigs(active map[string][]BoneLink, models, before map[string]*ModelRef, rigOf func(*ModelRef) poseRig) error {
	for id, keys := range active {
		ref := models[id]
		if ref == nil {
			return invalid("绑定的人物不存在，请重新选择")
		}
		rig := rigOf(ref)
		if !rig.known || !rig.skeleton {
			return invalid("模型 %s 缺少可用骨架，请先解除绑定", id)
		}
		swapped := false
		if old := before[id]; old != nil && *old != *ref {
			prev := rigOf(old)
			swapped = !prev.known || prev.fingerprint != rig.fingerprint
		}
		has := func(bone string) bool {
			if _, node := poseNode(bone); node {
				return rig.takes(bone, swapped)
			}
			_, ok := rig.bones[bone]
			return ok
		}
		for _, k := range keys {
			if k.Driver != nil && !has(k.Driver.Bone) {
				return invalid("第 %d 帧的人物骨架不支持挂点 %s，请重新指定骨骼", k.Frame, k.Driver.Bone)
			}
			for _, target := range k.Targets {
				if !has(target.Bone) {
					return invalid("第 %d 帧的人物缺少 %s 骨骼", k.Frame, target.Bone)
				}
			}
		}
	}
	return nil
}
