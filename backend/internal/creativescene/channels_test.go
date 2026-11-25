package creativescene

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// data: 场景时间线 — the shape of markers and channels. pinnedScene's camera
// is pinnedCamera, its light pinnedLight.

const pinnedLight = "sobj_000000000000000000002"

func key(frame int, value, interp string) Key {
	return Key{Frame: frame, Value: json.RawMessage(value), Interp: interp}
}

func marker(n, frame int, camera string) Marker {
	return Marker{ID: fmt.Sprintf("smk_%021d", n), Frame: frame, CameraObjectID: camera}
}

func groupAt(n int) Object {
	return Object{
		ID: fmt.Sprintf("sobj_%021d", 100+n), Kind: KindGroup, Order: 10 + n, Visible: true,
		Transform: Transform{Position: []float64{0, 0, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}},
	}
}

func manyKeys(n int) []Key {
	keys := make([]Key, n)
	for i := range keys {
		keys[i] = key(i, fmt.Sprintf("[%d,0,0]", i%100), interpLinear)
	}
	return keys
}

func TestTimelineDecode(t *testing.T) {
	s := pinnedScene(t, `{"mode":"lit"}`)
	if s.Timeline == nil || s.Timeline.FPS != defaultFPS || s.Timeline.Markers == nil || len(s.Timeline.Markers) != 0 {
		t.Fatalf("old scene timeline = %+v, want {24, []}", s.Timeline)
	}
	if err := Validate(s); err != nil {
		t.Fatal(err)
	}

	o := &s.Objects[0]
	o.Animation = map[string]Channel{
		"transform.rotation": {Keys: []Key{key(0, `[0,0,0,1.0005]`, "")}},
		"visible":            {Keys: []Key{key(0, `true`, "")}},
	}
	completeAnimation(o)
	if got := o.Animation["visible"].Keys[0].Interp; got != interpConstant {
		t.Errorf("discrete interp = %q, want constant", got)
	}
	if got := o.Animation["transform.rotation"].Keys[0]; got.Interp != interpLinear || string(got.Value) != `[0,0,0,1]` {
		t.Errorf("rotation key = %s %q, want [0,0,0,1] linear", got.Value, got.Interp)
	}
	s.Timeline.Markers = []Marker{marker(1, 0, pinnedCamera), marker(2, 10, "")}
	if err := Validate(s); err != nil {
		t.Fatal(err)
	}
	if err := checkMarkerCameras(&s); err != nil {
		t.Fatal(err)
	}
}

func TestNormalizedQuaternion(t *testing.T) {
	t.Run("keeps interpolated unit quaternion", func(t *testing.T) {
		q := slerp([]float64{0, 0, 0, 1}, []float64{0, 0, 0.04198765308904786, 0.9991181296463766}, 19.0/60)
		raw := mustJSON(q)
		if got := normalizedQuaternion(raw); !bytes.Equal(got, raw) {
			t.Errorf("normalizing a unit quaternion changed %s to %s", raw, got)
		}
	})
	t.Run("normalizes rounded input", func(t *testing.T) {
		raw := json.RawMessage(`[0, 0, 0.7071, 0.7071]`)
		got := normalizedQuaternion(raw)
		var q []float64
		if err := json.Unmarshal(got, &q); err != nil {
			t.Fatal(err)
		}
		if len(q) != 4 || !slices.Equal(q[:2], []float64{0, 0}) || q[2] != q[3] || math.Abs(q[3]-math.Sqrt(0.5)) > 1e-15 {
			t.Errorf("normalized rounded quaternion = %s, want a unit quaternion in the same direction", got)
		}
	})
}

