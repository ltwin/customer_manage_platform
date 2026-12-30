package creativescene

import (
	"encoding/json"
	"slices"
	"testing"
)

func trackingKey(frame int, to string) Key {
	t := Tracking{}
	if to != "" {
		t.Mode = "damped"
		t.Target = &TrackPoint{ObjectID: to}
	}
	data, err := json.Marshal(t)
	if err != nil {
		panic(err)
	}
	return Key{Frame: frame, Interp: interpConstant, Value: data}
}
func TestTrackingKeysAndDependencies(t *testing.T) {
	s := sceneForBinding()
	a, b := &s.Objects[0], &s.Objects[1]
	a.Animation = map[string]Channel{"tracking": {Keys: []Key{trackingKey(0, b.ID), trackingKey(24, "")}}}
	b.Animation = map[string]Channel{"tracking": {Keys: []Key{trackingKey(0, ""), trackingKey(24, a.ID)}}}
	if err := Validate(s); err != nil {
		t.Fatal(err)
	}
	if !EvaluateAt(s, 23).Objects[1].Tracking.empty() || EvaluateAt(s, 24).Objects[1].Tracking.Target.ObjectID != a.ID || b.Tracking != nil {
		t.Fatal("cut domain")
	}
	b.Animation["tracking"].Keys[1].Frame = 23
	if Validate(s) == nil {
		t.Fatal("cycle spanning one frame")
	}
	b.Animation = nil
	b.ParentID = &a.ID
	if Validate(s) == nil {
		t.Fatal("parent cycle")
	}
	b.ParentID = nil
	b.BoneLinks = []BoneLink{heldForTest("head")}
	if Validate(s) == nil {
		t.Fatal("bone cycle")
	}
}
func TestTrackingWriteRestore(t *testing.T) {
	s := sceneForBinding()
	raw := json.RawMessage(`{"op":"update_objects","updates":[{"object_id":"` + bladeForLink + `","tracking":{"mode":"damped","target":{"object_id":"` + actorForLink + `","bone":"head","offset_m":[0,0,0.3]},"roll_deg":-18}}]}`)
	op, err := decodeOp(raw)
	if err != nil {
		t.Fatal(err)
	}
	units, err := op.touched(s, indexObjects(s.Objects))
	if err != nil || !slices.Equal(units, []string{placementUnit(bladeForLink)}) {
		t.Fatal(err, units)
	}
	before := s
	before.Objects = slices.Clone(s.Objects)
	if err := op.apply(nil, &s, newChangeSet()); err != nil {
		t.Fatal(err)
	}
	if err := Validate(s); err != nil {
		t.Fatal(err)
	}
	if s.Objects[1].Tracking.Target.Offset[2] != .3 {
		t.Fatal("offset lost")
	}
	restored, _, err := restoreUnits(before, s, units)
	if err != nil || restored.Objects[1].Tracking != nil {
		t.Fatal("restore", err)
	}
	if checkNewTrackTargets(nil, s.Objects[1:]) == nil || checkNewTrackTargets(s.Objects, s.Objects[1:]) != nil {
		t.Fatal("dangling target policy")
	}
	stored, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	var copy Scene
	if err = json.Unmarshal(stored, &copy); err != nil || copy.Objects[1].Tracking.Roll != -18 {
		t.Fatal(err)
	}
}
func TestTrackingRejectMalformed(t *testing.T) {
	s := sceneForBinding()
	for _, mutate := range []func(*Tracking){
		func(c *Tracking) { c.Target.ObjectID = bladeForLink }, func(c *Tracking) { c.Target.Bone = "fake" },
		func(c *Tracking) { c.Anchor = []float64{0, 1} }, func(c *Tracking) { c.Axis = "w" },
		func(c *Tracking) { c.Target.Offset = []float64{1} }, func(c *Tracking) { c.RotationOffset = []float64{0, 0, 0, 0} },
		func(c *Tracking) { c.Mode = "drift" }, func(c *Tracking) { c.Roll = 400 },
	} {
		key := &Tracking{Mode: "damped", Target: &TrackPoint{ObjectID: actorForLink}}
		mutate(key)
		s.Objects[1].Tracking = key
		if Validate(s) == nil {
			t.Fatalf("accepted %#v", key)
		}
	}
}

func TestTrackingFixtureDirection(t *testing.T) {
	scene := sceneForBinding()
	owner, hero := &scene.Objects[1], &scene.Objects[0]
	owner.Kind = KindLight
	key := &Tracking{Mode: "upright", Target: &TrackPoint{ObjectID: hero.ID, Bone: "rightShoulder"}, Roll: 65}
	byID := map[string]*Object{hero.ID: hero, owner.ID: owner}
	for _, typ := range []string{"area", "spot", "directional", "point"} {
		owner.Light = &Light{Type: typ}
		if err := key.check(owner, byID); (err != nil) != (typ == "point") {
			t.Errorf("light %s direction validation: %v", typ, err)
		}
	}
	owner.Light = &Light{Type: "spot"}
	key.Axis = "x"
	if err := key.check(owner, byID); err == nil {
		t.Error("allowed a sideways spotlight axis")
	}
}

func TestTrackingRenderScope(t *testing.T) {
	s := sceneForBinding()
	useDOF := true
	s.Objects[1].Kind = KindCamera
	s.Objects[1].Camera = &Camera{DepthOfField: &useDOF}
	s.Objects[1].Model = nil
	// The light is out of the clay pass until it becomes a target.
	s.Objects[0].Kind = KindLight
	s.Objects[0].Light = &Light{Type: "spot"}
	s.Objects[0].Model = nil
	fp := func(pass string) string {
		v, ok := Fingerprint(s, bladeForLink, pass)
		if !ok {
			t.Fatal("missing test camera")
		}
		return v
	}
	clay, line := fp(PassClay), fp(PassLine)
	link := &TrackPoint{ObjectID: actorForLink}
	s.Objects[1].Tracking = &Tracking{Focus: link}
	if clay == fp(PassClay) || line != fp(PassLine) {
		t.Fatal("focus should not affect line art")
	}
	tether := &Tracking{Mode: "upright", Target: link}
	s.Objects[1].Tracking = tether
	aim := fp(PassLine)
	if line == aim {
		t.Fatal("unchanged after adding aim")
	}
	s.Objects[0].Transform.Position = []float64{1, 3, 8}
	if fp(PassLine) == aim {
		t.Fatal("ignored a non-drawn target")
	}
	tether.Disabled = true
	if fp(PassLine) != line || fp(PassClay) != clay {
		t.Fatal("disabled aim included in hash")
	}
}
