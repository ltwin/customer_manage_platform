package creativescene

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
)

// A camera stored before the depth of field fields existed fingerprints the
// same as once a write has stored its defaults: decodeScene completes it.
func TestOldCameraFingerprintsLikeACompletedOne(t *testing.T) {
	scene := func(camera string) creativecontent.Payload {
		raw := `{"environment":{"sky":{"kind":"color","color":"#000000"},"ambient":{"color":"#ffffff","intensity":0.4},"fog":null},
			"render":{"mode":"clay"},"objects":[{"id":"sobj_000000000000000000001","kind":"camera","name":"","parent_id":null,"order":0,
			"transform":{"position":[0,1,5],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"camera":` + camera + `}]}`
		return creativecontent.Payload{Scene: json.RawMessage(raw)}
	}
	old, err := decodeScene(scene(`{"focal_mm":35,"sensor_mm":[36,24],"aspect":"3:2","near":0.1,"far":1000,"label":""}`))
	if err != nil {
		t.Fatal(err)
	}
	full, err := decodeScene(scene(`{"focal_mm":35,"sensor_mm":[36,24],"aspect":"3:2","near":0.1,"far":1000,"label":"",
		"depth_of_field":false,"f_stop":2.8,"focus":10,"focus_object_id":""}`))
	if err != nil {
		t.Fatal(err)
	}
	for _, pass := range Passes {
		a, okA := Fingerprint(old, "sobj_000000000000000000001", pass)
		b, okB := Fingerprint(full, "sobj_000000000000000000001", pass)
		if !okA || !okB || a != b {
			t.Fatalf("%s: %s vs %s", pass, a, b)
		}
	}
}

// bigScene is a scene at the object limit with one camera, as a payload.
func bigScene(tb testing.TB) (creativecontent.Payload, string) {
	tb.Helper()
	camera := "sobj_000000000000000000001"
	objects := []string{`{"id":"` + camera + `","kind":"camera","name":"","parent_id":null,"order":0,
		"transform":{"position":[0,1,5],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,
		"camera":{"focal_mm":35,"sensor_mm":[36,24],"aspect":"3:2","near":0.1,"far":1000,"label":""}}`}
	for i := 1; i < 2000; i++ {
		id := fmt.Sprintf("sobj_%021d", i+1)
		objects = append(objects, fmt.Sprintf(`{"id":%q,"kind":"primitive","name":"","parent_id":null,"order":%d,
			"transform":{"position":[%d,0,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,
			"primitive":{"builtin":"box@1","params":{"width":1,"height":1,"depth":1}},"material_slots":{}}`, id, i, i))
	}
	raw := `{"environment":{"sky":{"kind":"color","color":"#000000"},"ambient":{"color":"#ffffff","intensity":0.4},"fog":null},
		"render":{"mode":"clay"},"objects":[` + strings.Join(objects, ",") + `]}`
	if _, err := decodeScene(creativecontent.Payload{Scene: json.RawMessage(raw)}); err != nil {
		tb.Fatal(err)
	}
	return creativecontent.Payload{Scene: json.RawMessage(raw)}, camera
}

// Every re-export adds nodes for the same (scene, camera, pass); the check
// fingerprints each of those once, so 48 such nodes cost about what one does.
func TestFreshnessFingerprintsEachShotOnce(t *testing.T) {
	payload, camera := bigScene(t)
	sc, err := decodeScene(payload)
	if err != nil {
		t.Fatal(err)
	}
	fp, _ := Fingerprint(sc, camera, "clay")
	current := map[string]creativecontent.Revision{"cwdoc_big": {Payload: payload}}
	sources := func(n int) []creativecanvas.ExportSource {
		out := make([]creativecanvas.ExportSource, n)
		for i := range out {
			out[i] = creativecanvas.ExportSource{NodeID: fmt.Sprintf("cwnode_%d", i), DocumentID: "cwdoc_big", CameraObjectID: camera, Pass: "clay", Fingerprint: fp}
		}
		return out
	}
	one, many := sources(1), sources(48)
	if states := (Freshness{}).Check(many, current); states["cwnode_47"] != creativecanvas.BasedOnCurrent {
		t.Fatalf("states %v", states)
	}
	a := testing.AllocsPerRun(5, func() { Freshness{}.Check(one, current) })
	b := testing.AllocsPerRun(5, func() { Freshness{}.Check(many, current) })
	if b > a*1.2 {
		t.Fatalf("48 nodes of one shot allocate %.0f times, one node %.0f: fingerprints are not shared", b, a)
	}
}

// A canvas read at the limits: a 2000-object scene and 48 export nodes.
func BenchmarkFreshnessCheck(b *testing.B) {
	payload, camera := bigScene(b)
	sc, _ := decodeScene(payload)
	current := map[string]creativecontent.Revision{"cwdoc_big": {Payload: payload}}
	var sources []creativecanvas.ExportSource
	for i := range 48 {
		pass := Passes[i%2]
		fp, _ := Fingerprint(sc, camera, pass)
		sources = append(sources, creativecanvas.ExportSource{NodeID: fmt.Sprintf("cwnode_%d", i), DocumentID: "cwdoc_big", CameraObjectID: camera, Pass: pass, Fingerprint: fp})
	}
	b.ReportAllocs()
	for b.Loop() {
		Freshness{}.Check(sources, current)
	}
}

// pinnedScene has one camera and one light; render is its render settings
// as JSON. The pins below are its fingerprints.
func pinnedScene(t *testing.T, render string) Scene {
	t.Helper()
	return sceneOf(t, proceduralSky, render, `{}`)
}

const (
	proceduralSky = `{"kind":"procedural","sun_elevation_deg":35,"sun_azimuth_deg":135,"turbidity":3}`
	physicalSky   = `{"kind":"physical","date":"2026-06-21"}`
	plainColorSky = `{"kind":"color","color":"#808080"}`
	hdriSky       = `{"kind":"hdri","hdri":"studio@1"}`
)

