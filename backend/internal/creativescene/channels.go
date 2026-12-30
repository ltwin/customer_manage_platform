package creativescene

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

// Keyframe channels and shot markers (data: 场景时间线). Scene and object
// animation maps channel paths to keyframes. channels.json lists the paths,
// their units, compatibility and sampling (patterns: 关键帧求值).
// Bone channels (scene-pose-system
// child 4) are rows with a rig: pose.<bone> stands for any standard bone and
// pose.node:<index> for any node index, so they are resolved by boneChannel
// rather than listed.
//
// channelsJSON is the only copy of the list; make generate copies it to the
// frontend, which routes edits and draws key states from it.
//
//go:embed channels.json
var channelsJSON []byte

const (
	defaultFPS     = 24
	maxFPS         = 120
	maxMarkers     = 200
	maxFrame       = 100000
	maxChannelKeys = 1000
	maxSceneKeys   = 20000

	interpConstant  = "constant"
	interpLinear    = "linear"
	interpEaseIn    = "ease_in"
	interpEaseOut   = "ease_out"
	interpEaseInOut = "ease_in_out"
)

func validInterp(interp string) bool {
	switch interp {
	case interpConstant, interpLinear, interpEaseIn, interpEaseOut, interpEaseInOut:
		return true
	}
	return false
}

var markerIDPattern = regexp.MustCompile(`^smk_[A-Za-z0-9_-]{21}$`)

// sampleKind is how a channel's value goes between two keys.
type sampleKind int

const (
	sampleNumber sampleKind = iota
	sampleVector
	sampleQuaternion
	// sampleDiscrete values only step: booleans, enums, strings and arrays
	// read as a whole such as sensor_mm.
	sampleDiscrete
	sampleColor
	sampleTimeHHMM
)

type channelSpec struct {
	path string
	// content puts the channel in object:<id>:content, else object:<id>,
	// next to the base field it keys.
	content bool
	// camera limits the channel to camera objects.
	camera bool
	sample sampleKind
	// rig is humanoid or skeleton for a bone channel, which only a model
	// instance may have; bone is its pose key and position says which field.
	rig      string
	bone     string
	position bool
	// field points at the base field the channel's value lands in. For a
	// camera channel o.Camera is set (channelOf checks the kind first). A
	// bone channel's is a *boneField.
	field      func(o *Object) any
	lightTypes []string
	// Scene channels write a field of the environment or render unit.
	unit        string
	sceneField  func(s *Scene) any
	skyKinds    []string
	requiresFog bool
}

const (
	rigHumanoid = "humanoid"
	rigSkeleton = "skeleton"
	posePrefix  = "pose."
)

// boneField is a bone channel's base field: one field of a pose entry, which
// a map does not let a pointer reach. set needs *pose to be the object's own
// map, not one it shares with another scene.
type boneField struct {
	pose     *Pose
	bone     string
	position bool
}

// get is the base value: the entry's field, or rest when it has none.
func (b *boneField) get() []float64 {
	e := (*b.pose)[b.bone]
	switch {
	case b.position && e.Position != nil:
		return e.Position
	case b.position:
		return []float64{0, 0, 0}
	case e.Rotation != nil:
		return e.Rotation
	}
	return []float64{0, 0, 0, 1}
}

func (b *boneField) set(v []float64) {
	if *b.pose == nil {
		*b.pose = Pose{}
	}
	e := (*b.pose)[b.bone]
	if b.position {
		e.Position = v
	} else {
		e.Rotation = v
	}
	(*b.pose)[b.bone] = e
}

// normalizeWritten normalizes only this bone field in place (dropping rest values
// and empty pose entries) so EvaluateAt never re-rounds untouched base bones.
func (b *boneField) normalizeWritten() {
	if *b.pose == nil {
		return
	}
	e, ok := (*b.pose)[b.bone]
	if !ok {
		return
	}
	if b.position {
		if e.Position != nil {
			if r := roundAll(e.Position, posePositionScale); slices.ContainsFunc(r, func(x float64) bool { return x != 0 }) {
				e.Position = r
			} else {
				e.Position = nil
			}
		}
	} else if e.Rotation != nil {
		var q []float64
		if isCanonicalBoneQuaternion(e.Rotation, quatLength(e.Rotation)) {
			q = canonicalHemisphere(roundAll(e.Rotation, poseRotationScale))
		} else {
			q = canonicalQuaternion(e.Rotation)
		}
		if !slices.Equal(q, []float64{0, 0, 0, 1}) {
			e.Rotation = q
		} else {
			e.Rotation = nil
		}
	}
	if e.Rotation != nil || e.Position != nil {
		(*b.pose)[b.bone] = e
	} else {
		delete(*b.pose, b.bone)
	}
	if len(*b.pose) == 0 {
		*b.pose = nil
	}
}

