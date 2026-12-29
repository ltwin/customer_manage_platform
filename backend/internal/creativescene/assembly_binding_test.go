package creativescene

import "testing"

func TestAssemblyBindingAtFrame(t *testing.T) {
	sword := Object{ID: "sword", Name: "剑", BoneLinks: []BoneLink{
		{Frame: 2, Mode: "follow", ActorID: "actor", Driver: &BoneSocket{Bone: "rightHand"}, Targets: []BoneSocket{{Bone: "leftHand"}}},
		{Frame: 8, Mode: "free"},
	}}
	scene := Scene{Objects: []Object{sword, {ID: "actor"}}}
	snap := assemblyFrame(scene, 6)
	if checkAssemblyBindings(snap.Objects) != nil || checkAssemblyBindings(snap.Objects[:1]) == nil {
		t.Fatal("missing actor was silently accepted")
	}
	packed := assemblyBinding(snap.Objects[0], map[string]string{"actor": "o_1"})
	if packed == nil || packed.ActorLocalID != "o_1" {
		t.Fatal("no internal reference")
	}
	unpacked := unpackAssemblyBinding(packed, map[string]string{"o_1": "newActor"})
	if len(unpacked) != 1 || unpacked[0].ActorID != "newActor" || unpacked[0].Frame != 0 || unpacked[0].Driver.Bone != "rightHand" || unpacked[0].Targets[0].Bone != "leftHand" {
		t.Fatal(unpacked)
	}
	if len(assemblyFrame(scene, 0).Objects[0].BoneLinks) != 0 || len(assemblyFrame(scene, 8).Objects[0].BoneLinks) != 0 || len(scene.Objects[0].BoneLinks) != 2 {
		t.Fatal("snapshot retained inactive bindings or mutated source")
	}
}
