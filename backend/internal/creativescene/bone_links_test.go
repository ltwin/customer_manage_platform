package creativescene

import (
	"encoding/json"
	"math"
	"slices"
	"testing"
)

const actorForLink = "sobj_aaaaaaaaaaaaaaaaaaaaa"
const bladeForLink = "sobj_bbbbbbbbbbbbbbbbbbbbb"

func bindingSocket(bone string) BoneSocket {
	return BoneSocket{Bone: bone, Position: []float64{0, .03, 0}, Rotation: []float64{0, 0, 0, 1}, Point: []float64{0, .28, 0}}
}
func heldForTest(b string) BoneLink {
	d := bindingSocket(b)
	return BoneLink{Mode: "follow", ActorID: actorForLink, Driver: &d}
}
func sceneForBinding(keys ...BoneLink) Scene {
	t := Transform{Position: []float64{0, 0, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
	s := newScene()
	s.Objects = []Object{
		{ID: actorForLink, Kind: KindModelInstance, Model: &ModelRef{Builtin: "body_female@1"}, Transform: t},
		{ID: bladeForLink, Kind: KindGroup, Order: 1, Transform: t, BoneLinks: keys},
	}
	return s
}
func validateTestLinks(s Scene) error {
	byID := map[string]*Object{}
	for i := range s.Objects {
		byID[s.Objects[i].ID] = &s.Objects[i]
	}
	if err := validateTree(s.Objects, byID); err != nil {
		return err
	}
	return validateBoneLinks(s.Objects, byID)
}
func TestBoneLinkReleaseAndTransfer(t *testing.T) {
	right := heldForTest("rightHand")
	right.Targets = []BoneSocket{bindingSocket("leftHand")}
	left := heldForTest("leftHand")
	left.Frame = 24
	free := BoneLink{Mode: "free", Frame: 48}
	s := sceneForBinding(right, left, free)
	second := heldForTest("rightHand")
	second.Frame = 24
	s.Objects = append(s.Objects, Object{ID: "sobj_ccccccccccccccccccccc", Order: 2, Kind: KindGroup, BoneLinks: []BoneLink{second}})
	if err := validateTestLinks(s); err != nil {
		t.Fatal(err)
	}
	s.Objects[2].BoneLinks[0].Frame = 23
	if validateTestLinks(s) == nil {
		t.Fatal("overlapping claims passed")
	}
	fixed := BoneLink{Mode: "fixed", ActorID: actorForLink, Targets: []BoneSocket{bindingSocket("leftHand"), bindingSocket("rightHand")}}
	if err := validateTestLinks(sceneForBinding(fixed)); err != nil {
		t.Fatal(err)
	}
}
func TestBoneLinkRejectsInvalidDependencies(t *testing.T) {
	cases := map[string]func(*BoneLink){
		"missing actor":    func(k *BoneLink) { k.ActorID = "sobj_xxxxxxxxxxxxxxxxxxxxx" },
		"itself":           func(k *BoneLink) { k.ActorID = bladeForLink },
		"empty fixed":      func(k *BoneLink) { k.Mode = "fixed"; k.Driver = nil },
		"unknown":          func(k *BoneLink) { k.Mode = "spring" },
		"free with target": func(k *BoneLink) { k.Mode = "free" },
		"no driver":        func(k *BoneLink) { k.Driver = nil },
		"invalid frame":    func(k *BoneLink) { k.Frame = -1 },
		"same hand":        func(k *BoneLink) { k.Targets = []BoneSocket{*k.Driver} },
		"invalid bone":     func(k *BoneLink) { k.Driver.Bone = "rightPalm22" },
		"forearm cycle": func(k *BoneLink) {
			k.Driver.Bone = "rightLowerArm"
			k.Targets = []BoneSocket{bindingSocket("rightHand")}
		},
		"not a hand": func(k *BoneLink) { k.Targets = []BoneSocket{bindingSocket("head")} },
		"bad pole": func(k *BoneLink) {
			k.Targets = []BoneSocket{bindingSocket("leftHand")}
			k.Targets[0].Pole = []float64{0, 0}
		},
		"bad point":      func(k *BoneLink) { k.Driver.Point[1] = math.NaN() },
		"bad quaternion": func(k *BoneLink) { k.Driver.Rotation[3] = 0 },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			k := heldForTest("rightHand")
			mutate(&k)
			if validateTestLinks(sceneForBinding(k)) == nil {
				t.Fatal("invalid link accepted")
			}
		})
	}
	k := heldForTest("hips")
	if validateTestLinks(sceneForBinding(k, k)) == nil {
		t.Fatal("same frame accepted")
	}
	s := sceneForBinding(k)
	s.Objects[0].ParentID = &s.Objects[1].ID
	if validateTestLinks(s) == nil {
		t.Fatal("parent cycle accepted")
	}
}
func TestBoneLinkPlacementRestore(t *testing.T) {
	s := sceneForBinding(heldForTest("head"))
	before := s
	before.Objects = slices.Clone(s.Objects)
	raw := json.RawMessage(`{"op":"update_objects","updates":[{"object_id":"` + bladeForLink + `","bone_links":[]}]}`)
	op, err := decodeOp(raw)
	if err != nil {
		t.Fatal(err)
	}
	units, err := op.touched(s, indexObjects(s.Objects))
	if err != nil || !slices.Equal(units, []string{placementUnit(bladeForLink)}) {
		t.Fatal(err, units)
	}
	if err := op.apply(nil, &s, newChangeSet()); err != nil {
		t.Fatal(err)
	}
	if len(s.Objects[1].BoneLinks) != 0 {
		t.Fatal("explicit clear not applied")
	}
	restored, _, err := restoreUnits(before, s, units)
	if err != nil {
		t.Fatal(err)
	}
	if restored.Objects[1].BoneLinks[0].Driver.Bone != "head" {
		t.Fatal("placement undo lost driver")
	}
	b, err := json.Marshal(restored.Objects[1])
	var out Object
	if err != nil || json.Unmarshal(b, &out) != nil || len(out.BoneLinks) != 1 {
		t.Fatal("did not round-trip")
	}
}
func TestBoneLinkRigWithoutPose(t *testing.T) {
	s := sceneForBinding(heldForTest("rightHand"))
	links := changedBindings(s.Objects, map[string]bool{placementUnit(bladeForLink): true})
	models := map[string]*ModelRef{actorForLink: s.Objects[0].Model}
	rig := poseRig{known: true, skeleton: true, bones: map[string]int{"rightHand": 1}, fingerprint: "new"}
	rigOf := func(ref *ModelRef) poseRig {
		if ref.Builtin == "old" {
			return poseRig{known: true, skeleton: true, fingerprint: "old"}
		}
		return rig
	}
	if err := checkBindingRigs(links, models, nil, rigOf); err != nil {
		t.Fatal(err)
	}
	rig.bones = nil
	if checkBindingRigs(links, models, nil, rigOf) == nil {
		t.Fatal("missing hand accepted")
	}
	links[actorForLink][0].Driver.Bone = "node:1"
	rig.joints = map[int]bool{1: true}
	if err := checkBindingRigs(links, models, nil, rigOf); err != nil {
		t.Fatal(err)
	}
	if checkBindingRigs(links, models, map[string]*ModelRef{actorForLink: {Builtin: "old"}}, rigOf) == nil {
		t.Fatal("node attachment transferred to unrelated rig")
	}
}