// channelFields are the base fields of channels.json, by path.
var channelFields = map[string]func(o *Object) any{
	"transform.position":           func(o *Object) any { return &o.Transform.Position },
	"transform.rotation":           func(o *Object) any { return &o.Transform.Rotation },
	"transform.scale":              func(o *Object) any { return &o.Transform.Scale },
	"tracking":                     func(o *Object) any { return &o.Tracking },
	"visible":                      func(o *Object) any { return &o.Visible },
	"camera.focal_mm":              func(o *Object) any { return &o.Camera.FocalMM },
	"camera.f_stop":                func(o *Object) any { return &o.Camera.FStop },
	"camera.focus":                 func(o *Object) any { return &o.Camera.Focus },
	"camera.exposure_compensation": func(o *Object) any { return &o.Camera.ExposureCompensation },
	"camera.iso":                   func(o *Object) any { return &o.Camera.ISO },
	"camera.shutter_s":             func(o *Object) any { return &o.Camera.ShutterS },
	"camera.sensor_mm":             func(o *Object) any { return &o.Camera.SensorMM },
	"camera.aspect":                func(o *Object) any { return &o.Camera.Aspect },
	"camera.depth_of_field":        func(o *Object) any { return &o.Camera.DepthOfField },
	"camera.focus_object_id":       func(o *Object) any { return &o.Camera.FocusObjectID },
	"camera.exposure_mode":         func(o *Object) any { return &o.Camera.ExposureMode },
	"light.fixture":                func(o *Object) any { return &o.Light.Fixture },
	"light.intensity":              func(o *Object) any { return &o.Light.Intensity },
	"light.color":                  func(o *Object) any { return &o.Light.Color },
	"light.distance":               func(o *Object) any { return &o.Light.Distance },
	"light.angle":                  func(o *Object) any { return &o.Light.Angle },
	"light.penumbra":               func(o *Object) any { return &o.Light.Penumbra },
}

var sceneChannelFields = map[string]func(s *Scene) any{
	"environment.sky.color":             func(s *Scene) any { return &s.Environment.Sky.Color },
	"environment.sky.sun_elevation_deg": func(s *Scene) any { return &s.Environment.Sky.SunElevationDeg },
	"environment.sky.sun_azimuth_deg":   func(s *Scene) any { return &s.Environment.Sky.SunAzimuthDeg },
	"environment.sky.local_time":        func(s *Scene) any { return &s.Environment.Sky.LocalTime },
	"environment.ambient.color":         func(s *Scene) any { return &s.Environment.Ambient.Color },
	"environment.ambient.intensity":     func(s *Scene) any { return &s.Environment.Ambient.Intensity },
	"environment.fog.color":             func(s *Scene) any { return &s.Environment.Fog.Color },
	"environment.fog.near":              func(s *Scene) any { return &s.Environment.Fog.Near },
	"environment.fog.far":               func(s *Scene) any { return &s.Environment.Fog.Far },
	"render.exposure_ev":                func(s *Scene) any { return &s.Render.ExposureEV },
	"render.exposure_ev100":             func(s *Scene) any { return &s.Render.ExposureEV100 },
	"render.exposure_compensation":      func(s *Scene) any { return &s.Render.ExposureCompensation },
}

var channelByPath, sceneChannelByPath = loadChannels()

