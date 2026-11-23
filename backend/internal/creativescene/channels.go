package creativescene

import (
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

// Keyframe channels and shot markers (data: 场景时间线). An object's animation
// maps a channel path to keyframes of one property; channels.json is the
// whitelist of paths, which unit each lives in, which objects may have it and
// how it is sampled (patterns: 关键帧求值). Bone channels (scene-pose-system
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

	interpLinear   = "linear"
	interpConstant = "constant"
)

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
	field func(o *Object) any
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
		if q := canonicalQuaternion(e.Rotation); !slices.Equal(q, []float64{0, 0, 0, 1}) {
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
}

var channelByPath = loadChannels()

func loadChannels() map[string]*channelSpec {
	var list []struct {
		Path       string `json:"path"`
		Unit       string `json:"unit"`
		CameraOnly bool   `json:"camera_only"`
		Rig        string `json:"rig"`
		Sample     string `json:"sample"`
	}
	if err := json.Unmarshal(channelsJSON, &list); err != nil {
		panic(fmt.Sprintf("creativescene: channels.json: %v", err))
	}
	samples := map[string]sampleKind{
		"number": sampleNumber, "vector": sampleVector,
		"quaternion": sampleQuaternion, "discrete": sampleDiscrete,
	}
	m := make(map[string]*channelSpec, len(list))
	bones := maps.Clone(boneTemplates)
	for _, c := range list {
		sample, ok := samples[c.Sample]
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
		if !ok || field == nil || (c.Unit != "placement" && c.Unit != "content") {
			panic(fmt.Sprintf("creativescene: channels.json: bad entry %q", c.Path))
		}
		m[c.Path] = &channelSpec{path: c.Path, content: c.Unit == "content", camera: c.CameraOnly, sample: sample, field: field}
	}
	if len(m) != len(channelFields) || len(bones) != 0 {
		panic("creativescene: channels.json and channelFields differ")
	}
	return m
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
	if c == nil || (c.camera && kind != KindCamera) || (c.rig != "" && kind != KindModelInstance) {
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

// completeKey fills a newly written key's default interp and normalizes/rounds
// quaternion and bone values once so stored keys are never re-rounded later.
func completeKey(spec *channelSpec, k *Key) {
	if k.Interp == "" {
		k.Interp = interpLinear
		if spec.sample == sampleDiscrete {
			k.Interp = interpConstant
		}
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
			if ch.Keys[i].Interp == "" {
				ch.Keys[i].Interp = interpLinear
				if spec.sample == sampleDiscrete {
					ch.Keys[i].Interp = interpConstant
				}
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
	if !finite(n) || math.Abs(n-1) > quaternionSlack {
		return raw
	}
	out, err := json.Marshal([]float64{q[0] / n, q[1] / n, q[2] / n, q[3] / n})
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
	if len(t.Markers) > maxMarkers {
		return &creativedocument.LimitError{Limit: maxMarkers, Message: fmt.Sprintf("分镜不能超过 %d 个", maxMarkers)}
	}
	ids := make(map[string]bool, len(t.Markers))
	for i, m := range t.Markers {
		if !markerIDPattern.MatchString(m.ID) {
			return invalid("分镜 ID %q 须为 smk_ 加 21 位字母、数字、_ 或 -", m.ID)
		}
		if ids[m.ID] {
			return invalid("分镜 ID %s 重复", m.ID)
		}
		ids[m.ID] = true
		if utf8.RuneCountInString(m.Name) > maxNameRunes {
			return invalid("分镜 %s 的名称不能超过 %d 个字", m.ID, maxNameRunes)
		}
		if m.Frame < 0 || m.Frame > maxFrame {
			return invalid("分镜 %s 的帧号须在 0…%d 之间", m.ID, maxFrame)
		}
		if i > 0 && m.Frame == t.Markers[i-1].Frame {
			return invalid("分镜 %s 与 %s 的帧号 %d 重复，一个分镜占一帧", t.Markers[i-1].ID, m.ID, m.Frame)
		}
		if i > 0 && m.Frame < t.Markers[i-1].Frame {
			return invalid("分镜须按帧号升序存储")
		}
		if id := m.CameraObjectID; id != "" && !objectIDPattern.MatchString(id) {
			return objectIDProblem(id)
		}
	}
	return nil
}

// checkMarkerCameras is run when the markers are written: each bound camera
// must be a camera of the scene after the write. One deleted later leaves
// its marker unbound, which is not a violation.
func checkMarkerCameras(s *Scene) error {
	if s.Timeline == nil {
		return nil
	}
	kinds := make(map[string]string, len(s.Objects))
	for _, o := range s.Objects {
		kinds[o.ID] = o.Kind
	}
	for _, m := range s.Timeline.Markers {
		if m.CameraObjectID == "" {
			continue
		}
		switch kind, ok := kinds[m.CameraObjectID]; {
		case !ok:
			return invalid("分镜 %s 绑定的摄像机 %s 不存在", m.ID, m.CameraObjectID)
		case kind != KindCamera:
			return invalid("分镜 %s 绑定的 %s 是 %s，不是摄像机", m.ID, m.CameraObjectID, kind)
		}
	}
	return nil
}

// validateAnimation checks o's channels and returns how many keys they hold.
// A key's value is checked by putting it into a copy of the object and
// running the base field's own validation, so each range rule lives once.
func validateAnimation(o *Object) (int, error) {
	total := 0
	for _, path := range slices.Sorted(maps.Keys(o.Animation)) {
		keys := o.Animation[path].Keys
		spec := channelOf(path, o.Kind)
		switch {
		case spec == nil && lookupChannel(path) != nil && lookupChannel(path).rig != "":
			return 0, invalid("物件 %s：%s 只有模型实例能打关键帧", o.ID, path)
		case spec == nil && lookupChannel(path) != nil:
			return 0, invalid("物件 %s：%s 只有摄像机能打关键帧", o.ID, path)
		case spec == nil:
			return 0, invalid("物件 %s：%s 不能打关键帧", o.ID, path)
		case len(keys) == 0:
			return 0, invalid("物件 %s：通道 %s 没有关键帧，没有关键帧的通道应删除", o.ID, path)
		case len(keys) > maxChannelKeys:
			return 0, &creativedocument.LimitError{Limit: maxChannelKeys, Message: fmt.Sprintf("物件 %s 的通道 %s 有 %d 个关键帧，一条通道不能超过 %d 个", o.ID, path, len(keys), maxChannelKeys)}
		}
		for i, k := range keys {
			if err := checkKey(o, spec, k); err != nil {
				return 0, invalid("物件 %s：通道 %s 第 %d 帧：%v", o.ID, path, k.Frame, err)
			}
			if i > 0 && k.Frame <= keys[i-1].Frame {
				return 0, invalid("物件 %s：通道 %s 的关键帧须按帧号严格递增（第 %d 帧在第 %d 帧之后）", o.ID, path, k.Frame, keys[i-1].Frame)
			}
		}
		total += len(keys)
	}
	return total, nil
}

func checkKey(o *Object, spec *channelSpec, k Key) error {
	if k.Frame < 0 || k.Frame > maxFrame {
		return fmt.Errorf("帧号须在 0…%d 之间", maxFrame)
	}
	switch {
	case k.Interp != interpLinear && k.Interp != interpConstant:
		return errors.New("插值 interp 须为 linear 或 constant")
	case k.Interp == interpLinear && spec.sample == sampleDiscrete:
		return errors.New("这个属性不能插值，interp 只能用 constant")
	case len(k.Value) == 0 || string(k.Value) == "null":
		return errors.New("缺少值")
	case spec.camera && o.Camera == nil:
		return errors.New("缺少 camera")
	}
	c := *o
	c.Animation = nil
	c.Pose = maps.Clone(c.Pose)
	if c.Camera != nil {
		cam := *c.Camera
		c.Camera = &cam
	}
	// A discrete set decodes the raw value as is, whatever the channel.
	if err := setSample(spec.field(&c), sampleDiscrete, []Key{k}, k.Frame); err != nil {
		return errors.New("值的类型与属性不符")
	}
	if spec.rig != "" {
		return validateBonePose(spec.bone, c.Pose[spec.bone])
	}
	if spec.camera {
		return validateCamera(*c.Camera)
	}
	return validateTransform(c.Transform)
}

// shotScope is what checkShotKeys looks at: the channels a batch wrote, by
// object and path, or every channel once the markers changed.
type shotScope struct {
	all      bool
	channels map[string]map[string]bool
}

func (sc *shotScope) add(objectID string, paths ...string) {
	if sc.channels == nil {
		sc.channels = map[string]map[string]bool{}
	}
	if sc.channels[objectID] == nil {
		sc.channels[objectID] = map[string]bool{}
	}
	for _, p := range paths {
		sc.channels[objectID][p] = true
	}
}

func (sc shotScope) has(objectID, path string) bool {
	return sc.all || sc.channels[objectID][path]
}

// maxGapsReported caps details.missing.
const maxGapsReported = 50

// ShotKeyGap is a keyed property with no key at a shot's frame (P8).
type ShotKeyGap struct {
	ObjectID string `json:"object_id"`
	Path     string `json:"path"`
	MarkerID string `json:"marker_id"`
	Frame    int    `json:"frame"`
}

// ShotKeysError refuses a batch that leaves a keyed property without a key
// at some shot's frame; Missing is details.missing. It matches
// creativeops.ErrValidation.
type ShotKeysError struct {
	Missing []ShotKeyGap
	message string
}

func (e *ShotKeysError) Error() string         { return creativeops.ErrValidation.Error() + ": " + e.message }
func (e *ShotKeysError) Unwrap() error         { return creativeops.ErrValidation }
func (e *ShotKeysError) PublicMessage() string { return e.message }

// checkShotKeys is P8 (data: 场景时间线「分镜帧必有关键帧」) over scope.
// Restores do not run it: bringing back some units may leave gaps.
func checkShotKeys(s Scene, scope shotScope) error {
	if !scope.all && len(scope.channels) == 0 {
		return nil
	}
	gaps := shotKeyGaps(s, scope, maxGapsReported)
	if len(gaps) == 0 {
		return nil
	}
	g := gaps[0]
	msg := fmt.Sprintf("物件 %s 的 %s 在%s（第 %d 帧）上缺少关键帧", g.ObjectID, g.Path, markerLabel(*s.Timeline, g.MarkerID), g.Frame)
	if len(gaps) > 1 {
		msg += fmt.Sprintf("，共 %d 处", len(gaps))
		if len(gaps) == maxGapsReported {
			msg += "以上"
		}
	}
	return &ShotKeysError{Missing: gaps, message: msg + "。有通道的属性在每个分镜的帧上都须有关键帧"}
}

// shotKeyGaps lists, up to limit, the shots whose frame a channel in scope
// has no key at, in object, path and frame order.
func shotKeyGaps(s Scene, scope shotScope, limit int) []ShotKeyGap {
	if s.Timeline == nil || len(s.Timeline.Markers) == 0 {
		return nil
	}
	var gaps []ShotKeyGap
	for _, o := range s.Objects {
		if !scope.all && scope.channels[o.ID] == nil {
			continue
		}
		for _, path := range slices.Sorted(maps.Keys(o.Animation)) {
			if !scope.has(o.ID, path) {
				continue
			}
			keys := o.Animation[path].Keys
			for _, m := range s.Timeline.Markers {
				if _, found := slices.BinarySearchFunc(keys, m.Frame, func(k Key, f int) int { return k.Frame - f }); found {
					continue
				}
				gaps = append(gaps, ShotKeyGap{ObjectID: o.ID, Path: path, MarkerID: m.ID, Frame: m.Frame})
				if len(gaps) == limit {
					return gaps
				}
			}
		}
	}
	return gaps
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