// sceneOf is pinnedScene with its sky, render settings and camera fields as JSON.
func sceneOf(t *testing.T, sky, render, camera string) Scene {
	t.Helper()
	s, err := decodeScene(payloadOf(sky, render, camera))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// payloadOf is sceneOf's scene as stored.
func payloadOf(sky, render, camera string) creativecontent.Payload {
	raw := `{"environment":{"sky":` + sky + `,"ambient":{"color":"#ffffff","intensity":0.4},"fog":null},
		"render":` + render + `,"objects":[{"id":"sobj_000000000000000000001","kind":"camera","name":"","parent_id":null,"order":0,
		"transform":{"position":[0,1,5],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"camera":` + camera + `},
		{"id":"sobj_000000000000000000002","kind":"light","name":"","parent_id":null,"order":1,
		"transform":{"position":[0,3,0],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"light":{"type":"point","intensity":50}}]}`
	return creativecontent.Payload{Scene: json.RawMessage(raw)}
}

// payloadWithoutLights is payloadOf without the point light object.
func payloadWithoutLights(sky, render, camera string) creativecontent.Payload {
	raw := `{"environment":{"sky":` + sky + `,"ambient":{"color":"#ffffff","intensity":0.4},"fog":null},
		"render":` + render + `,"objects":[{"id":"sobj_000000000000000000001","kind":"camera","name":"","parent_id":null,"order":0,
		"transform":{"position":[0,1,5],"rotation":[0,0,0,1],"scale":[1,1,1]},"visible":true,"locked":false,"camera":` + camera + `}]}`
	return creativecontent.Payload{Scene: json.RawMessage(raw)}
}

const pinnedCamera = "sobj_000000000000000000001"

func TestRotationAnchorKeepsReloadedFingerprint(t *testing.T) {
	const path = "transform.rotation"
	const protected, target = 19, 55
	s := pinnedScene(t, `{"mode":"lit"}`)
	s.Timeline.Markers = []Marker{marker(1, protected, pinnedCamera), marker(2, target, pinnedCamera)}
	originalKeys := []Key{
		key(0, `[0,0,0,1]`, interpLinear),
		key(60, `[0,0,0.04198765308904786,0.9991181296463766]`, interpLinear),
	}
	s.Objects[0].Animation = map[string]Channel{path: {Keys: originalKeys}}
	before := EvaluateAt(s, protected)
	q := before.Objects[0].Transform.Rotation
	if w := quat(q).normalize()[3]; w == q[3] || math.Float64bits(w) != math.Float64bits(q[3])+1 {
		t.Fatalf("fixture must drift by one ULP in w on renormalization: %.17g → %.17g", q[3], w)
	}

	spec := lookupChannel(path)
	base, err := baseValue(s.Objects[0], spec)
	if err != nil {
		t.Fatal(err)
	}
	edit := mustJSON([]float64{0, 1, 0, 0})
	anchors, err := isolateFrameKeys(originalKeys, base, spec, target, []int{protected, target}, edit)
	if err != nil {
		t.Fatal(err)
	}
	if len(anchors) != 2 || anchors[0].Frame != protected || anchors[1].Frame != target {
		t.Fatalf("want protected and target keys at %d and %d, got %+v", protected, target, anchors)
	}
	var patch animationPatch
	for _, k := range anchors {
		patch.Set = append(patch.Set, keyWrite{Path: path, Frame: k.Frame, Value: k.Value, Interp: k.Interp})
	}
	patch.apply(&s.Objects[0])
	if err := Validate(s); err != nil {
		t.Fatal(err)
	}
	encoded, err := encodeScene(s)
	if err != nil {
		t.Fatal(err)
	}
	reloaded, err := decodeScene(encoded.Payload)
	if err != nil {
		t.Fatal(err)
	}
	after := EvaluateAt(reloaded, protected)
	if got, want := mustJSON(after.Objects[0].Transform.Rotation), mustJSON(q); !bytes.Equal(got, want) {
		t.Errorf("reloaded frame %d rotation = %s, want %s", protected, got, want)
	}
	for _, pass := range Passes {
		want, okBefore := Fingerprint(before, pinnedCamera, pass)
		got, okAfter := Fingerprint(after, pinnedCamera, pass)
		if !okBefore || !okAfter || got != want {
			t.Errorf("reloaded frame %d %s fingerprint = %q, want %q", protected, pass, got, want)
		}
	}
	if got := mustJSON(EvaluateAt(reloaded, target).Objects[0].Transform.Rotation); !bytes.Equal(got, edit) {
		t.Errorf("reloaded frame %d rotation = %s, want %s", target, got, edit)
	}
}

func TestFingerprintIsolatedShotAnimation(t *testing.T) {
	raw := payloadOf(proceduralSky, `{"mode":"lit"}`, `{}`)
	raw.Scene = bytes.Replace(raw.Scene, []byte(`"type":"point","intensity":50`),
		[]byte(`"type":"spot","intensity":50,"color":"#AABBCC","angle":0.7330382858376184`), 1)
	base, err := decodeScene(raw)
	if err != nil {
		t.Fatal(err)
	}
	const first, second, third = 0, 30, 60
	base.Timeline.Markers = []Marker{marker(1, first, pinnedCamera), marker(2, second, pinnedCamera), marker(3, third, pinnedCamera)}
	anchors := func(before, after string) Channel {
		return Channel{Keys: []Key{key(first, before, interpLinear), key(second, after, interpLinear), key(third, before, interpLinear)}}
	}
	for _, tc := range []struct {
		name  string
		light map[string]Channel
		scene map[string]Channel
	}{
		{name: "historical light color", light: map[string]Channel{
			"light.color": anchors(`"#AABBCC"`, `"#ffd29b"`),
		}},
		{name: "spot angle", light: map[string]Channel{
			"light.angle": anchors("0.7330382858376184", "1.0471975511965976"),
		}},
		{name: "sun elevation", scene: map[string]Channel{
			"environment.sky.sun_elevation_deg": anchors("35", "12"),
		}},
		{name: "render exposure", scene: map[string]Channel{
			"render.exposure_ev": anchors("0", "2"),
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			edited := base
			edited.Objects = slices.Clone(base.Objects)
			edited.Objects[1].Animation = tc.light
			edited.Animation = tc.scene
			if err := Validate(edited); err != nil {
				t.Fatal(err)
			}
			stored, err := encodeScene(edited)
			if err != nil {
				t.Fatal(err)
			}
			reloaded, err := decodeScene(stored.Payload)
			if err != nil {
				t.Fatal(err)
			}
			for _, f := range []int{first, second, third} {
				before, after := EvaluateAt(base, f), EvaluateAt(reloaded, f)
				if f != second {
					if *after.Objects[1].Light.Color != "#AABBCC" || !bytes.Equal(sceneJSON(t, before), sceneJSON(t, after)) {
						t.Errorf("evaluated scene changed at frame %d", f)
					}
				}
				for _, pass := range Passes {
					a, okA := Fingerprint(before, pinnedCamera, pass)
					b, okB := Fingerprint(after, pinnedCamera, pass)
					wantChange := f == second && pass == PassLit
					if !okA || !okB || (a != b) != wantChange {
						t.Errorf("frame %d, %s: %s to %s, want change %v", f, pass, a, b, wantChange)
					}
				}
			}
		})
	}
}

// The fingerprints of pinnedScene at exposure 0 on the workbench. beforeW1
// were taken before W1 (scene-display-look) gave clay the fixed studio light
// and clay and lit AgX; pinned are the ones since. Line art did not change.
// pinned's lit is the one since Q1 (scene-gi-sharpness-aa) gave cubePCSS a
// slope-scaled depth margin: beforeCubePcssSlope has the lights-v2 one before
// Q1, and beforeLightSize has the one before S1 (scene-light-radius).
var (
	beforeW1 = map[string]string{
		PassClay: "v1:97cf4a21ba8b318b9d4f7127a87cde66902afca4c4ff687c0658dbe14eb5e92e",
		PassLine: "v1:26a2cfb52279e30da0729c68d15b2acfdc0a362cbd546072dc2894f193844d72",
		PassLit:  "v1:2e0a60a7fa1fe800852915a413dcba499be7baf9c35b3ceeb504a2760c86f6e5",
	}
	pinned = map[string]string{
		PassClay: "v1:ec5e772a3a1246db4f4e3c3be75f06963297881456d8ab0d70f0b275415d0d9b",
		PassLine: beforeW1[PassLine],
		PassLit:  "v1:902bcd1ed1eafa4ab72f356676c569952aa2fb9a91016a2bcb4fdaf1b40119d9",
	}
)

// beforeLightSize are pinnedScene's fingerprints before S1 (scene-light-radius)
// gave lights a size; the lit one is pinned's before then.
var beforeLightSize = map[string]string{
	PassClay: pinned[PassClay],
	PassLine: pinned[PassLine],
	PassLit:  "v1:ae03e71833a7ac86908f92c525e29e0c1682df2b502e7b11d8992ad47e504208",
}

// beforeCubePcssSlope are pinnedScene's fingerprints under lights-v2, before Q1
// (scene-gi-sharpness-aa) gave cubePCSS a slope-scaled depth margin.
var beforeCubePcssSlope = map[string]string{
	PassClay: pinned[PassClay],
	PassLine: pinned[PassLine],
	PassLit:  "v1:017c21a8353edf239350cc4d6c7a1794c773ccdd08d45282d19a295e9a59ad4c",
}

type lightModelV3Case struct {
	name      string
	payload   creativecontent.Payload
	beforeLit string
	stale     bool
}

// lightModelV3Cases anchors the lights-v2 fingerprints before Q1
// (scene-gi-sharpness-aa, AC-Q1-5) across workbench and realtime_gi.
func lightModelV3Cases() []lightModelV3Case {
	const (
		bench = `{"mode":"lit"}`
		gi    = `{"mode":"lit","engine":"realtime_gi"}`
	)
	return []lightModelV3Case{
		{"pinned light and procedural sky (workbench)", payloadOf(proceduralSky, bench, `{}`), beforeCubePcssSlope[PassLit], true},
		{"pinned light and procedural sky (realtime_gi)", payloadOf(proceduralSky, gi, `{}`), "v1:6ae7ebae4c63f50f00291abf195af1bc02d3b3034f6889505dfc28e40a19fbe4", true},
		{"light under plain colour (workbench)", payloadOf(plainColorSky, bench, `{}`), "v1:22948b54e3ea11782daec09f2642b360e4ca056b908985d47eabc908903944b6", true},
		{"light under plain colour (realtime_gi)", payloadOf(plainColorSky, gi, `{}`), "v1:73d08cbd2aa2eb3ed6e6c65de348fd5958b2cc4d534bb41c920c7693e149ba02", true},
		{"procedural sky without lights (workbench)", payloadWithoutLights(proceduralSky, bench, `{}`), "v1:d352e436a6702cc9b0855fbd53296443d8a6056e57f68bff941909da156f28bb", true},
		{"procedural sky without lights (realtime_gi)", payloadWithoutLights(proceduralSky, gi, `{}`), "v1:9662cd04e737be30da1f5e667889d0ede9f44c0d9e7272fb6626a76ce55bc224", true},
		{"physical sky without lights (workbench)", payloadWithoutLights(physicalSky, bench, `{}`), "v1:35c643b819f4a587576a8572a80dfc747cf47724d1d3cb483b26107eb9fb5402", true},
		{"physical sky without lights (realtime_gi)", payloadWithoutLights(physicalSky, gi, `{}`), "v1:e8f98c8aaab5c783b92b75555ecff141d556077fbc22f7e7c2e975a50baac39a", true},
		{"plain colour without lights (workbench)", payloadWithoutLights(plainColorSky, bench, `{}`), "v1:425d5dbe7e9817274f1970f85d613d55d7b9fdaa3b5a0719b8d5c3f15d3d954e", false},
		{"plain colour without lights (realtime_gi)", payloadWithoutLights(plainColorSky, gi, `{}`), "v1:ddd2e32595dd9927ce8a88a67afb7581a781cf0fc569cb138efff3c044c778f6", false},
		{"hdri without lights (workbench)", payloadWithoutLights(hdriSky, bench, `{}`), "v1:c6a99fe4675fcd37fc0dfd20ff3ab15f85a578b65debb2a22b0041e58101cc30", false},
		{"hdri without lights (realtime_gi)", payloadWithoutLights(hdriSky, gi, `{}`), "v1:b014dab2a6811e38e453f6346906d6e50d288594401d3125679e7fefda1adb4c", false},
	}
}

// Q1 (scene-gi-sharpness-aa, AC-Q1-5): bumping lightModelVersion from
// lights-v2 to lights-v3 stales lit images of scenes with lights or a
// procedural/physical sky (both workbench and realtime_gi), while clay, line
// art, and lightless plain-colour or HDRI scenes stay current.
func TestFingerprintCubePcssSlopeStalesLitOnce(t *testing.T) {
	if got, ok := Fingerprint(pinnedScene(t, `{"mode":"lit"}`), pinnedCamera, PassLit); !ok || got != pinned[PassLit] {
		t.Fatalf("pinned lit: %s (ok=%v), want %s", got, ok, pinned[PassLit])
	}
	if pinned[PassLit] == beforeCubePcssSlope[PassLit] {
		t.Fatalf("pinned lit did not change from lights-v2 %s", beforeCubePcssSlope[PassLit])
	}
	for _, tc := range lightModelV3Cases() {
		s, err := decodeScene(tc.payload)
		if err != nil {
			t.Fatalf("%s: decodeScene: %v", tc.name, err)
		}
		before := map[string]string{
			PassClay: pinned[PassClay],
			PassLine: pinned[PassLine],
			PassLit:  tc.beforeLit,
		}
		for _, pass := range Passes {
			got, ok := Fingerprint(s, pinnedCamera, pass)
			if !ok {
				t.Fatalf("%s, %s: missing camera", tc.name, pass)
			}
			if want := tc.stale && pass == PassLit; (got != before[pass]) != want {
				t.Errorf("%s, %s: %s against lights-v2 %s, want stale %v", tc.name, pass, got, before[pass], want)
			}
		}
	}
}

// AC-Q1-5 as a canvas reads it: lights-v2 exports checked against lights-v3
// mark only lit exports with lights or procedural/physical sky stale (both
// workbench and realtime_gi), and recover to current once re-exported.
func TestFreshnessCubePcssSlopeLightModelV3(t *testing.T) {
	cases := lightModelV3Cases()
	current := make(map[string]creativecontent.Revision, len(cases))
	var sources []creativecanvas.ExportSource
	wantStale := map[string]bool{}
	for i, tc := range cases {
		docID := fmt.Sprintf("cwdoc_q1_%d", i)
		current[docID] = creativecontent.Revision{Payload: tc.payload}
		before := map[string]string{
			PassClay: pinned[PassClay],
			PassLine: pinned[PassLine],
			PassLit:  tc.beforeLit,
		}
		for _, pass := range Passes {
			nodeID := fmt.Sprintf("cwnode_q1_%d_%s", i, pass)
			sources = append(sources, creativecanvas.ExportSource{
				NodeID:         nodeID,
				DocumentID:     docID,
				CameraObjectID: pinnedCamera,
				Pass:           pass,
				Fingerprint:    before[pass],
			})
			wantStale[nodeID] = tc.stale && pass == PassLit
		}
	}
	states := Freshness{}.Check(sources, current)
	for _, src := range sources {
		want := creativecanvas.BasedOnCurrent
		if wantStale[src.NodeID] {
			want = creativecanvas.BasedOnStale
		}
		if states[src.NodeID] != want {
			t.Errorf("%s (%s %s): got %s, want %s", src.NodeID, src.DocumentID, src.Pass, states[src.NodeID], want)
		}
	}

	// Re-exporting stale nodes with lights-v3 fingerprints restores current.
	for i := range sources {
		if !wantStale[sources[i].NodeID] {
			continue
		}
		s, err := decodeScene(current[sources[i].DocumentID].Payload)
		if err != nil {
			t.Fatal(err)
		}
		fp, ok := Fingerprint(s, pinnedCamera, sources[i].Pass)
		if !ok {
			t.Fatalf("%s: missing camera", sources[i].NodeID)
		}
		sources[i].Fingerprint = fp
	}
	after := Freshness{}.Check(sources, current)
	for _, src := range sources {
		if after[src.NodeID] != creativecanvas.BasedOnCurrent {
			t.Errorf("after re-export %s: got %s, want current", src.NodeID, after[src.NodeID])
		}
	}
}

// data: 光源尺寸「渲染指纹」, AC-S1-9: a lit image of a scene with a light,
// or whose sky's sun casts, reads as stale once lights have a size; one under
// an HDRI or a plain colour without lights, and clay and line art, do not.
func TestLightModelStalesLitOnce(t *testing.T) {
	withoutLights := func(sky string) Scene {
		s := sceneOf(t, sky, `{"mode":"lit"}`, `{}`)
		s.Objects = slices.DeleteFunc(s.Objects, func(o Object) bool { return o.Kind == KindLight })
		return s
	}
	for _, tc := range []struct {
		name   string
		scene  Scene
		before map[string]string
		stale  bool
	}{
		{"a light", pinnedScene(t, `{"mode":"lit"}`), beforeLightSize, true},
		{"a procedural sky", withoutLights(proceduralSky), map[string]string{PassClay: pinned[PassClay], PassLine: pinned[PassLine],
			PassLit: "v1:657b14ff454c0a182f5b1df460bf80bbeed507e1f9f1850796e36e6436e70303"}, true},
		{"a plain colour", withoutLights(`{"kind":"color","color":"#808080"}`), map[string]string{PassClay: pinned[PassClay], PassLine: pinned[PassLine],
			PassLit: "v1:425d5dbe7e9817274f1970f85d613d55d7b9fdaa3b5a0719b8d5c3f15d3d954e"}, false},
	} {
		for _, pass := range Passes {
			got, _ := Fingerprint(tc.scene, pinnedCamera, pass)
			if want := tc.stale && pass == PassLit; (got != tc.before[pass]) != want {
				t.Errorf("%s, %s: %s against the one before S1 %s, want stale %v", tc.name, pass, got, tc.before[pass], want)
			}
		}
	}
}

// W1 changed how clay and lit images look without a version bump: their
// exports from before read as stale once, line art stays current.
func TestViewTransformStalesClayAndLitOnce(t *testing.T) {
	s := pinnedScene(t, `{"mode":"lit"}`)
	for _, pass := range Passes {
		got, _ := Fingerprint(s, pinnedCamera, pass)
		if got != pinned[pass] {
			t.Fatalf("%s: %s, want %s", pass, got, pinned[pass])
		}
		if (got == beforeW1[pass]) != (pass == PassLine) {
			t.Fatalf("%s: %s against the one before W1 %s", pass, got, beforeW1[pass])
		}
	}
}

// Clay draws with the fixed studio light: the sky, the ambient light and
// the fog only count for lit images.
func TestClayIgnoresTheEnvironment(t *testing.T) {
	s := pinnedScene(t, `{"mode":"lit"}`)
	blue := "#3355ff"
	s.Environment = Environment{
		Sky:     Sky{Kind: "color", Color: &blue},
		Ambient: Ambient{Color: "#ffd0a0", Intensity: 1.2},
		Fog:     &Fog{Color: "#c0c8d0", Near: 5, Far: 40},
	}
	for _, pass := range Passes {
		got, _ := Fingerprint(s, pinnedCamera, pass)
		if (got != pinned[pass]) != (pass == PassLit) {
			t.Fatalf("another environment, %s: %s", pass, got)
		}
	}
}

// Exposure only brightens lit images. At 0 it is left out of the hash, so
// fingerprints taken before the field existed still match (no version bump).
func TestExposureFingerprintsOnlyLit(t *testing.T) {
	for _, render := range []string{`{"mode":"lit"}`, `{"mode":"lit","exposure_ev":0}`} {
		for _, pass := range Passes {
			if got, _ := Fingerprint(pinnedScene(t, render), pinnedCamera, pass); got != pinned[pass] {
				t.Fatalf("%s %s: %s, want %s", render, pass, got, pinned[pass])
			}
		}
	}
	brighter := pinnedScene(t, `{"mode":"lit","exposure_ev":2}`)
	for _, pass := range Passes {
		got, _ := Fingerprint(brighter, pinnedCamera, pass)
		if (got != pinned[pass]) != (pass == PassLit) {
			t.Fatalf("exposure 2, %s: %s", pass, got)
		}
	}
}

// The renderer counts for the image it draws, lit; clay and line art are the
// workbench's whatever the scene says. The workbench is left out of the hash,
// so fingerprints from before the field existed still match; the output
// resolution never counts (R2 design R-3).
func TestEngineFingerprintsOnlyLit(t *testing.T) {
	for _, render := range []string{
		`{"mode":"lit","engine":"workbench"}`,
		`{"mode":"lit","engine":"workbench","resolution":"8k"}`,
		`{"mode":"lit","resolution":"1k"}`,
	} {
		for _, pass := range Passes {
			if got, _ := Fingerprint(pinnedScene(t, render), pinnedCamera, pass); got != pinned[pass] {
				t.Fatalf("%s %s: %s, want %s", render, pass, got, pinned[pass])
			}
		}
	}
	gi := pinnedScene(t, `{"mode":"lit","engine":"realtime_gi"}`)
	for _, pass := range Passes {
		got, _ := Fingerprint(gi, pinnedCamera, pass)
		if (got != pinned[pass]) != (pass == PassLit) {
			t.Fatalf("realtime_gi, %s: %s", pass, got)
		}
		if other, _ := Fingerprint(pinnedScene(t, `{"mode":"lit","engine":"realtime_gi","resolution":"4k"}`), pinnedCamera, pass); other != got {
			t.Fatalf("realtime_gi at 4k, %s: %s, want %s", pass, other, got)
		}
	}
}

// S2 (scene-probe-gi, AC-S2-10): the real-time GI's lit images take light
// from what is off the picture now, without a version bump: its lit exports
// from before read as stale once. Clay and line art are the workbench's and
// stay; so does the workbench's lit (TestEngineFingerprintsOnlyLit).
func TestWorldTraceStalesTheRealtimeGIsLitOnce(t *testing.T) {
	beforeS2 := map[string]string{
		PassClay: pinned[PassClay],
		PassLine: pinned[PassLine],
		PassLit:  "v1:9ce7dfd991c9c28787fb4d510bf06d6860b1614f790a9f803f2db5908ba4f5fa",
	}
	gi := pinnedScene(t, `{"mode":"lit","engine":"realtime_gi"}`)
	for _, pass := range Passes {
		got, _ := Fingerprint(gi, pinnedCamera, pass)
		if (got == beforeS2[pass]) != (pass != PassLit) {
			t.Fatalf("realtime_gi, %s: %s against the one before S2 %s", pass, got, beforeS2[pass])
		}
	}
}

// AC-S2-10 as a canvas reads it: exports taken before S2 of a real-time GI
// scene, and of a workbench one, against the scenes as they are. Only the
// real-time GI's lit reads as stale.
func TestFreshnessStalesOnlyTheRealtimeGIsLitAfterS2(t *testing.T) {
	beforeS2 := map[string]string{PassClay: pinned[PassClay], PassLine: pinned[PassLine], PassLit: "v1:9ce7dfd991c9c28787fb4d510bf06d6860b1614f790a9f803f2db5908ba4f5fa"}
	current := map[string]creativecontent.Revision{
		"cwdoc_gi":    {Payload: payloadOf(proceduralSky, `{"mode":"lit","engine":"realtime_gi"}`, `{}`)},
		"cwdoc_bench": {Payload: payloadOf(proceduralSky, `{"mode":"lit"}`, `{}`)},
	}
	var sources []creativecanvas.ExportSource
	for _, pass := range Passes {
		sources = append(sources,
			creativecanvas.ExportSource{NodeID: "gi_" + pass, DocumentID: "cwdoc_gi", CameraObjectID: pinnedCamera, Pass: pass, Fingerprint: beforeS2[pass]},
			creativecanvas.ExportSource{NodeID: "bench_" + pass, DocumentID: "cwdoc_bench", CameraObjectID: pinnedCamera, Pass: pass, Fingerprint: pinned[pass]})
	}
	states := Freshness{}.Check(sources, current)
	for node, state := range states {
		if want := map[bool]string{true: creativecanvas.BasedOnStale, false: creativecanvas.BasedOnCurrent}[node == "gi_"+PassLit]; state != want {
			t.Fatalf("%s: %s, want %s (all %v)", node, state, want, states)
		}
	}
}

// fingerprints are a scene's fingerprints of pinnedCamera in every pass.
func fingerprints(s Scene) map[string]string {
	out := map[string]string{}
	for _, pass := range Passes {
		out[pass], _ = Fingerprint(s, pinnedCamera, pass)
	}
	return out
}

// sameIn reports for each pass whether a and b fingerprint alike.
func sameIn(a, b Scene) map[string]bool {
	fa, fb := fingerprints(a), fingerprints(b)
	return map[string]bool{PassClay: fa[PassClay] == fb[PassClay], PassLine: fa[PassLine] == fb[PassLine], PassLit: fa[PassLit] == fb[PassLit]}
}

var onlyLitChanges = map[string]bool{PassClay: true, PassLine: true, PassLit: false}
var nothingChanges = map[string]bool{PassClay: true, PassLine: true, PassLit: true}

// W2: a camera's ISO and shutter only expose a lit image under a physical
// sky. Elsewhere they are cleared, the defaults a read fills in included, so
// fingerprints from before the fields existed still match the pins.
func TestCameraExposureFingerprintsOnlyPhysicalLit(t *testing.T) {
	for _, camera := range []string{`{"iso":1600}`, `{"shutter_s":0.5}`, `{"iso":25,"shutter_s":30}`} {
		for pass, got := range fingerprints(sceneOf(t, proceduralSky, `{"mode":"lit"}`, camera)) {
			if got != pinned[pass] {
				t.Fatalf("procedural sky, camera %s, %s: %s, want %s", camera, pass, got, pinned[pass])
			}
		}
		base := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{}`)
		if got := sameIn(base, sceneOf(t, physicalSky, `{"mode":"lit"}`, camera)); !maps.Equal(got, onlyLitChanges) {
			t.Fatalf("physical sky, camera %s: alike %v", camera, got)
		}
	}
}

// Under a physical sky the aperture exposes a lit image even with depth of
// field off, and the exposure compensation does not count: the camera's
// exposure has replaced it. Focus still only counts with depth of field on.
func TestPhysicalLitCountsTheApertureNotTheCompensation(t *testing.T) {
	base := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{}`)
	for _, tc := range []struct {
		name         string
		render, cam  string
		want         map[string]bool
		inProcedural map[string]bool
	}{
		{"aperture with depth of field off", `{"mode":"lit"}`, `{"f_stop":8}`, onlyLitChanges, nothingChanges},
		{"focus with depth of field off", `{"mode":"lit"}`, `{"focus":3}`, nothingChanges, nothingChanges},
		{"exposure compensation", `{"mode":"lit","exposure_ev":2}`, `{}`, nothingChanges, onlyLitChanges},
	} {
		if got := sameIn(base, sceneOf(t, physicalSky, tc.render, tc.cam)); !maps.Equal(got, tc.want) {
			t.Fatalf("%s under a physical sky: alike %v, want %v", tc.name, got, tc.want)
		}
		if got := sameIn(pinnedScene(t, `{"mode":"lit"}`), sceneOf(t, proceduralSky, tc.render, tc.cam)); !maps.Equal(got, tc.inProcedural) {
			t.Fatalf("%s under the procedural sky: alike %v, want %v", tc.name, got, tc.inProcedural)
		}
	}
}

// The default camera's exposure never counts: exports come from scene cameras.
func TestDefaultExposureNeverCounts(t *testing.T) {
	for _, sky := range []string{proceduralSky, physicalSky} {
		a := sceneOf(t, sky, `{"mode":"lit","exposure_ev100":15}`, `{}`)
		for _, render := range []string{`{"mode":"lit"}`, `{"mode":"lit","exposure_ev100":0}`, `{"mode":"lit","exposure_ev100":-10}`,
			`{"mode":"lit","exposure_ev100":15,"exposure_mode":"manual"}`, `{"mode":"lit","exposure_ev100":15,"exposure_compensation":3}`} {
			if got := sameIn(a, sceneOf(t, sky, render, `{}`)); !maps.Equal(got, nothingChanges) {
				t.Fatalf("%s, %s: alike %v", sky, render, got)
			}
		}
	}
}

// Epic revision v5: an automatic camera exposes a lit image under a physical
// sky by its mode and compensation, not by its ISO, shutter or aperture
// (the aperture only blurs). A manual camera counts as in W2, its mode and
// compensation left out, so one read as manual (stored before the mode
// existed) fingerprints as it did. Under another sky none of it counts.
func TestAutoExposureFingerprints(t *testing.T) {
	manual := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{}`)
	auto := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{"exposure_mode":"ambient"}`)
	for _, tc := range []struct {
		name string
		base Scene
		cam  string
		want map[string]bool
	}{
		{"manual to auto", manual, `{"exposure_mode":"ambient"}`, onlyLitChanges},
		{"auto compensation", auto, `{"exposure_mode":"ambient","exposure_compensation":1}`, onlyLitChanges},
		{"auto ISO", auto, `{"exposure_mode":"ambient","iso":3200}`, nothingChanges},
		{"auto shutter", auto, `{"exposure_mode":"ambient","shutter_s":4}`, nothingChanges},
		{"auto aperture, depth of field off", auto, `{"exposure_mode":"ambient","f_stop":8}`, nothingChanges},
		{"auto aperture, depth of field on", sceneOf(t, physicalSky, `{"mode":"lit"}`, `{"exposure_mode":"ambient","depth_of_field":true}`), `{"exposure_mode":"ambient","depth_of_field":true,"f_stop":8}`, map[string]bool{PassClay: false, PassLine: true, PassLit: false}},
		{"manual compensation", manual, `{"exposure_mode":"manual","exposure_compensation":2}`, nothingChanges},
		{"manual written", manual, `{"exposure_mode":"manual"}`, nothingChanges},
	} {
		if got := sameIn(tc.base, sceneOf(t, physicalSky, `{"mode":"lit"}`, tc.cam)); !maps.Equal(got, tc.want) {
			t.Fatalf("%s: alike %v, want %v", tc.name, got, tc.want)
		}
	}
	for _, camera := range []string{`{"exposure_mode":"ambient"}`, `{"exposure_mode":"ambient","exposure_compensation":-2}`} {
		for pass, got := range fingerprints(sceneOf(t, proceduralSky, `{"mode":"lit"}`, camera)) {
			if got != pinned[pass] {
				t.Fatalf("procedural sky, camera %s, %s: %s, want %s", camera, pass, got, pinned[pass])
			}
		}
	}
}