func loadChannels() (map[string]*channelSpec, map[string]*channelSpec) {
	var list []struct {
		Path        string   `json:"path"`
		Scope       string   `json:"scope"`
		Unit        string   `json:"unit"`
		CameraOnly  bool     `json:"camera_only"`
		Rig         string   `json:"rig"`
		Sample      string   `json:"sample"`
		LightTypes  []string `json:"light_types"`
		SkyKinds    []string `json:"sky_kinds"`
		RequiresFog bool     `json:"requires_fog"`
	}
	if err := json.Unmarshal(channelsJSON, &list); err != nil {
		panic(fmt.Sprintf("creativescene: channels.json: %v", err))
	}
	samples := map[string]sampleKind{
		"number": sampleNumber, "vector": sampleVector,
		"quaternion": sampleQuaternion, "discrete": sampleDiscrete,
		"color": sampleColor, "time_hhmm": sampleTimeHHMM,
	}
	objects := make(map[string]*channelSpec, len(channelFields))
	scene := make(map[string]*channelSpec, len(sceneChannelFields))
	bones := maps.Clone(boneTemplates)
	for _, c := range list {
		sample, ok := samples[c.Sample]
		if !ok {
			panic(fmt.Sprintf("creativescene: channels.json: bad sample for %q", c.Path))
		}
		if c.Scope == "scene" {
			field := sceneChannelFields[c.Path]
			if field == nil || scene[c.Path] != nil || (c.Unit != unitEnvironment && c.Unit != unitRender) ||
				!strings.HasPrefix(c.Path, c.Unit+".") || c.Rig != "" || c.CameraOnly || len(c.LightTypes) > 0 ||
				c.RequiresFog != strings.HasPrefix(c.Path, "environment.fog.") ||
				(len(c.SkyKinds) > 0) != strings.HasPrefix(c.Path, "environment.sky.") ||
				slices.ContainsFunc(c.SkyKinds, func(k string) bool { return k != "procedural" && k != SkyPhysical && k != "color" }) {
				panic(fmt.Sprintf("creativescene: channels.json: bad scene entry %q", c.Path))
			}
			scene[c.Path] = &channelSpec{path: c.Path, sample: sample, unit: c.Unit, sceneField: field, skyKinds: c.SkyKinds, requiresFog: c.RequiresFog}
			continue
		}
		if c.Scope != "" || c.RequiresFog || len(c.SkyKinds) > 0 ||
			(len(c.LightTypes) > 0) != strings.HasPrefix(c.Path, "light.") ||
			slices.ContainsFunc(c.LightTypes, func(t string) bool { return lightFields[t] == nil }) {
			panic(fmt.Sprintf("creativescene: channels.json: bad object entry %q", c.Path))
		}
		if c.Rig != "" {
			// A bone row is one boneChannel resolves, on the content unit.
			want, known := bones[c.Path]
			if !known || want.rig != c.Rig || want.sample != sample || c.Unit != "content" || c.CameraOnly {
				panic(fmt.Sprintf("creativescene: channels.json: bad bone entry %q", c.Path))
			}
			delete(bones, c.Path)
			continue
		}
		field := channelFields[c.Path]
		if field == nil || objects[c.Path] != nil || (c.Unit != "placement" && c.Unit != "content") ||
			c.CameraOnly != strings.HasPrefix(c.Path, "camera.") ||
			(c.Unit == "content") != (c.CameraOnly || len(c.LightTypes) > 0) {
			panic(fmt.Sprintf("creativescene: channels.json: bad entry %q", c.Path))
		}
		objects[c.Path] = &channelSpec{path: c.Path, content: c.Unit == "content", camera: c.CameraOnly, sample: sample, field: field, lightTypes: c.LightTypes}
	}
	if len(objects) != len(channelFields) || len(scene) != len(sceneChannelFields) || len(bones) != 0 {
		panic("creativescene: channels.json and channel field tables differ")
	}
	return objects, scene
}

// boneTemplates are the bone rows boneChannel knows; loadChannels checks
// channels.json lists exactly these.
var boneTemplates = map[string]struct {
	rig    string
	sample sampleKind
}{
	"pose.<bone>.rotation":       {rigHumanoid, sampleQuaternion},
	"pose.hips.position":         {rigHumanoid, sampleVector},
	"pose.node:<index>.rotation": {rigSkeleton, sampleQuaternion},
}

// lookupChannel is the spec of any whitelisted path, bone channels included,
// whatever the object; nil when the path is not one.
func lookupChannel(path string) *channelSpec {
	if c := channelByPath[path]; c != nil {
		return c
	}
	return boneChannel(path)
}

func lookupSceneChannel(path string) *channelSpec { return sceneChannelByPath[path] }