func TestTimelineDecodeSceneAndLightAnimation(t *testing.T) {
	s := sceneOf(t, physicalSky, `{"mode":"lit","transparent_background":true}`, `{}`)
	light := &s.Objects[1]
	light.Light = &Light{Type: "spot"}
	if err := completeLight(light.Light); err != nil {
		t.Fatal(err)
	}
	s.Environment.Fog = &Fog{Color: "#112233", Near: 1, Far: 20}
	s.Timeline.Range = &FrameRange{Start: 0, End: maxFrame}

	light.Animation = map[string]Channel{
		"light.intensity": {Keys: []Key{key(0, "1000", interpConstant)}},
		"light.color":     {Keys: []Key{key(0, `"#AABBCC"`, interpEaseIn)}},
		"light.distance":  {Keys: []Key{key(0, "20", interpLinear)}},
		"light.angle":     {Keys: []Key{key(0, "1", interpEaseOut)}},
		"light.penumbra":  {Keys: []Key{key(0, "0.5", interpEaseInOut)}},
	}
	s.Animation = map[string]Channel{
		"environment.sky.sun_elevation_deg": {Keys: []Key{key(0, "-10", "")}},
		"environment.sky.sun_azimuth_deg":   {Keys: []Key{key(0, "360", interpEaseOut)}},
		"environment.sky.local_time":        {Keys: []Key{key(0, `"00:00"`, interpLinear), key(10, `"23:59"`, interpConstant)}},
		"environment.ambient.color":         {Keys: []Key{key(0, `"#AABBCC"`, interpLinear)}},
		"environment.ambient.intensity":     {Keys: []Key{key(0, "10", interpEaseIn)}},
		"environment.fog.color":             {Keys: []Key{key(0, `"#ABCDEF"`, interpEaseInOut)}},
		"environment.fog.near":              {Keys: []Key{key(0, "25", interpLinear)}},
		"environment.fog.far":               {Keys: []Key{key(0, "0.5", interpLinear)}},
		"render.exposure_ev":                {Keys: []Key{key(0, "-2", "")}},
		"render.exposure_ev100":             {Keys: []Key{key(0, "20", interpConstant)}},
		"render.exposure_compensation":      {Keys: []Key{key(0, "2", interpEaseInOut)}},
	}
	old, err := encodeScene(s)
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeScene(old.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if err := Validate(decoded); err != nil {
		t.Fatal(err)
	}
	if got := decoded.Timeline.Range; got == nil || *got != *s.Timeline.Range {
		t.Errorf("range = %+v, want %+v", got, s.Timeline.Range)
	}
	for path, channel := range s.Animation {
		for i, want := range channel.Keys {
			if want.Interp == "" {
				want.Interp = interpLinear
			}
			got := decoded.Animation[path].Keys[i]
			if got.Frame != want.Frame || got.Interp != want.Interp || !bytes.Equal(got.Value, want.Value) {
				t.Errorf("%s key %d: got %+v, want %+v", path, i, got, want)
			}
		}
	}
	got := decoded.Objects[1].Animation["light.color"].Keys[0]
	if string(got.Value) != `"#AABBCC"` || got.Interp != interpEaseIn {
		t.Errorf("light key changed in storage: %+v", got)
	}
	repaired, _, err := completedScene(old.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if scene, ok := repaired.(Scene); !ok || scene.Animation["render.exposure_ev"].Keys[0].Interp != interpLinear {
		t.Errorf("read didn't complete old scene interps: %T", repaired)
	}
	current, err := encodeScene(decoded)
	if err != nil {
		t.Fatal(err)
	}
	view, _, err := completedScene(current.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if raw, ok := view.(json.RawMessage); !ok || !bytes.Equal(raw, current.Payload.Scene) {
		t.Errorf("current snapshot did not take the raw view path: %T", view)
	}

	area := &decoded.Objects[1]
	area.Light = &Light{Type: "area"}
	if err := completeLight(area.Light); err != nil {
		t.Fatal(err)
	}
	area.Animation = map[string]Channel{"light.intensity": {Keys: []Key{key(0, "100000", interpLinear)}}}
	if err := Validate(decoded); err != nil {
		t.Errorf("area light intensity at its limit: %v", err)
	}
}

func TestTimelineRejects(t *testing.T) {
	cases := []struct {
		name  string
		edit  func(s *Scene)
		check func(s *Scene) error
		want  string
		limit bool
	}{
		{name: "path outside the whitelist", want: "light.cast_shadow 不能打关键帧", edit: func(s *Scene) {
			s.Objects[1].Animation = map[string]Channel{"light.cast_shadow": {Keys: []Key{key(0, `true`, interpConstant)}}}
		}},
		{name: "camera channel on a light", want: "只有摄像机能打关键帧", edit: func(s *Scene) {
			s.Objects[1].Animation = map[string]Channel{"camera.focal_mm": {Keys: []Key{key(0, `50`, interpLinear)}}}
		}},
		{name: "empty channel", want: "没有关键帧", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"visible": {}}
		}},
		{name: "frames not increasing", want: "严格递增", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"transform.position": {Keys: []Key{key(10, `[0,0,0]`, interpLinear), key(10, `[1,0,0]`, interpLinear)}}}
		}},
		{name: "frame out of range", want: "帧号须在 0…100000", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"transform.position": {Keys: []Key{key(100001, `[0,0,0]`, interpLinear)}}}
		}},
		{name: "quaternion off unit length", want: "单位四元数", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"transform.rotation": {Keys: []Key{key(0, `[0,0,0,1.1]`, interpLinear)}}}
		}},
		{name: "value out of the field's range", want: "焦距须在 8…800", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"camera.focal_mm": {Keys: []Key{key(0, `5`, interpLinear)}}}
		}},
		{name: "value of the wrong type", want: "类型与属性不符", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"camera.focal_mm": {Keys: []Key{key(0, `"85"`, interpLinear)}}}
		}},
		{name: "null value", want: "缺少值", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"visible": {Keys: []Key{key(0, `null`, interpConstant)}}}
		}},
		{name: "linear on a discrete property", want: "不能插值", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"visible": {Keys: []Key{key(0, `true`, interpLinear)}}}
		}},
		{name: "ease on a discrete property", want: "不能插值", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"visible": {Keys: []Key{key(0, `true`, interpEaseOut)}}}
		}},
		{name: "unknown interp", want: "插值 interp 须为", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"camera.f_stop": {Keys: []Key{key(0, `2`, "bezier")}}}
		}},
		{name: "focus on a light", want: "只能对焦到基础体", edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"camera.focus_object_id": {Keys: []Key{key(0, `"`+pinnedLight+`"`, interpConstant)}}}
		}, check: func(s *Scene) error {
			return checkFocusTargets(s, map[string]bool{pinnedCamera: true})
		}},
		{name: "fps out of range", want: "fps", edit: func(s *Scene) { s.Timeline.FPS = 0 }},
		{name: "empty playback range", want: "播放区间", edit: func(s *Scene) { s.Timeline.Range = &FrameRange{Start: 10, End: 10} }},
		{name: "reversed playback range", want: "播放区间", edit: func(s *Scene) { s.Timeline.Range = &FrameRange{Start: 10, End: 5} }},
		{name: "negative playback start", want: "播放区间", edit: func(s *Scene) { s.Timeline.Range = &FrameRange{Start: -1, End: 5} }},
		{name: "playback end beyond frame limit", want: "播放区间", edit: func(s *Scene) { s.Timeline.Range = &FrameRange{End: maxFrame + 1} }},
		{name: "bad marker id", want: "smk_", edit: func(s *Scene) {
			s.Timeline.Markers = []Marker{{ID: "smk_1", Frame: 0}}
		}},
		{name: "duplicate marker id", want: "重复", edit: func(s *Scene) {
			s.Timeline.Markers = []Marker{marker(1, 0, ""), marker(1, 5, "")}
		}},
		{name: "duplicate marker frame", want: "帧号 5 重复", edit: func(s *Scene) {
			s.Timeline.Markers = []Marker{marker(1, 5, ""), marker(2, 5, "")}
		}},
		{name: "markers out of order", want: "升序", edit: func(s *Scene) {
			s.Timeline.Markers = []Marker{marker(1, 5, ""), marker(2, 0, "")}
		}},
		{name: "marker frame out of range", want: "帧号须在", edit: func(s *Scene) {
			s.Timeline.Markers = []Marker{marker(1, -1, "")}
		}},
		{name: "marker bound to a light", want: "不是摄像机", edit: func(s *Scene) {
			s.Timeline.Markers = []Marker{marker(1, 0, pinnedLight)}
		}, check: checkMarkerCameras},
		{name: "marker bound to a missing camera", want: "不存在", edit: func(s *Scene) {
			s.Timeline.Markers = []Marker{marker(1, 0, "sobj_000000000000000000009")}
		}, check: checkMarkerCameras},
		{name: "over 200 markers", limit: true, edit: func(s *Scene) {
			s.Timeline.Markers = nil
			for i := range maxMarkers + 1 {
				s.Timeline.Markers = append(s.Timeline.Markers, marker(i, i, ""))
			}
		}},
		{name: "over 1000 keys in a channel", limit: true, edit: func(s *Scene) {
			s.Objects[0].Animation = map[string]Channel{"transform.position": {Keys: manyKeys(maxChannelKeys + 1)}}
		}},
		{name: "over 20000 keys in a scene", limit: true, edit: func(s *Scene) {
			for g := range maxSceneKeys/(2*maxChannelKeys) + 1 {
				o := groupAt(g)
				o.Animation = map[string]Channel{
					"transform.position": {Keys: manyKeys(maxChannelKeys)},
					"transform.scale":    {Keys: manyKeys(maxChannelKeys)},
					"visible":            {Keys: []Key{key(0, `true`, interpConstant)}},
				}
				for i := range o.Animation["transform.scale"].Keys {
					o.Animation["transform.scale"].Keys[i].Value = json.RawMessage(`[1,1,1]`)
				}
				s.Objects = append(s.Objects, o)
			}
			s.Objects[0].Animation = map[string]Channel{"transform.position": {Keys: manyKeys(maxChannelKeys)}}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := pinnedScene(t, `{"mode":"lit"}`)
			c.edit(&s)
			check := c.check
			if check == nil {
				check = func(s *Scene) error { return Validate(*s) }
			}
			err := check(&s)
			switch {
			case err == nil:
				t.Fatal("accepted")
			case c.limit && !errors.Is(err, creativedocument.ErrSizeLimit):
				t.Fatalf("err = %v, want a size limit", err)
			case !c.limit && !errors.Is(err, creativeops.ErrValidation):
				t.Fatalf("err = %v, want a validation error", err)
			case !c.limit && !strings.Contains(err.Error(), c.want):
				t.Fatalf("err = %v, want it to say %q", err, c.want)
			}
		})
	}
}