// The physical sky's fields only count for lit images, like the rest of
// the environment.
func TestPhysicalSkyFingerprintsOnlyLit(t *testing.T) {
	base := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{}`)
	for _, sky := range []string{
		`{"kind":"physical","date":"2026-06-21","local_time":"18:30"}`,
		`{"kind":"physical","date":"2026-06-22"}`,
		`{"kind":"physical","date":"2026-06-21","dust_density":12}`,
		`{"kind":"physical","date":"2026-06-21","sun_temperature_k":4000}`,
		`{"kind":"physical","date":"2026-06-21","latitude_deg":30.66,"longitude_deg":104.06,"timezone":"Asia/Shanghai"}`,
		// W3: each of the night sky's fields.
		`{"kind":"physical","date":"2026-06-21","night":{"moon":false}}`,
		`{"kind":"physical","date":"2026-06-21","night":{"stars":false}}`,
		`{"kind":"physical","date":"2026-06-21","night":{"milky_way":false}}`,
		`{"kind":"physical","date":"2026-06-21","night":{"moon_strength":2}}`,
		`{"kind":"physical","date":"2026-06-21","night":{"moon_temperature_k":4000}}`,
		`{"kind":"physical","date":"2026-06-21","night":{"stars_strength":0.5}}`,
		`{"kind":"physical","date":"2026-06-21","night":{"stars_temperature_k":9000}}`,
		// W4: each of the aerial perspective's fields.
		`{"kind":"physical","date":"2026-06-21","aerial_perspective":{"enabled":false}}`,
		`{"kind":"physical","date":"2026-06-21","aerial_perspective":{"distance_scale":100}}`,
	} {
		if got := sameIn(base, sceneOf(t, sky, `{"mode":"lit"}`, `{}`)); !maps.Equal(got, onlyLitChanges) {
			t.Fatalf("%s: alike %v", sky, got)
		}
	}
}

// W3 (data: 夜空): a physical sky stored before the night sky had none and
// fingerprinted without it; read now, it is completed with one, so its lit
// exports read as stale once. Clay and line art leave the environment out.
func TestThePhysicalSkysNightStalesItsLitOnce(t *testing.T) {
	now := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{}`)
	if now.Environment.Sky.Night == nil {
		t.Fatal("the night sky was not completed")
	}
	before := now
	before.Environment.Sky.Night = nil
	if got := sameIn(before, now); !maps.Equal(got, onlyLitChanges) {
		t.Fatalf("alike %v", got)
	}
}