func sceneUnitChannels(s Scene, unit string) map[string]Channel {
	out := make(map[string]Channel, len(s.Animation))
	for path, ch := range s.Animation {
		if spec := lookupSceneChannel(path); spec != nil && spec.unit == unit {
			out[path] = ch
		}
	}
	return out
}

// boneChannel resolves pose.<bone>.rotation, pose.hips.position and
// pose.node:<index>.rotation, the index without leading zeros.
func boneChannel(path string) *channelSpec {
	rest, ok := strings.CutPrefix(path, posePrefix)
	if !ok {
		return nil
	}
	spec := &channelSpec{path: path, content: true}
	switch bone, ok := strings.CutSuffix(rest, ".rotation"); {
	case ok && humanoidBoneSet[bone]:
		spec.rig, spec.bone, spec.sample = rigHumanoid, bone, sampleQuaternion
	case ok:
		if _, node := poseNode(bone); !node {
			return nil
		}
		spec.rig, spec.bone, spec.sample = rigSkeleton, bone, sampleQuaternion
	case rest == hipsBone+".position":
		spec.rig, spec.bone, spec.sample, spec.position = rigHumanoid, hipsBone, sampleVector, true
	default:
		return nil
	}
	spec.field = func(o *Object) any { return &boneField{pose: &o.Pose, bone: spec.bone, position: spec.position} }
	return spec
}

// channelOf is the spec of path on an object of kind, or nil when the path
// is not animatable there.
func channelOf(path, kind string) *channelSpec {
	c := lookupChannel(path)
	if c == nil || (c.camera && kind != KindCamera) || (c.rig != "" && kind != KindModelInstance) ||
		(len(c.lightTypes) > 0 && kind != KindLight) {
		return nil
	}
	return c
}

// unitChannels are o's channels in its content unit, or its placement unit.
func unitChannels(o Object, content bool) map[string]Channel {
	out := make(map[string]Channel, len(o.Animation))
	for path, ch := range o.Animation {
		if spec := lookupChannel(path); spec != nil && spec.content == content {
			out[path] = ch
		}
	}
	return out
}

// completeTimeline gives a scene stored before timelines existed the empty
// one (data: 场景时间线).
func completeTimeline(s *Scene) {
	if s.Timeline == nil {
		s.Timeline = &Timeline{FPS: defaultFPS}
	}
	if s.Timeline.Markers == nil {
		s.Timeline.Markers = []Marker{}
	}
}

func completeKeyInterp(spec *channelSpec, k *Key) {
	if k.Interp == "" {
		k.Interp = interpLinear
		if spec.sample == sampleDiscrete {
			k.Interp = interpConstant
		}
	}
}

// completeKey fills a newly written key's default interp and normalizes/rounds
// quaternion and bone values once so stored keys are never re-rounded later.
func completeKey(spec *channelSpec, k *Key) {
	completeKeyInterp(spec, k)
	if spec.rig != "" && spec.sample == sampleQuaternion {
		k.Value = completeBoneQuaternion(k.Value)
		return
	}
	if spec.sample == sampleQuaternion {
		k.Value = normalizedQuaternion(k.Value)
	}
	if spec.rig != "" {
		k.Value = roundedBoneValue(k.Value, spec.position)
	}
}

// completeAnimation fills the interp a key leaves out (linear, constant for
// a discrete channel) and stores quaternion keys normalized; one too far off
// unit length is left for Validate to refuse.
func completeAnimation(o *Object) {
	if len(o.Animation) == 0 {
		o.Animation = nil
		return
	}
	for path, ch := range o.Animation {
		spec := channelOf(path, o.Kind)
		if spec == nil {
			continue
		}
		for i := range ch.Keys {
			completeKey(spec, &ch.Keys[i])
		}
	}
}

// completeAnimationInterps fills only missing interps when decoding stored
// snapshots so already-rounded bone quaternions are not re-normalized.
func completeAnimationInterps(o *Object) {
	if len(o.Animation) == 0 {
		o.Animation = nil
		return
	}
	for path, ch := range o.Animation {
		spec := channelOf(path, o.Kind)
		if spec == nil {
			continue
		}
		for i := range ch.Keys {
			completeKeyInterp(spec, &ch.Keys[i])
		}
	}
}

func completeSceneAnimationInterps(s *Scene) {
	for path, ch := range s.Animation {
		if spec := lookupSceneChannel(path); spec != nil {
			for i := range ch.Keys {
				completeKeyInterp(spec, &ch.Keys[i])
			}
		}
	}
}