func TestTimelineRejectsIncompatibleAnimation(t *testing.T) {
	spot := &Light{Type: "spot"}
	if err := completeLight(spot); err != nil {
		t.Fatal(err)
	}
	physical := sceneOf(t, physicalSky, `{"mode":"lit"}`, `{}`).Environment.Sky
	for _, tc := range []struct {
		name, path, value, message string
		object                     bool
		edit                       func(*Scene)
	}{
		{name: "light channel on a camera", path: "light.color", value: `"#112233"`, object: true, message: "只有灯光"},
		{name: "light channel without light", path: "light.intensity", value: "30", object: true, message: "animation.clear", edit: func(s *Scene) {
			s.Objects[0].Kind, s.Objects[0].Camera = KindLight, nil
		}},
		{name: "point angle", path: "light.angle", value: "1", object: true, message: "animation.clear", edit: func(s *Scene) {
			s.Objects[0].Kind, s.Objects[0].Camera, s.Objects[0].Light = KindLight, nil, s.Objects[1].Light
		}},
		{name: "spot intensity", path: "light.intensity", value: "1480", object: true, message: "0…1000", edit: func(s *Scene) {
			s.Objects[0].Kind, s.Objects[0].Camera, s.Objects[0].Light = KindLight, nil, spot
		}},
		{name: "local time under procedural sky", path: "environment.sky.local_time", value: `"12:30"`, message: "animation.clear"},
		{name: "fog channel without fog", path: "environment.fog.color", value: `"#112233"`, message: "animation.clear"},
		{name: "bad clock", path: "environment.sky.local_time", value: `"24:00"`, message: "HH:MM", edit: func(s *Scene) {
			s.Environment.Sky = physical
		}},
		{name: "short hex color", path: "environment.ambient.color", value: `"#AAB"`, message: "#rrggbb"},
		{name: "nonhex color", path: "environment.ambient.color", value: `"#AABBXZ"`, message: "#rrggbb"},
		{name: "negative fog distance", path: "environment.fog.far", value: "-1", message: "大于 0", edit: func(s *Scene) {
			s.Environment.Fog = &Fog{Color: "#AABBCC", Near: 1, Far: 10}
		}},
		{name: "ev100 out of range", path: "render.exposure_ev100", value: "21", message: "须在 -10…20"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := pinnedScene(t, `{"mode":"lit"}`)
			if tc.edit != nil {
				tc.edit(&s)
			}
			animation := map[string]Channel{tc.path: {Keys: []Key{key(0, tc.value, interpLinear)}}}
			if tc.object {
				s.Objects[0].Animation = animation
			} else {
				s.Animation = animation
			}
			err := Validate(s)
			if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(err.Error(), tc.path) || !strings.Contains(err.Error(), tc.message) {
				t.Fatalf("Validate = %v, want rejection of %s mentioning %q", err, tc.path, tc.message)
			}
		})
	}
}