// W4 (data: 空气透视): as the night sky, a physical sky stored before the
// aerial perspective is completed with one and its lit exports stale once.
func TestThePhysicalSkysAerialPerspectiveStalesItsLitOnce(t *testing.T) {
	now := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{}`)
	if now.Environment.Sky.AerialPerspective == nil {
		t.Fatal("the aerial perspective was not completed")
	}
	before := now
	before.Environment.Sky.AerialPerspective = nil
	if got := sameIn(before, now); !maps.Equal(got, onlyLitChanges) {
		t.Fatalf("alike %v", got)
	}
}

// AC-W2-9: changing one camera's exposure stales that camera's lit image
// only: each camera's fingerprint leaves the other cameras out.
func TestOneCamerasExposureStalesOnlyItsLit(t *testing.T) {
	const other = "sobj_000000000000000000003"
	withSecond := func(camera string) Scene {
		s := sceneOf(t, physicalSky, `{"mode":"lit"}`, camera)
		second := s.Objects[0]
		second.ID = other
		second.Order = 2
		second.Transform.Position = []float64{2, 1, 5}
		s.Objects = append(s.Objects, second)
		return s
	}
	before := withSecond(`{}`)
	after := withSecond(`{"iso":400,"shutter_s":0.004}`)
	// The second camera is a copy of the first, so give it back its own exposure.
	after.Objects[2].Camera = before.Objects[2].Camera
	for _, pass := range Passes {
		a, _ := Fingerprint(before, pinnedCamera, pass)
		b, _ := Fingerprint(after, pinnedCamera, pass)
		if (a == b) != (pass != PassLit) {
			t.Errorf("the changed camera's %s: alike %v", pass, a == b)
		}
		a, _ = Fingerprint(before, other, pass)
		b, _ = Fingerprint(after, other, pass)
		if a != b {
			t.Errorf("the other camera's %s went stale", pass)
		}
	}
}

// W5: a volume object only draws in lit images; clay and line art show
// nothing of it (data: 体积物件).
func TestVolumesFingerprintOnlyLit(t *testing.T) {
	base := pinnedScene(t, `{"mode":"lit"}`)
	withVolume := func(density float64) Scene {
		s := pinnedScene(t, `{"mode":"lit"}`)
		shape, scatter, absorption := "box", "#cccccc", "#cccccc"
		g, a, e, cast := 0.0, 0.0, 0.1, false
		s.Objects = append(s.Objects, Object{ID: "sobj_V1o2l3u4m5e6F7o8g9x0q", Kind: KindVolume, Order: 9,
			Transform: Transform{Position: []float64{0, 1, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{2, 2, 2}}, Visible: true,
			Volume: &Volume{Shape: &shape, ScatterColor: &scatter, ScatterDensity: &density, Anisotropy: &g,
				AbsorptionColor: &absorption, AbsorptionDensity: &a, EdgeFalloff: &e, CastShadow: &cast}})
		return s
	}
	thin := withVolume(0.1)
	if got := sameIn(base, thin); !maps.Equal(got, onlyLitChanges) {
		t.Fatalf("adding a volume: %v", got)
	}
	if got := sameIn(thin, withVolume(2)); !maps.Equal(got, onlyLitChanges) {
		t.Fatalf("a denser volume: %v", got)
	}
}

// A8 (scene-pose-system): a scene without shots or channels evaluated at
// frame 0 fingerprints byte for byte as before, so every existing export
// image keeps its state; the pins above are still the evaluated scene's.
func TestEvaluationKeepsOldFingerprints(t *testing.T) {
	big, bigCamera := bigScene(t)
	bigDecoded, err := decodeScene(big)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		scene  Scene
		camera string
	}{
		{"pinned lit", pinnedScene(t, `{"mode":"lit"}`), pinnedCamera},
		{"pinned clay", pinnedScene(t, `{"mode":"clay"}`), pinnedCamera},
		{"physical sky", sceneOf(t, physicalSky, `{"mode":"lit","engine":"realtime_gi"}`, `{"depth_of_field":true}`), pinnedCamera},
		{"object limit", bigDecoded, bigCamera},
	} {
		evaluated := EvaluateAt(tc.scene, 0)
		for _, pass := range Passes {
			before, _ := Fingerprint(tc.scene, tc.camera, pass)
			after, ok := Fingerprint(evaluated, tc.camera, pass)
			if !ok || after != before {
				t.Errorf("%s, %s: %s after evaluation, %s before", tc.name, pass, after, before)
			}
		}
	}
	if got := fingerprints(EvaluateAt(pinnedScene(t, `{"mode":"lit"}`), 0)); !maps.Equal(got, pinned) {
		t.Errorf("evaluated pins %v, want %v", got, pinned)
	}

	// An image fingerprinted the old way, straight from the snapshot, reads current.
	s := pinnedScene(t, `{"mode":"lit"}`)
	snap, err := encodeScene(s)
	if err != nil {
		t.Fatal(err)
	}
	var sources []creativecanvas.ExportSource
	for _, pass := range Passes {
		fp, _ := Fingerprint(s, pinnedCamera, pass)
		sources = append(sources, creativecanvas.ExportSource{NodeID: "cwnode_" + pass, DocumentID: "cwdoc_a8", CameraObjectID: pinnedCamera, Pass: pass, Fingerprint: fp})
	}
	for node, state := range (Freshness{}).Check(sources, map[string]creativecontent.Revision{"cwdoc_a8": {Payload: snap.Payload}}) {
		if state != creativecanvas.BasedOnCurrent {
			t.Errorf("%s reads %s", node, state)
		}
	}
}

func TestTransparentBackgroundFingerprintsAndFreshness(t *testing.T) {
	// False matches pinned v1: hashes byte-for-byte.
	for pass, want := range pinned {
		got, ok := Fingerprint(pinnedScene(t, `{"mode":"lit","transparent_background":false}`), pinnedCamera, pass)
		if !ok || got != want {
			t.Fatalf("transparent=false %s: %s, want %s", pass, got, want)
		}
	}

	// Enabling transparent_background changes clay and lit, leaves line untouched.
	trScene := pinnedScene(t, `{"mode":"lit","transparent_background":true}`)
	for _, pass := range Passes {
		got, ok := Fingerprint(trScene, pinnedCamera, pass)
		if !ok {
			t.Fatalf("missing camera for %s", pass)
		}
		if (got != pinned[pass]) != (pass != PassLine) {
			t.Fatalf("transparent=true %s: %s vs %s", pass, got, pinned[pass])
		}
	}

	// Freshness.Check isolates cache keys for nil vs true vs false overrides on the same shot/pass.
	offSnap, err := encodeScene(pinnedScene(t, `{"mode":"lit"}`))
	if err != nil {
		t.Fatal(err)
	}
	fpOff, _ := Fingerprint(pinnedScene(t, `{"mode":"lit"}`), pinnedCamera, PassLit)
	fpOn, _ := Fingerprint(trScene, pinnedCamera, PassLit)
	trTrue, trFalse := true, false
	sources := []creativecanvas.ExportSource{
		{NodeID: "cwnode_follow", DocumentID: "cwdoc_tb", CameraObjectID: pinnedCamera, Pass: PassLit, Fingerprint: fpOff},
		{NodeID: "cwnode_true", DocumentID: "cwdoc_tb", CameraObjectID: pinnedCamera, Pass: PassLit, Fingerprint: fpOn, TransparentBackground: &trTrue},
		{NodeID: "cwnode_false", DocumentID: "cwdoc_tb", CameraObjectID: pinnedCamera, Pass: PassLit, Fingerprint: fpOff, TransparentBackground: &trFalse},
	}
	states := Freshness{}.Check(sources, map[string]creativecontent.Revision{"cwdoc_tb": {Payload: offSnap.Payload}})
	for _, id := range []string{"cwnode_follow", "cwnode_true", "cwnode_false"} {
		if states[id] != creativecanvas.BasedOnCurrent {
			t.Fatalf("states[%s] = %s, want current (all=%v)", id, states[id], states)
		}
	}

	// Flipping scene transparent_background=true stales follow only, leaves explicit true/false current.
	onSnap, err := encodeScene(trScene)
	if err != nil {
		t.Fatal(err)
	}
	statesAfterToggle := Freshness{}.Check(sources, map[string]creativecontent.Revision{"cwdoc_tb": {Payload: onSnap.Payload}})
	if statesAfterToggle["cwnode_follow"] != creativecanvas.BasedOnStale ||
		statesAfterToggle["cwnode_true"] != creativecanvas.BasedOnCurrent ||
		statesAfterToggle["cwnode_false"] != creativecanvas.BasedOnCurrent {
		t.Fatalf("after scene toggle: %v", statesAfterToggle)
	}
}

func TestFingerprintArbitraryParentsAndCascadingVisibility(t *testing.T) {
	id := func(n int) string { return fmt.Sprintf("sobj_%021d", n) }
	cam1, cam2, light, prop, grp := id(1), id(2), id(3), id(4), id(5)
	idPtr := func(s string) *string { return &s }
	unitT := Transform{Position: []float64{0, 0, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
	mkCam := func(cid string, parent *string, order int, focusObj string) Object {
		f := focusObj
		dof := focusObj != ""
		c := Camera{FocusObjectID: &f, DepthOfField: &dof}
		completeCamera(&c, ExposureAmbient)
		return Object{ID: cid, Kind: KindCamera, ParentID: parent, Order: order, Transform: unitT, Visible: true, Camera: &c}
	}
	mkLight := func(lid string, parent *string, order int, x float64, visible bool) Object {
		l := Light{Type: "point"}
		_ = completeLight(&l)
		tform := Transform{Position: []float64{x, 2, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
		return Object{ID: lid, Kind: KindLight, ParentID: parent, Order: order, Transform: tform, Visible: visible, Light: &l}
	}
	mkBox := func(bid string, parent *string, order int, visible bool) Object {
		return Object{ID: bid, Kind: KindPrimitive, ParentID: parent, Order: order, Transform: unitT, Visible: visible,
			Primitive: &Primitive{Builtin: "box@1", Params: map[string]any{"width": 1.0, "height": 1.0, "depth": 1.0}}}
	}

	black := "#000000"
	baseEnv := Environment{Sky: Sky{Kind: "color", Color: &black}, Ambient: Ambient{Color: "#ffffff", Intensity: 0.4}}

	// 1. Standalone non-current camera and non-lit light without descendants still do not affect clay/line.
	standalone := Scene{
		Environment: baseEnv,
		Render:      Render{Mode: "clay", Engine: EngineWorkbench},
		Objects:     []Object{mkCam(cam1, nil, 0, ""), mkCam(cam2, nil, 1, ""), mkLight(light, nil, 2, 0, true), mkBox(prop, nil, 3, true)},
	}
	standaloneMoved := standalone
	standaloneMoved.Objects = slices.Clone(standalone.Objects)
	standaloneMoved.Objects[1].Transform = Transform{Position: []float64{5, 0, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
	standaloneMoved.Objects[2].Transform = Transform{Position: []float64{9, 2, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
	for _, pass := range []string{PassClay, PassLine} {
		a, okA := Fingerprint(standalone, cam1, pass)
		b, okB := Fingerprint(standaloneMoved, cam1, pass)
		if !okA || !okB || a != b {
			t.Fatalf("standalone non-drawn %s changed: %s vs %s", pass, a, b)
		}
	}

	// 2. Prop parented under non-current camera or light: moving or hiding that parent invalidates clay/line/lit.
	for _, parentKind := range []string{"camera", "light"} {
		t.Run("prop_under_"+parentKind, func(t *testing.T) {
			parent := cam2
			if parentKind == "light" {
				parent = light
			}
			base := Scene{
				Environment: baseEnv,
				Render:      Render{Mode: "lit", Engine: EngineWorkbench},
				Objects:     []Object{mkCam(cam1, nil, 0, ""), mkCam(cam2, nil, 1, ""), mkLight(light, nil, 2, 0, true), mkBox(prop, idPtr(parent), 0, true)},
			}
			moved := base
			moved.Objects = slices.Clone(base.Objects)
			hidden := base
			hidden.Objects = slices.Clone(base.Objects)
			idx := 1
			if parentKind == "light" {
				idx = 2
			}
			moved.Objects[idx].Transform = Transform{Position: []float64{3, 2, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
			hidden.Objects[idx].Visible = false
			for _, pass := range Passes {
				fpBase, _ := Fingerprint(base, cam1, pass)
				fpMoved, _ := Fingerprint(moved, cam1, pass)
				fpHidden, _ := Fingerprint(hidden, cam1, pass)
				if fpBase == fpMoved {
					t.Errorf("%s: moving parent %s did not invalidate fingerprint", pass, parentKind)
				}
				if fpBase == fpHidden {
					t.Errorf("%s: hiding parent %s did not invalidate fingerprint", pass, parentKind)
				}
			}
		})
	}

	// 3. Empty group focus_object_id parented under light: moving the light invalidates clay & lit DoF.
	focusBase := Scene{
		Environment: baseEnv,
		Render:      Render{Mode: "lit", Engine: EngineWorkbench},
		Objects: []Object{
			mkCam(cam1, nil, 0, grp),
			mkLight(light, nil, 1, 0, true),
			{ID: grp, Kind: KindGroup, ParentID: idPtr(light), Order: 0, Transform: unitT, Visible: true},
		},
	}
	focusMoved := focusBase
	focusMoved.Objects = slices.Clone(focusBase.Objects)
	focusMoved.Objects[1].Transform = Transform{Position: []float64{4, 2, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}}
	for _, pass := range []string{PassClay, PassLit} {
		a, _ := Fingerprint(focusBase, cam1, pass)
		b, _ := Fingerprint(focusMoved, cam1, pass)
		if a == b {
			t.Errorf("%s: moving light ancestor of empty focus group did not invalidate DoF fingerprint", pass)
		}
	}

	// 4. Camera under a hidden group keeps its own Visible field (does not overwrite to false),
	// whereas a visible prop under a hidden group hashes identically to an explicitly hidden prop under that group.
	camUnderHidden := Scene{
		Environment: baseEnv,
		Render:      Render{Mode: "clay", Engine: EngineWorkbench},
		Objects: []Object{
			{ID: grp, Kind: KindGroup, ParentID: nil, Order: 0, Transform: unitT, Visible: false},
			mkCam(cam1, idPtr(grp), 0, ""),
			mkBox(prop, idPtr(grp), 1, true),
		},
	}
	camHiddenItself := camUnderHidden
	camHiddenItself.Objects = slices.Clone(camUnderHidden.Objects)
	camHiddenItself.Objects[1].Visible = false
	propExplicitlyHidden := camUnderHidden
	propExplicitlyHidden.Objects = slices.Clone(camUnderHidden.Objects)
	propExplicitlyHidden.Objects[2].Visible = false

	fpCamVis, _ := Fingerprint(camUnderHidden, cam1, PassClay)
	fpCamHid, _ := Fingerprint(camHiddenItself, cam1, PassClay)
	fpPropHid, _ := Fingerprint(propExplicitlyHidden, cam1, PassClay)
	if fpCamVis == fpCamHid {
		t.Fatal("cameraID under hidden group must not have its own Visible overwritten to false")
	}
	if fpCamVis != fpPropHid {
		t.Fatal("visible prop under hidden group must hash identically to explicitly hidden prop under that group")
	}
}