// roundedBoneValue stores a bone key to the decimals of data: 场景文档「姿态」:
// 6 for a quaternion, already normalized, 5 for an offset. Unlike the base
// pose it keeps the quaternion's sign, which slerp between keys relies on.
func roundedBoneValue(raw json.RawMessage, position bool) json.RawMessage {
	var v []float64
	if json.Unmarshal(raw, &v) != nil || !allFinite(v) {
		return raw
	}
	scale := poseRotationScale
	if position {
		scale = posePositionScale
	}
	out, err := json.Marshal(roundAll(v, scale))
	if err != nil {
		return raw
	}
	return out
}

func normalizedQuaternion(raw json.RawMessage) json.RawMessage {
	var q []float64
	if json.Unmarshal(raw, &q) != nil || len(q) != 4 {
		return raw
	}
	n := math.Sqrt(q[0]*q[0] + q[1]*q[1] + q[2]*q[2] + q[3]*q[3])
	deviation := math.Abs(n - 1)
	// A sampled unit quaternion can land a few ULPs from unit length.
	// Keep its exact components so a stored anchor preserves the fingerprint.
	if !finite(n) || deviation <= 1e-14 || deviation > quaternionSlack {
		return raw
	}
	out, err := json.Marshal([]float64{q[0] / n, q[1] / n, q[2] / n, q[3] / n})
	if err != nil {
		return raw
	}
	return out
}

// isCanonicalBoneQuaternion reports whether q is already a 6-decimal-rounded
// unit quaternion. Keeping such values intact prevents a second normalize+round
// pass (e.g. preserve_frames anchoring or EvaluateAt) from drifting by 1e-6.
func isCanonicalBoneQuaternion(q []float64, n float64) bool {
	if len(q) != 4 || !finite(n) || math.Abs(n-1) > 1.5e-6 {
		return false
	}
	for _, c := range q {
		if math.Abs(c) > 1 || math.Round(c*poseRotationScale)/poseRotationScale != c {
			return false
		}
	}
	return true
}

func canonicalHemisphere(out []float64) []float64 {
	for _, c := range []float64{out[3], out[0], out[1], out[2]} {
		if c == 0 {
			continue
		}
		if c < 0 {
			for i := range out {
				out[i] = -out[i] + 0
			}
		}
		break
	}
	return out
}

func completeBoneQuaternion(raw json.RawMessage) json.RawMessage {
	var q []float64
	if json.Unmarshal(raw, &q) != nil || len(q) != 4 || !allFinite(q) {
		return raw
	}
	n := quatLength(q)
	deviation := math.Abs(n - 1)
	if !finite(n) || deviation > quaternionSlack {
		return raw
	}
	if isCanonicalBoneQuaternion(q, n) {
		out, err := json.Marshal(roundAll(q, poseRotationScale))
		if err != nil {
			return raw
		}
		return out
	}
	if deviation > 1e-14 {
		q = []float64{q[0] / n, q[1] / n, q[2] / n, q[3] / n}
	}
	out, err := json.Marshal(roundAll(q, poseRotationScale))
	if err != nil {
		return raw
	}
	return out
}