func TestTimelineRejectsKeysWithMissingTargets(t *testing.T) {
	s := pinnedScene(t, `{"mode":"lit"}`)
	for _, tc := range []struct {
		path, value string
	}{
		{path: "environment.fog.color", value: `"#ffffff"`},
		{path: "environment.fog.near", value: "1"},
		{path: "environment.fog.far", value: "10"},
	} {
		t.Run(tc.path, func(t *testing.T) {
			spec := lookupSceneChannel(tc.path)
			if err := checkSceneKey(&s, spec, key(0, tc.value, interpLinear)); err == nil || err.Error() != "场景未开启雾" {
				t.Fatalf("key without fog: %v, want missing fog error", err)
			}
			err := checkSceneChannelCompat(s, spec, false /* withClearHint */)
			if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(err.Error(), tc.path) || strings.Contains(err.Error(), "animation.clear") {
				t.Fatalf("channel without fog: %v, want validation without a clear hint", err)
			}
		})
	}
	t.Run("light.intensity", func(t *testing.T) {
		o := Object{Kind: KindLight}
		if err := checkObjectKey(&o, lookupChannel("light.intensity"), key(0, "10", interpLinear)); err == nil || err.Error() != "缺少 light" {
			t.Fatalf("key without light: %v, want missing light error", err)
		}
	})
}

