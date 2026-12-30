package creativescene

import (
	"encoding/json"
	"testing"
)

func TestFixtureNativeIdentity(t *testing.T) {
	l := Light{Type: "area"}
	if err := completeLight(&l); err != nil {
		t.Fatal(err)
	}
	if l.Fixture != nil || !lightComplete(l) {
		t.Fatal("legacy emitter unexpectedly needs a fixture")
	}
	unused := 0.2
	wrong := l
	wrong.RadiusM = &unused
	if err := checkLightFields(&wrong); err == nil || err.Error() != "面光源没有字段 radius_m，可用字段：type、color、intensity、cast_shadow、shape、width、height、fixture" {
		t.Fatal("area light must also advertise fixture", err)
	}
	f := &LightFixture{Head: "studio", Modifier: "octa", Grid: 40}
	next, err := mergeLight(l, lightPatch{Fixture: f}, 1, 1)
	if err != nil {
		t.Fatal(err)
	}
	power := 30.0
	changed, err := mergeLight(next, lightPatch{Intensity: &power}, 1, 1)
	if err != nil || changed.Fixture != f || *changed.Intensity != 30 || l.Fixture != nil {
		t.Fatal(err, changed)
	}
	for _, kind := range []string{"point", "directional", "spot"} {
		if _, err := mergeLight(next, lightPatch{Type: &kind, Fixture: f}, 1, 1); err == nil {
			t.Error(kind)
		}
		got, err := mergeLight(next, lightPatch{Type: &kind}, 1, 1)
		if err != nil || got.Fixture != nil {
			t.Error(kind, err)
		}
	}
}

func TestFixtureKeyAndCompatibility(t *testing.T) {
	spec := lookupChannel("light.fixture")
	for _, invalid := range []string{
		`{"head":"studio","modifier":"nova_box"}`,
		`{"head":"nova","modifier":"nova_box","grid":40}`,
		`{"head":"studio","modifier":"octa","grid":25}`,
		`{"head":"studio","modifier":"dish","cloth":2}`,
		`{"head":"studio","modifier":"bare","invented":true}`,
		`{"head":"custom","modifier":"custom"}`,
		`{"head":"none","modifier":"none","gel":"red"}`,
		`{"head":"studio","modifier":"strip","profile":{"samples":[],"peak_cd":1,"label":"A"}}`,
	} {
		if err := checkKeyShape(spec, key(0, invalid, interpConstant)); err == nil {
			t.Errorf("accepted %s", invalid)
		}
	}
	a := key(0, `{"head":"studio","modifier":"dish","grid":25}`, interpConstant)
	b := key(4, `{"head":"none","modifier":"none"}`, interpConstant)
	for _, k := range []Key{a, b} {
		if err := checkKeyShape(spec, k); err != nil {
			t.Fatal(err)
		}
		k.Interp = interpLinear
		if err := checkKeyShape(spec, k); err == nil {
			t.Fatal("interpolated attachment")
		}
	}
	o := groupAt(1)
	o.Kind = KindLight
	o.Light = &Light{Type: "area"}
	if err := completeLight(o.Light); err != nil {
		t.Fatal(err)
	}
	raw, err := baseValue(o, spec)
	if err != nil || !jsonEqual(raw, b.Value) {
		t.Error(string(raw), err)
	}
	o.Animation = map[string]Channel{"light.fixture": {Keys: []Key{a, b}}}
	scene := Scene{Objects: []Object{o}}
	for frame, want := range map[int]string{0: "dish", 3: "dish", 4: "none", 8: "none"} {
		result := EvaluateAt(scene, frame)
		if got := result.Objects[0].Light.Fixture; got == nil || got.Modifier != want {
			t.Fatal(frame, got)
		}
	}
	if o.Light.Fixture != nil {
		t.Fatal("mutated original light")
	}
}