// validateTimeline checks the markers' own shape; which camera a marker
// names is checked only when written (checkMarkerCameras).
func validateTimeline(t *Timeline) error {
	if t == nil {
		return nil
	}
	if t.FPS < 1 || t.FPS > maxFPS {
		return invalid("时间线帧率 fps 须在 1…%d 之间", maxFPS)
	}
	if err := validateFrameRange(t.Range); err != nil {
		return err
	}
	if len(t.Markers) > maxMarkers {
		return &creativedocument.LimitError{Limit: maxMarkers, Message: fmt.Sprintf("分镜不能超过 %d 个", maxMarkers)}
	}
	variants := make(map[string]string)
	ids := make(map[string]bool, len(t.Markers))
	for i, m := range t.Markers {
		if !markerIDPattern.MatchString(m.ID) {
			return invalid("分镜 ID %q 须为 smk_ 加 21 位字母、数字、_ 或 -", m.ID)
		}
		if ids[m.ID] {
			return invalid("分镜 ID %s 重复", m.ID)
		}
		ids[m.ID] = true
		if err := checkCast(m); err != nil {
			return err
		}
		if m.VariantOf != "" || m.VariantKind != "" {
			if !markerIDPattern.MatchString(m.VariantOf) || (m.VariantKind != "camera" && m.VariantKind != "light" && m.VariantKind != "pose") {
				return invalid("分镜 %s 需要有效的原镜和备选类型", m.ID)
			}
			variants[m.ID] = m.VariantOf
		}
		if utf8.RuneCountInString(m.Name) > maxNameRunes {
			return invalid("分镜 %s 的名称不能超过 %d 个字", m.ID, maxNameRunes)
		}
		if m.Frame < 0 || m.Frame > maxFrame {
			return invalid("分镜 %s 的帧号须在 0…%d 之间", m.ID, maxFrame)
		}
		if i > 0 && m.Frame < t.Markers[i-1].Frame {
			return invalid("分镜须按帧号升序存储")
		}
		if id := m.CameraObjectID; id != "" && !objectIDPattern.MatchString(id) {
			return objectIDProblem(id)
		}
	}
	for id, root := range variants {
		if variants[root] != "" {
			return invalid("备选分镜 %s 需要直接指向原镜，不能指向自己或其他备选", id)
		}
	}
	return nil
}

var castNodeID = regexp.MustCompile("^cwnode_[0-9a-f-]{36}$")
var castRevisionID = regexp.MustCompile("^ccrv_[0-9a-f-]{36}$")

func checkCast(m Marker) error {
	if m.CastRefs == nil {
		return nil
	}
	if len(m.CastRefs) < 1 || len(m.CastRefs) > 16 {
		return invalid("分镜 %s 角色引用数量不合法", m.ID)
	}
	seen := map[string]bool{}
	for _, r := range m.CastRefs {
		if seen[r.ActorID] || !objectIDPattern.MatchString(r.ActorID) || !castNodeID.MatchString(r.NodeID) || !castRevisionID.MatchString(r.RevisionID) {
			return invalid("分镜 %s 角色引用重复或不完整", m.ID)
		}
		seen[r.ActorID] = true
	}
	return nil
}

func validateFrameRange(r *FrameRange) error {
	if r != nil && (r.Start < 0 || r.Start >= r.End || r.End > maxFrame) {
		return invalidAt("timeline.range", "播放区间须满足 0 ≤ start < end ≤ %d", maxFrame)
	}
	return nil
}

func markerCameraMap(t *Timeline) map[string]string {
	if t == nil {
		return nil
	}
	out := make(map[string]string, len(t.Markers))
	for _, m := range t.Markers {
		out[m.ID] = m.CameraObjectID
	}
	return out
}

// checkMarkerCameras is run after all ops of a batch apply when markers were
// written: newly added markers or markers whose camera_object_id changed must
// bind a live camera in s; unchanged existing markers may retain legacy empty
// bindings or cameras deleted earlier/within the batch without deadlocking edits
// to other markers.
func checkMarkerCameras(beforeMarkers map[string]string, markerIndex map[string]int, s *Scene) error {
	if s.Timeline == nil {
		return nil
	}
	kinds := make(map[string]string, len(s.Objects))
	for _, o := range s.Objects {
		kinds[o.ID] = o.Kind
	}
	for i, m := range s.Timeline.Markers {
		idx := i
		if orig, ok := markerIndex[m.ID]; ok {
			idx = orig
		}
		field := fmt.Sprintf("timeline.markers[%d].camera_object_id", idx)
		prevCam, existed := beforeMarkers[m.ID]
		if !existed || m.CameraObjectID != prevCam {
			if m.CameraObjectID == "" {
				return invalidAt(field, "分镜 %s 必须绑定有效的摄像机", m.ID)
			}
			switch kind, ok := kinds[m.CameraObjectID]; {
			case !ok:
				return invalidAt(field, "分镜 %s 绑定的摄像机 %s 不存在", m.ID, m.CameraObjectID)
			case kind != KindCamera:
				return invalidAt(field, "分镜 %s 绑定的 %s 是 %s，不是摄像机", m.ID, m.CameraObjectID, kind)
			}
			continue
		}
		if m.CameraObjectID != "" {
			if kind, ok := kinds[m.CameraObjectID]; ok && kind != KindCamera {
				return invalidAt(field, "分镜 %s 绑定的 %s 是 %s，不是摄像机", m.ID, m.CameraObjectID, kind)
			}
		}
	}
	return nil
}