func TestTimelineBoneIsolationWritesEachAnchorOnce(t *testing.T) {
	const path = "pose.hips.position"
	spec := lookupChannel(path)
	base := json.RawMessage(`[0,0,0]`)
	before := []Key{key(0, `[0,0,0]`, interpLinear), key(60, `[0.01,0,0]`, interpLinear)}
	markers := []Marker{marker(1, 19, ""), marker(2, 55, "")}
	writes, err := isolateShotKeys(before, base, spec, markers, 55, json.RawMessage(`[0.02,0,0]`))
	if err != nil {
		t.Fatal(err)
	}
	if len(writes) != 2 || writes[0].Frame != 19 || writes[1].Frame != 55 || string(writes[0].Value) != "[0.00317,0,0]" {
		t.Fatalf("want one rounded anchor at 19 and the edit at 55, got %+v", writes)
	}
}

func TestTimelineRejectsCombinedKeyLimit(t *testing.T) {
	s := pinnedScene(t, `{"mode":"lit"}`)
	for i := range maxSceneKeys/maxChannelKeys - 1 {
		o := groupAt(i)
		o.Animation = map[string]Channel{"transform.position": {Keys: manyKeys(maxChannelKeys)}}
		s.Objects = append(s.Objects, o)
	}
	keys := make([]Key, maxChannelKeys)
	for i := range keys {
		keys[i] = key(i, "2", interpLinear)
	}
	s.Animation = map[string]Channel{"render.exposure_ev": {Keys: keys}}
	if err := Validate(s); err != nil {
		t.Fatalf("exactly 20000 keys: %v", err)
	}
	s.Animation["render.exposure_ev100"] = Channel{Keys: []Key{key(0, "12", interpLinear)}}
	var limit *creativedocument.LimitError
	if err := Validate(s); !errors.As(err, &limit) || limit.Limit != maxSceneKeys {
		t.Fatalf("20001 combined keys: got %v, want limit %d", err, maxSceneKeys)
	}
}
func TestTimelineCommandMarkerUnits(t *testing.T) {
	s := pinnedScene(t, `{"mode":"lit"}`)
	m := marker(1, 40, pinnedCamera)
	s.Timeline.Markers = []Marker{m}
	snap, err := encodeScene(s)
	if err != nil {
		t.Fatal(err)
	}
	cur := creativedocument.Current{Content: creativecontent.Revision{Payload: snap.Payload}}
	scene := sceneType{}
	renderAt := func(id string, frame int) json.RawMessage {
		return json.RawMessage(fmt.Sprintf(`{"op":"set_render","animation":{"marker_id":%q,"set":[{"path":"render.exposure_ev","frame":%d,"value":2}]}}`, id, frame))
	}
	freeRender := json.RawMessage(`{"op":"set_render","animation":{"set":[{"path":"render.exposure_ev","frame":5,"value":2}]}}`)
	environment := json.RawMessage(fmt.Sprintf(`{"op":"set_environment","animation":{"marker_id":%q,"set":[{"path":"environment.ambient.color","frame":40,"value":"#AABBCC"}]}}`, m.ID))
	timeline := json.RawMessage(`{"op":"set_timeline","timeline":{"range":{"start":0,"end":80}}}`)
	touch := func(ops ...json.RawMessage) ([]string, error) {
		return scene.Touched(t.Context(), store.TxAccountScope{}, cur, creativedocument.Photographer, ops)
	}
	touched, err := touch(renderAt(m.ID, 40), environment)
	if err != nil || !slices.Equal(touched, []string{unitRender, unitEnvironment, unitTimeline}) {
		t.Fatalf("marker edits touch %v: %v", touched, err)
	}
	if touched, err := touch(freeRender); err != nil || !slices.Equal(touched, []string{unitRender}) {
		t.Fatalf("free-frame edit touches %v: %v", touched, err)
	}
	for _, invalidID := range []string{`""`, "null"} {
		raw := json.RawMessage(fmt.Sprintf(`{"op":"set_render","animation":{"marker_id":%s,"set":[{"path":"render.exposure_ev","frame":5,"value":2}]}}`, invalidID))
		_, err := touch(raw)
		var field *creativeops.FieldError
		if !errors.Is(err, creativeops.ErrValidation) || !errors.As(err, &field) || field.Path != "animation.marker_id" {
			t.Errorf("marker ID %s: %v, want validation at animation.marker_id", invalidID, err)
		}
	}
	if _, err := touch(renderAt(m.ID, 40), timeline); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("timeline and marker write accepted together: %v", err)
	}
	if _, err := touch(renderAt(m.ID, 40), freeRender); !errors.Is(err, creativeops.ErrValidation) {
		t.Fatalf("duplicate unit write accepted: %v", err)
	}
	apply := func(ops ...json.RawMessage) (creativedocument.Snapshot, creativedocument.Changes, error) {
		return scene.Apply(t.Context(), store.TxAccountScope{}, cur, creativedocument.Photographer, nil, ops)
	}
	for _, tc := range []struct {
		name, message string
		ops           []json.RawMessage
	}{
		{name: "missing marker", message: "不存在", ops: []json.RawMessage{renderAt(marker(2, 40, "").ID, 40)}},
		{name: "key at stale frame", message: "须包含第 40 帧", ops: []json.RawMessage{renderAt(m.ID, 10)}},
		{name: "timeline write in batch", message: "不能与 set_timeline 同批", ops: []json.RawMessage{timeline, renderAt(m.ID, 40)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, _, err := apply(tc.ops...)
			if !errors.Is(err, creativeops.ErrValidation) || !strings.Contains(err.Error(), tc.message) {
				t.Fatalf("got %v, want %q", err, tc.message)
			}
		})
	}
	out, changes, err := apply(renderAt(m.ID, 40), environment)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(changes.Changed, []string{unitEnvironment, unitRender}) || len(changes.Removed) != 0 || len(changes.Annotated) != 0 {
		t.Fatalf("isolated write changes: %+v", changes)
	}
	next, err := decodeScene(out.Payload)
	if err != nil {
		t.Fatal(err)
	}
	got := next.Animation["environment.ambient.color"].Keys[0]
	if string(got.Value) != `"#AABBCC"` || got.Interp != interpLinear || !slices.Equal(next.Timeline.Markers, s.Timeline.Markers) {
		t.Fatalf("stored key %+v or timeline %+v differs from request", got, next.Timeline)
	}
}

