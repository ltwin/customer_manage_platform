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