// validateAnimation checks object channel compatibility and counts its keys.
func validateAnimation(o *Object) (int, error) {
	total := 0
	for _, path := range slices.Sorted(maps.Keys(o.Animation)) {
		spec := lookupChannel(path)
		switch {
		case spec == nil:
			return 0, invalid("物件 %s：%s 不能打关键帧", o.ID, path)
		case spec.rig != "" && o.Kind != KindModelInstance:
			return 0, invalid("物件 %s：%s 只有模型实例能打关键帧", o.ID, path)
		case spec.camera && o.Kind != KindCamera:
			return 0, invalid("物件 %s：%s 只有摄像机能打关键帧", o.ID, path)
		case len(spec.lightTypes) > 0:
			if o.Kind != KindLight {
				return 0, invalid("物件 %s：%s 只有灯光能打关键帧", o.ID, path)
			}
			lightType := "未设置"
			if o.Light != nil {
				lightType = o.Light.Type
			}
			if o.Light == nil || !slices.Contains(spec.lightTypes, lightType) {
				return 0, invalid("物件 %s 的灯光类型 %q 与通道 %s 不兼容，请在同一次更新的 animation.clear 中清除该通道", o.ID, lightType, path)
			}
		}
		keys := o.Animation[path].Keys
		if err := validateChannelKeys("物件 "+o.ID, spec, keys, func(k Key) error {
			return checkObjectKey(o, spec, k)
		}); err != nil {
			return 0, err
		}
		total += len(keys)
	}
	return total, nil
}

func validateSceneAnimation(s *Scene) (int, error) {
	total := 0
	for _, path := range slices.Sorted(maps.Keys(s.Animation)) {
		spec := lookupSceneChannel(path)
		if spec == nil {
			return 0, invalid("场景：%s 不能打关键帧", path)
		}
		if err := checkSceneChannelCompat(*s, spec, true /* withClearHint */); err != nil {
			return 0, err
		}
		keys := s.Animation[path].Keys
		if err := validateChannelKeys("场景", spec, keys, func(k Key) error {
			return checkSceneKey(s, spec, k)
		}); err != nil {
			return 0, err
		}
		total += len(keys)
	}
	return total, nil
}

func checkSceneChannelCompat(s Scene, spec *channelSpec, withClearHint bool) error {
	var hint string
	if withClearHint {
		hint = "，请在同一次更新的 animation.clear 中清除该通道"
	}
	switch {
	case len(spec.skyKinds) > 0 && !slices.Contains(spec.skyKinds, s.Environment.Sky.Kind):
		return invalid("天空类型 %q 与通道 %s 不兼容%s", s.Environment.Sky.Kind, spec.path, hint)
	case spec.requiresFog && s.Environment.Fog == nil:
		return invalid("场景未开启雾，不能使用通道 %s%s", spec.path, hint)
	default:
		return nil
	}
}

func validateChannelKeys(target string, spec *channelSpec, keys []Key, checkValue func(Key) error) error {
	switch {
	case len(keys) == 0:
		return invalid("%s：通道 %s 没有关键帧，没有关键帧的通道应删除", target, spec.path)
	case len(keys) > maxChannelKeys:
		return &creativedocument.LimitError{Limit: maxChannelKeys, Message: fmt.Sprintf("%s的通道 %s 有 %d 个关键帧，一条通道不能超过 %d 个", target, spec.path, len(keys), maxChannelKeys)}
	}
	for i, k := range keys {
		if err := checkKeyShape(spec, k); err != nil {
			return invalid("%s：通道 %s 第 %d 帧：%v", target, spec.path, k.Frame, err)
		}
		if i > 0 && k.Frame <= keys[i-1].Frame {
			return invalid("%s：通道 %s 的关键帧须按帧号严格递增（第 %d 帧在第 %d 帧之后）", target, spec.path, k.Frame, keys[i-1].Frame)
		}
		if err := checkValue(k); err != nil {
			message := err.Error()
			var public creativeops.Public
			if errors.As(err, &public) {
				message = public.PublicMessage()
			}
			return invalid("%s：通道 %s 第 %d 帧：%s", target, spec.path, k.Frame, message)
		}
	}
	return nil
}