func TestTimelineCommandRange(t *testing.T) {
	s := pinnedScene(t, `{"mode":"lit"}`)
	s.Timeline.Range = &FrameRange{Start: 1, End: 10}
	for _, tc := range []struct {
		name, rangeJSON string
		want            *FrameRange
		invalid         bool
	}{
		{name: "write", rangeJSON: `{"start":0,"end":80}`, want: &FrameRange{End: 80}},
		{name: "clear", rangeJSON: "null"},
		{name: "missing start", rangeJSON: `{"end":80}`, invalid: true},
		{name: "unknown field", rangeJSON: `{"start":0,"end":80,"step":2}`, invalid: true},
		{name: "out of range", rangeJSON: `{"start":-1,"end":80}`, invalid: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw := json.RawMessage(`{"op":"set_timeline","timeline":{"range":` + tc.rangeJSON + `}}`)
			op, err := decodeOp(raw)
			if err != nil {
				t.Fatal(err)
			}
			next := s
			err = op.apply(nil, &next, newChangeSet())
			if tc.invalid {
				if !errors.Is(err, creativeops.ErrValidation) {
					t.Fatalf("invalid range %s: %v", tc.rangeJSON, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			got := next.Timeline.Range
			if (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want || *s.Timeline.Range != (FrameRange{Start: 1, End: 10}) {
				t.Fatalf("range = %+v, want %+v, input range %+v", got, tc.want, s.Timeline.Range)
			}
		})
	}
}

func TestRestoreSceneAnimation(t *testing.T) {
	const ambient, exposure = "environment.ambient.intensity", "render.exposure_ev"
	old := pinnedScene(t, `{"mode":"lit"}`)
	old.Animation = map[string]Channel{
		ambient:  {Keys: []Key{key(0, "1", interpLinear)}},
		exposure: {Keys: []Key{key(0, "2", interpLinear)}},
	}
	cur := old
	cur.Animation = map[string]Channel{
		ambient:  {Keys: []Key{key(0, "5", interpLinear)}},
		exposure: {Keys: []Key{key(0, "3", interpLinear)}},
	}
	next, changes, err := restoreUnits(old, cur, []string{unitEnvironment})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(changes.Changed, []string{unitEnvironment}) || len(next.Animation) != 2 ||
		string(next.Animation[ambient].Keys[0].Value) != "1" || string(next.Animation[exposure].Keys[0].Value) != "3" ||
		string(cur.Animation[ambient].Keys[0].Value) != "5" {
		t.Fatalf("restored animation %v, changes %+v, input animation %v", next.Animation, changes, cur.Animation)
	}
	raw, err := unitView(t.Context(), store.ReadTxAccountScope{}, next, []string{unitEnvironment})
	if err != nil {
		t.Fatal(err)
	}
	var view struct {
		Scene struct {
			Animation map[string]Channel `json:"animation"`
		} `json:"scene"`
	}
	if err := json.Unmarshal(raw, &view); err != nil {
		t.Fatal(err)
	}
	if anim := view.Scene.Animation; len(anim) != 1 || string(anim[ambient].Keys[0].Value) != "1" {
		t.Fatalf("environment unit view: %s", raw)
	}
	old.Animation = nil
	cleared, _, err := restoreUnits(old, next, []string{unitEnvironment, unitRender})
	if err != nil || cleared.Animation != nil {
		t.Fatalf("restoring both unkeyed units returned animation %v: %v", cleared.Animation, err)
	}
}