func TestBoneLinkPassiveParent(t *testing.T) {
	// A grip drives the sword. The sleeve, a light and a camera can follow
	// the same wrist without claiming the hand or changing the pose.
	grip := heldForTest("rightHand")
	grip.Targets = []BoneSocket{bindingSocket("leftHand")}
	s := sceneForBinding(grip)
	for i, kind := range []string{KindGroup, KindLight, KindCamera} {
		key := heldForTest("rightHand")
		key.Mode = "parent"
		id := []string{"sobj_ccccccccccccccccccccc", "sobj_ddddddddddddddddddddd", "sobj_eeeeeeeeeeeeeeeeeeeee"}[i]
		s.Objects = append(s.Objects, Object{ID: id, Kind: kind, Order: i + 2, BoneLinks: []BoneLink{key, {Frame: 48, Mode: "free"}}})
	}
	if err := validateTestLinks(s); err != nil {
		t.Fatal(err)
	}
	for _, mutate := range []func(*BoneLink){
		func(k *BoneLink) { k.Driver = nil },
		func(k *BoneLink) { k.Targets = []BoneSocket{bindingSocket("leftHand")} },
		func(k *BoneLink) { k.Placement = &s.Objects[0].Transform },
		func(k *BoneLink) { k.ActorID = s.Objects[2].ID },
	} {
		k := heldForTest("head")
		k.Mode = "parent"
		mutate(&k)
		if validateTestLinks(sceneForBinding(k)) == nil {
			t.Fatalf("invalid passive parent accepted: %+v", k)
		}
	}
	for _, kind := range []string{KindLight, KindCamera} {
		obj := sceneForBinding(heldForTest("leftHand"))
		obj.Objects[1].Kind = kind
		if validateTestLinks(obj) == nil {
			t.Fatalf("%s must not drive hands", kind)
		}
	}
}

func TestBoneLinkAgentReparentPlacements(t *testing.T) {
	gid := "sobj_ccccccccccccccccccccc"
	world := Transform{Position: []float64{3, 2, 1}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
	grip := heldForTest("rightHand")
	free := BoneLink{Mode: "free", Frame: 24, Placement: &world}
	fixed := BoneLink{Mode: "fixed", Frame: 48, ActorID: actorForLink, Placement: &world, Targets: []BoneSocket{*grip.Driver}}
	s := sceneForBinding(grip, free, fixed)
	group := Object{ID: gid, Kind: KindGroup, Order: 2, Transform: Transform{
		Position: []float64{1, 0, -1}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{2, 2, 2},
	}}
	s.Objects = append(s.Objects, group)
	input := json.RawMessage(`{"op":"reparent_objects","moves":[{"object_id":"` + bladeForLink + `","parent_id":"` + gid + `"}]}`)
	ops, err := resolveReparent([]json.RawMessage{input}, s)
	if err != nil {
		t.Fatal(err)
	}
	op, err := decodeOp(ops[0])
	if err != nil {
		t.Fatal(err)
	}
	if err := op.apply(nil, &s, newChangeSet()); err != nil {
		t.Fatal(err)
	}
	if err := validateTestLinks(s); err != nil {
		t.Fatal(err)
	}
	keys := s.Objects[1].BoneLinks
	if keys[0].Driver.Bone != "rightHand" || keys[0].Placement != nil {
		t.Fatal("bone socket changed")
	}
	for _, k := range keys[1:] {
		if k.Placement == nil || !slices.Equal(k.Placement.Position, []float64{1, 1, 1}) || k.Placement.Scale[0] != .5 {
			t.Fatalf("placement at frame %d = %+v", k.Frame, k.Placement)
		}
	}
	if world.Position[0] != 3 {
		t.Fatal("mutated source")
	}
	if err := (move{BoneLinks: &keys}).apply(&s.Objects[1], newChangeSet()); err == nil {
		t.Fatal("accepted link writes without a placement move")
	}
}