func checkKeyShape(spec *channelSpec, k Key) error {
	switch {
	case k.Frame < 0 || k.Frame > maxFrame:
		return fmt.Errorf("帧号须在 0…%d 之间", maxFrame)
	case !validInterp(k.Interp):
		return errors.New("插值 interp 须为 constant、linear、ease_in、ease_out 或 ease_in_out")
	case k.Interp != interpConstant && spec.sample == sampleDiscrete:
		return errors.New("这个属性不能插值，interp 只能用 constant")
	case len(k.Value) == 0 || bytes.Equal(bytes.TrimSpace(k.Value), []byte("null")):
		return errors.New("缺少值")
	}
	if spec.path == "tracking" {
		var t Tracking
		return decodeInput(k.Value, &t)
	}
	if spec.path == "light.fixture" {
		var f LightFixture
		if err := decodeInput(k.Value, &f); err != nil {
			return err
		}
		return f.validate()
	}
	switch spec.sample {
	case sampleColor:
		var color string
		if json.Unmarshal(k.Value, &color) != nil || !colorPattern.MatchString(color) {
			return errors.New("颜色须为 #rrggbb")
		}
	case sampleTimeHHMM:
		var clock string
		if json.Unmarshal(k.Value, &clock) != nil || !localTimePattern.MatchString(clock) {
			return errors.New("当地时刻须为 00:00…23:59 的 HH:MM")
		}
	}
	return nil
}

// checkObjectKey and checkSceneKey put one key into a copy, then validate it
// against the same bounds as the base field.
func checkObjectKey(o *Object, spec *channelSpec, k Key) error {
	copyOf := *o
	switch {
	case spec.camera:
		if o.Camera == nil {
			return errors.New("缺少 camera")
		}
		camera := *o.Camera
		copyOf.Camera = &camera
	case len(spec.lightTypes) > 0:
		if o.Light == nil {
			return errors.New("缺少 light")
		}
		light := *o.Light
		copyOf.Light = &light
	case spec.rig != "":
		copyOf.Pose = maps.Clone(o.Pose)
	}
	if err := setSample(spec.field(&copyOf), sampleDiscrete, []Key{k}, k.Frame); err != nil {
		return errors.New("值的类型与属性不符")
	}
	switch {
	case spec.rig != "":
		return validateBonePose(spec.bone, copyOf.Pose[spec.bone])
	case spec.camera:
		return validateCamera(*copyOf.Camera)
	case len(spec.lightTypes) > 0:
		return validateLight(*copyOf.Light)
	default:
		return validateTransform(copyOf.Transform)
	}
}

func checkSceneKey(s *Scene, spec *channelSpec, k Key) error {
	if spec.requiresFog && s.Environment.Fog == nil {
		return errors.New("场景未开启雾")
	}
	// Fog distances are independent channels. EvaluateAt clamps crossings.
	if spec.path == "environment.fog.near" || spec.path == "environment.fog.far" {
		var distance float64
		if json.Unmarshal(k.Value, &distance) != nil || !finite(distance) || distance <= 0 {
			return errors.New("雾的距离须为有限数且大于 0")
		}
		return nil
	}
	copyOf := *s
	if spec.requiresFog {
		fog := *s.Environment.Fog
		copyOf.Environment.Fog = &fog
	}
	if err := setSample(spec.sceneField(&copyOf), sampleDiscrete, []Key{k}, k.Frame); err != nil {
		return errors.New("值的类型与属性不符")
	}
	if spec.unit == unitRender {
		return validateRender(copyOf.Render)
	}
	return validateEnvironment(copyOf.Environment)
}

// markerTitle is how the editor names marker i: its name, or 分镜 N by
// frame order when the name is empty.
func markerTitle(t Timeline, i int) string {
	if name := t.Markers[i].Name; name != "" {
		return name
	}
	return fmt.Sprintf("分镜 %d", i+1)
}

// markerLabel is markerTitle in a sentence.
func markerLabel(t Timeline, id string) string {
	i := slices.IndexFunc(t.Markers, func(m Marker) bool { return m.ID == id })
	switch {
	case i < 0:
		return "分镜 " + id
	case t.Markers[i].Name != "":
		return "分镜「" + t.Markers[i].Name + "」"
	}
	return markerTitle(t, i)
}