func TestFixtureCustomSamples(t *testing.T) {
	samples := make([]uint16, 37*91)
	samples[0] = 65535
	samples[36*91] = 65535
	fixture := LightFixture{Head: "custom", Modifier: "custom", Profile: &Photometry{Label: "test", PeakCD: 44, Samples: samples}}
	data, err := json.Marshal(fixture)
	if err != nil {
		t.Fatal(err)
	}
	if err := checkKeyShape(lookupChannel("light.fixture"), key(1, string(data), interpConstant)); err != nil {
		t.Fatal(err)
	}
	samples[0] = 0
	if fixture.validate() == nil {
		t.Fatal("open seam")
	}
}

func TestFixtureAgentHints(t *testing.T) {
	f := LightFixture{Head: "custom", Modifier: "custom", Gel: "amber"}
	if !f.ValidHint() || f.validate() == nil {
		t.Fatal("the summary is valid for the assistant only")
	}
	f.Grid = 40
	if f.ValidHint() {
		t.Fatal("an imported profile cannot take a grid")
	}
	f.Grid = 0
	samples := make([]uint16, 37*91)
	samples[0], samples[36*91] = 65535, 65535
	f.Profile = &Photometry{Label: "private", PeakCD: 4200, Samples: samples}
	if f.ValidHint() || f.validate() != nil {
		t.Fatal("a full profile belongs to the scene only")
	}
	data := mustJSON(f)
	k := key(2, string(data), interpConstant)
	tracks := map[string]Channel{"light.fixture": {Keys: []Key{k}}, "light.intensity": {Keys: []Key{key(0, "4", interpLinear)}}}
	before := mustJSON(tracks)
	hints := fixtureHints(tracks)
	summary := hints["light.fixture"].Keys[0]
	if summary.Frame != 2 || !jsonEqual(summary.Value, json.RawMessage(`{"head":"custom","modifier":"custom","gel":"amber"}`)) {
		t.Fatal("incorrect assistant summary")
	}
	if !jsonEqual(before, mustJSON(tracks)) || len(hints) != 2 {
		t.Fatal("summary changed scene data or dropped another channel")
	}
}

func TestGodoxPowerOnNativeFrame(t *testing.T) {
	spec := lookupChannel("light.fixture")
	for _, tc := range []struct {
		v  string
		ok bool
	}{
		{`{"head":"ad200","modifier":"h200","flash_thirds":0}`, true},
		{`{"head":"ad200","modifier":"reflector","flash_thirds":-21}`, true},
		{`{"head":"ad400pro","modifier":"deep120","flash_thirds":-24,"cloth":1,"grid":50}`, true},
		{`{"head":"ad200","modifier":"octa60","flash_thirds":-22}`, false},
		{`{"head":"ad400pro","modifier":"h200","flash_thirds":-20}`, false},
		{`{"head":"ad400pro","modifier":"octa","flash_thirds":1}`, false},
		{`{"head":"flash","modifier":"octa","flash_thirds":-3}`, false},
		{`{"head":"ad200","modifier":"reflector","flash_thirds":-1.1}`, false},
	} {
		if err := checkKeyShape(spec, key(0, tc.v, interpConstant)); (err == nil) != tc.ok {
			t.Errorf("invalid acceptance for %s, %v", tc.v, err)
		}
	}
}

func TestFlashCalibrationBelongsToKit(t *testing.T) {
	step := -12
	ref := FlashCalibration{Setup: "ad400pro/octa/40/2/clear", DistanceM: 2, ISO: 100, FStop: 4, FlashThirds: &step}
	kit := LightFixture{Head: "ad400pro", Modifier: "octa", Grid: 40, Calibration: &ref}
	if err := kit.validate(); err != nil {
		t.Fatal(err)
	}
	for _, key := range []func(*LightFixture){
		func(k *LightFixture) { k.Head = "ad200" },
		func(k *LightFixture) { k.Grid = 30 },
		func(k *LightFixture) { k.Gel = "red" },
		func(k *LightFixture) { k.Calibration.ISO = 0 },
		func(k *LightFixture) { k.Calibration.FlashThirds = nil },
		func(k *LightFixture) { k.Calibration.Setup = "ad400pro/strip/40/2/clear" },
	} {
		c, k := ref, kit
		k.Calibration = &c
		key(&k)
		if k.validate() == nil {
			t.Fatalf("accepted mismatch %+v", k)
		}
	}
}
