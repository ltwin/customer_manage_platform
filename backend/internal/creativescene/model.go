package creativescene

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
)

const (
	KindPrimitive = "primitive"
	KindLight     = "light"
	KindCamera    = "camera"
	KindGroup     = "group"
	KindVolume    = "volume"

	maxObjects       = 2000
	maxCameras       = 32
	maxVolumes       = 8
	maxNameRunes     = 80
	maxLabelRunes    = 40
	maxPositionM     = 100000
	maxExposureEV    = 10
	minScale         = 0.001
	maxScale         = 1000
	quaternionSlack  = 1e-3
	maxSlots         = 32
	maxSlotParams    = 32
	maxSlotTextRunes = 80
)

var (
	objectIDPattern = regexp.MustCompile(`^sobj_[A-Za-z0-9_-]{21}$`)
	slotKeyPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
	aspectPattern   = regexp.MustCompile(`^([1-9]|[12][0-9]|3[0-2]):([1-9]|[12][0-9]|3[0-2])$`)
)

// Scene is the payload of one scene revision, stored under Payload.Scene.
type Scene struct {
	Environment Environment `json:"environment"`
	Render      Render      `json:"render"`
	// Timeline holds the shots (data: 场景时间线). Decoding fills it in, so a
	// decoded scene always has one; EvaluateAt leaves it out.
	Timeline  *Timeline          `json:"timeline,omitempty"`
	Animation map[string]Channel `json:"animation,omitempty"`
	Objects   []Object           `json:"objects"`
}

// Timeline holds shot markers in frame order and an optional playback range.
type Timeline struct {
	FPS     int         `json:"fps"`
	Markers []Marker    `json:"markers"`
	Range   *FrameRange `json:"range,omitempty"`
}

// FrameRange is the start and end of the playback loop in frames.
type FrameRange struct {
	Start int `json:"start"`
	End   int `json:"end"`
}

// Marker is a shot: a frame the scene is evaluated at and the camera it is
// shot through. A camera deleted since leaves the marker unbound.
type Marker struct {
	CastRefs       []CastReference `json:"cast_refs,omitempty"`
	ID             string          `json:"id"`
	Name           string          `json:"name"`
	Frame          int             `json:"frame"`
	CameraObjectID string          `json:"camera_object_id"`
	VariantOf      string          `json:"variant_of,omitempty"`
	VariantKind    string          `json:"variant_kind,omitempty"`
}

// CastReference records the version used to design a performance. It never
// grants access to the referenced canvas, character, or image.
type CastReference struct {
	ActorID    string `json:"actor_id"`
	NodeID     string `json:"node_id"`
	RevisionID string `json:"revision_id"`
}

// Channel is one keyed property's keyframes, by strictly increasing frame.
type Channel struct {
	Keys []Key `json:"keys"`
}

// Key is a keyframe. Value has the type of the property it keys (channels.go);
// Interp says how the value goes on to the next key. Input may leave Interp
// out; the stored snapshot always holds it (completeAnimation).
type Key struct {
	Frame  int             `json:"frame"`
	Value  json.RawMessage `json:"value"`
	Interp string          `json:"interp,omitempty"`
}

type Environment struct {
	Sky     Sky     `json:"sky"`
	Ambient Ambient `json:"ambient"`
	Fog     *Fog    `json:"fog"`
}

// Sky carries only the fields of its kind. The physical sky (sky.go) shares
// the manual sun angles with the procedural one; the rest are its own.
type Sky struct {
	Kind            string   `json:"kind"`
	SunElevationDeg *float64 `json:"sun_elevation_deg,omitempty"`
	SunAzimuthDeg   *float64 `json:"sun_azimuth_deg,omitempty"`
	Turbidity       *float64 `json:"turbidity,omitempty"`
	HDRI            *string  `json:"hdri,omitempty"`
	// ContentRevisionID and the background fields below are an HDRI sky's
	// (L1, data: HDRI 环境配置与内置库). Defaults are stored as nil
	// (normalizeHDRISky), so they never reach the snapshot or the fingerprint.
	ContentRevisionID *string  `json:"content_revision_id,omitempty"`
	RotationDeg       *float64 `json:"rotation_deg,omitempty"`
	Intensity         *float64 `json:"intensity,omitempty"`
	BackgroundVisible *bool    `json:"background_visible,omitempty"`
	BackgroundBlur    *float64 `json:"background_blur,omitempty"`
	BackgroundColor   *string  `json:"background_color,omitempty"`
	Color             *string  `json:"color,omitempty"`
	SunMode           *string  `json:"sun_mode,omitempty"`
	LatitudeDeg       *float64 `json:"latitude_deg,omitempty"`
	LongitudeDeg      *float64 `json:"longitude_deg,omitempty"`
	Timezone          *string  `json:"timezone,omitempty"`
	Place             *string  `json:"place,omitempty"`
	Date              *string  `json:"date,omitempty"`
	LocalTime         *string  `json:"local_time,omitempty"`
	NorthAzimuthDeg   *float64 `json:"north_azimuth_deg,omitempty"`
	AltitudeM         *float64 `json:"altitude_m,omitempty"`
	AirDensity        *float64 `json:"air_density,omitempty"`
	DustDensity       *float64 `json:"dust_density,omitempty"`
	OzoneDensity      *float64 `json:"ozone_density,omitempty"`
	SunDisc           *bool    `json:"sun_disc,omitempty"`
	SunSizeDeg        *float64 `json:"sun_size_deg,omitempty"`
	SunStrength       *float64 `json:"sun_strength,omitempty"`
	SunTemperatureK   *float64 `json:"sun_temperature_k,omitempty"`
	Night             *Night   `json:"night,omitempty"`
	// AerialPerspective is W4's (data: 空气透视).
	AerialPerspective *AerialPerspective `json:"aerial_perspective,omitempty"`
}

// Night is a physical sky's night sky (W3, data: 夜空): the moon, the stars
// (with the airglow) and the Milky Way, and the moon's and the stars'
// strength and colour temperature, as the sun's. NightLook is how blue and
// desaturated the picture turns at night, 0 being the physical colours
// (Epic revision v5); unlike the rest it also works under manual angles.
type Night struct {
	Moon              *bool    `json:"moon,omitempty"`
	Stars             *bool    `json:"stars,omitempty"`
	MilkyWay          *bool    `json:"milky_way,omitempty"`
	MoonStrength      *float64 `json:"moon_strength,omitempty"`
	MoonTemperatureK  *float64 `json:"moon_temperature_k,omitempty"`
	StarsStrength     *float64 `json:"stars_strength,omitempty"`
	StarsTemperatureK *float64 `json:"stars_temperature_k,omitempty"`
	NightLook         *float64 `json:"night_look,omitempty"`
}

// AerialPerspective is a physical sky's aerial perspective (W4, data: 空气透视):
// the air between the camera and a surface, blueing and fading what is far.
// DistanceScale multiplies that distance, so a small scene shows it too.
type AerialPerspective struct {
	Enabled       *bool    `json:"enabled,omitempty"`
	DistanceScale *float64 `json:"distance_scale,omitempty"`
}

type Ambient struct {
	Color     string  `json:"color"`
	Intensity float64 `json:"intensity"`
}

// Fog is three.js Fog: linear from near to far, in metres.
type Fog struct {
	Color string  `json:"color"`
	Near  float64 `json:"near"`
	Far   float64 `json:"far"`
}

// Render is how the scene suggests it be shown, the lit look's exposure
// compensation in stops (toneMappingExposure = 2^exposure_ev), the renderer
// of the clay and lit images, the exports' output resolution, and the
// default camera's exposure under a physical sky: ambient metering with a
// compensation in stops, or manual at an EV100 (Epic revision v5). Scenes
// stored before a field existed read its default (completeRenderSettings,
// and UnmarshalJSON for exposure_ev100, whose zero is a value).
type Render struct {
	Mode                  string  `json:"mode"`
	ExposureEV            float64 `json:"exposure_ev"`
	Engine                string  `json:"engine"`
	Resolution            string  `json:"resolution"`
	TransparentBackground bool    `json:"transparent_background"`
	ExposureEV100         float64 `json:"exposure_ev100"`
	ExposureMode          string  `json:"exposure_mode"`
	ExposureCompensation  float64 `json:"exposure_compensation"`
}

// persistedScene and persistedRender omit transparent_background when false so
// snapshots with transparent background disabled stay forward-compatible in DB.
type persistedScene struct {
	Environment Environment        `json:"environment"`
	Render      persistedRender    `json:"render"`
	Timeline    *Timeline          `json:"timeline,omitempty"`
	Animation   map[string]Channel `json:"animation,omitempty"`
	Objects     []Object           `json:"objects"`
}

type persistedRender struct {
	Mode                  string  `json:"mode"`
	ExposureEV            float64 `json:"exposure_ev"`
	Engine                string  `json:"engine"`
	Resolution            string  `json:"resolution"`
	TransparentBackground bool    `json:"transparent_background,omitempty"`
	ExposureEV100         float64 `json:"exposure_ev100"`
	ExposureMode          string  `json:"exposure_mode"`
	ExposureCompensation  float64 `json:"exposure_compensation"`
}

// The default camera's exposure: 15 is a sunny day.
const (
	defaultExposureEV100 = 15
	minExposureEV100     = -10
	maxExposureEV100     = 20
)

// Exposure modes of a camera and of the default camera (Epic revision v5):
// ambient meters the scene's ambient light, not the picture (named so for
// photographers, owner 2026-10-23), manual is W2's ISO, shutter and aperture
// (or the default camera's EV100). exposureAuto is ambient as scenes saved
// while W3 was being built wrote it; they read as ambient.
const (
	ExposureAmbient = "ambient"
	ExposureManual  = "manual"
	ExposurePhoto   = "photo" // Explicit camera only. All environments, manual flash sync.
	exposureAuto    = "auto"
	// The ambient metering's compensation, ± stops.
	maxExposureCompensation = 5
)

// UnmarshalJSON reads a render stored before exposure_ev100 existed with its
// default, strictly like the rest of the snapshot.
func (r *Render) UnmarshalJSON(raw []byte) error {
	type plain Render
	p := plain{ExposureEV100: defaultExposureEV100}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		return err
	}
	*r = Render(p)
	return nil
}

// The renderers a scene may choose; path tracing is planned, not yet one of them.
const (
	EngineWorkbench  = "workbench"
	EngineRealtimeGI = "realtime_gi"
)

// Output resolutions by the export's long side: 1024, 2048, 4096, 8192 px.
var resolutions = []string{"1k", "2k", "4k", "8k"}

const defaultResolution = "2k"

// renderPatch is set_render: only what it carries changes.
type renderPatch struct {
	Mode                  *string  `json:"mode,omitempty"`
	ExposureEV            *float64 `json:"exposure_ev,omitempty"`
	Engine                *string  `json:"engine,omitempty"`
	Resolution            *string  `json:"resolution,omitempty"`
	TransparentBackground *bool    `json:"transparent_background,omitempty"`
	ExposureEV100         *float64 `json:"exposure_ev100,omitempty"`
	ExposureMode          *string  `json:"exposure_mode,omitempty"`
	// The compensation's zero is a value: null is refused by set_render.
	ExposureCompensation *float64 `json:"exposure_compensation,omitempty"`
}

// completeRenderSettings gives a render stored before engine and resolution existed
// their defaults. exposure_ev's default is its zero value.
func completeRenderSettings(r *Render) {
	if r.Engine == "" {
		r.Engine = EngineWorkbench
	}
	if r.Resolution == "" {
		r.Resolution = defaultResolution
	}
	// The default camera only shows the viewport, so reading an older one
	// as ambient metering stales no export.
	if r.ExposureMode == "" || r.ExposureMode == exposureAuto {
		r.ExposureMode = ExposureAmbient
	}
}

// Object is one node of the scene tree. Placement (name, transform, visible,
// locked) and content (primitive, model, material_slots, pose, light, camera)
// are separate units; parent_id and order belong to the objects unit. A volume's
// content is volume (W5).
type Object struct {
	ID            string                  `json:"id"`
	Kind          string                  `json:"kind"`
	Name          string                  `json:"name"`
	ParentID      *string                 `json:"parent_id"`
	Order         int                     `json:"order"`
	Transform     Transform               `json:"transform"`
	Visible       bool                    `json:"visible"`
	Locked        bool                    `json:"locked"`
	Tracking      *Tracking               `json:"tracking,omitempty"`
	BoneLinks     []BoneLink              `json:"bone_links,omitempty"`
	Primitive     *Primitive              `json:"primitive,omitempty"`
	Model         *ModelRef               `json:"model,omitempty"`
	MaterialSlots map[string]MaterialSlot `json:"material_slots,omitempty"`
	Pose          Pose                    `json:"pose,omitempty"`
	Light         *Light                  `json:"light,omitempty"`
	Camera        *Camera                 `json:"camera,omitempty"`
	Volume        *Volume                 `json:"volume,omitempty"`
	// Animation is the object's keyframe channels by path (channels.go); a
	// keyed property's value at a frame comes from its channel, not the field.
	Animation map[string]Channel `json:"animation,omitempty"`
}

type Transform struct {
	Position []float64 `json:"position"`
	Rotation []float64 `json:"rotation"`
	Scale    []float64 `json:"scale"`
}

// Primitive params may be partial on input; the stored snapshot always holds
// every catalog key.
type Primitive struct {
	Builtin string         `json:"builtin"`
	Params  map[string]any `json:"params,omitempty"`
	// Faces is the builtin's face assignment (data: 场景文档
	// 「primitive.faces」): kept on the object, a builtin being never shared.
	Faces *Faces `json:"faces,omitempty"`
}

// MaterialSlot is one slot's material. Maps, Mapping, AlphaMode and
// AlphaCutoff are principled@1's only (data: 场景文档「材质贴图」); a written
// slot with maps holds every one of them that applies (completeTextures).
type MaterialSlot struct {
	Preset      string          `json:"preset"`
	Params      map[string]any  `json:"params"`
	Maps        *TextureMaps    `json:"maps,omitempty"`
	Mapping     *TextureMapping `json:"mapping,omitempty"`
	AlphaMode   string          `json:"alpha_mode,omitempty"`
	AlphaCutoff *float64        `json:"alpha_cutoff,omitempty"`
}

// TextureMaps are a slot's textures, each an image revision.
type TextureMaps struct {
	BaseColor *TextureMap `json:"base_color,omitempty"`
	Normal    *TextureMap `json:"normal,omitempty"`
	Roughness *TextureMap `json:"roughness,omitempty"`
	Metalness *TextureMap `json:"metalness,omitempty"`
	AO        *TextureMap `json:"ao,omitempty"`
	Emissive  *TextureMap `json:"emissive,omitempty"`
}

// TextureMap is one texture; Channel is roughness's, metalness's and ao's
// only, so a glTF ORM image serves all three.
type TextureMap struct {
	ContentRevisionID string `json:"content_revision_id"`
	Channel           string `json:"channel,omitempty"`
}

// TextureMapping is how a slot's textures lie on the surface, shared by all
// of them: SizeM is triplanar's, Repeat uv's.
type TextureMapping struct {
	Kind           string    `json:"kind,omitempty"`
	SizeM          *float64  `json:"size_m,omitempty"`
	Repeat         []float64 `json:"repeat,omitempty"`
	RotationDeg    *float64  `json:"rotation_deg,omitempty"`
	NormalStrength *float64  `json:"normal_strength,omitempty"`
}

// Light names and means its fields as the three.js light class of its type
// does. Input may leave out all but type; the stored snapshot holds exactly
// the fields of the type (completeLight). A nil field is one not written, so
// distance 0 still encodes.
type Light struct {
	Type       string   `json:"type"`
	Color      *string  `json:"color,omitempty"`
	Intensity  *float64 `json:"intensity,omitempty"`
	CastShadow *bool    `json:"cast_shadow,omitempty"`
	Distance   *float64 `json:"distance,omitempty"`
	Decay      *float64 `json:"decay,omitempty"`
	Angle      *float64 `json:"angle,omitempty"`
	Penumbra   *float64 `json:"penumbra,omitempty"`
	// RadiusM and AngularDiameterDeg are the light's size (data: 光源尺寸):
	// a point or spot light is a sphere of RadiusM metres, a directional
	// light a disc AngularDiameterDeg degrees across; 0 is no size.
	RadiusM            *float64 `json:"radius_m,omitempty"`
	AngularDiameterDeg *float64 `json:"angular_diameter_deg,omitempty"`
	// Shape, Width and Height are an area light's emitting face (data: 面光源):
	// a rectangle or an ellipse Width × Height metres in the object's local
	// XY plane, scaled with its world transform, lit toward its local −Z.
	Shape  *string  `json:"shape,omitempty"`
	Width  *float64 `json:"width,omitempty"`
	Height *float64 `json:"height,omitempty"`
	// The optional fitting follows the original light fields. A legacy emitter needs no default kit.
	Fixture *LightFixture `json:"fixture,omitempty"`
}

// lightPatch is a light in update_objects, where type may be left out too.
type lightPatch struct {
	Type               *string  `json:"type,omitempty"`
	Color              *string  `json:"color,omitempty"`
	Intensity          *float64 `json:"intensity,omitempty"`
	CastShadow         *bool    `json:"cast_shadow,omitempty"`
	Distance           *float64 `json:"distance,omitempty"`
	Decay              *float64 `json:"decay,omitempty"`
	Angle              *float64 `json:"angle,omitempty"`
	Penumbra           *float64 `json:"penumbra,omitempty"`
	RadiusM            *float64 `json:"radius_m,omitempty"`
	AngularDiameterDeg *float64 `json:"angular_diameter_deg,omitempty"`
	Shape              *string  `json:"shape,omitempty"`
	Width              *float64 `json:"width,omitempty"`
	Height             *float64 `json:"height,omitempty"`
	// The optional fitting follows the original light fields. A legacy emitter needs no default kit.
	Fixture *LightFixture `json:"fixture,omitempty"`
}

// Camera fields may all be left out on input; the stored snapshot holds every
// one (completeCamera). near, far and focus are those of three.js
// PerspectiveCamera. FocusObjectID is a soft reference: checked when written
// (checkFocusTargets), left dangling when its target is later removed, and
// then the renderer focuses at focus instead (E7).
type Camera struct {
	FocalMM       *float64  `json:"focal_mm,omitempty"`
	SensorMM      []float64 `json:"sensor_mm,omitempty"`
	Aspect        *string   `json:"aspect,omitempty"`
	Near          *float64  `json:"near,omitempty"`
	Far           *float64  `json:"far,omitempty"`
	Label         *string   `json:"label,omitempty"`
	DepthOfField  *bool     `json:"depth_of_field,omitempty"`
	FStop         *float64  `json:"f_stop,omitempty"`
	Focus         *float64  `json:"focus,omitempty"`
	FocusObjectID *string   `json:"focus_object_id,omitempty"`
	ISO           *float64  `json:"iso,omitempty"`
	ShutterS      *float64  `json:"shutter_s,omitempty"`
	// ExposureMode is ambient, manual or photo; ExposureCompensation, in stops, only
	// exposes an ambient-metered camera (Epic revision v5).
	ExposureMode         *string  `json:"exposure_mode,omitempty"`
	ExposureCompensation *float64 `json:"exposure_compensation,omitempty"`
}

// Volume is a volume object's medium (W5, data: 体积物件): a unit box or
// sphere, scaled by the transform, that scatters and absorbs as Blender's
// Volume Scatter and Volume Absorption do. Input may leave out any field;
// the stored snapshot holds every one (completeVolume), and update_objects
// merges it by key (mergeVolume).
type Volume struct {
	Shape             *string  `json:"shape,omitempty"`
	ScatterColor      *string  `json:"scatter_color,omitempty"`
	ScatterDensity    *float64 `json:"scatter_density,omitempty"`
	Anisotropy        *float64 `json:"anisotropy,omitempty"`
	AbsorptionColor   *string  `json:"absorption_color,omitempty"`
	AbsorptionDensity *float64 `json:"absorption_density,omitempty"`
	EdgeFalloff       *float64 `json:"edge_falloff,omitempty"`
	CastShadow        *bool    `json:"cast_shadow,omitempty"`
}

// A volume's densities are per metre; anisotropy is the Henyey–Greenstein g.
const (
	maxVolumeDensity    = 100
	maxVolumeAnisotropy = 0.95
)

func placementUnit(id string) string { return "object:" + id }
func contentUnit(id string) string   { return "object:" + id + ":content" }

// objectOfUnit splits an object unit name; ok is false for any other unit.
func objectOfUnit(unit string) (id string, content bool, ok bool) {
	rest, found := strings.CutPrefix(unit, "object:")
	if !found {
		return "", false, false
	}
	if id, content = strings.CutSuffix(rest, ":content"); content {
		return id, true, objectIDPattern.MatchString(id)
	}
	return rest, false, objectIDPattern.MatchString(rest)
}

func invalid(format string, args ...any) error {
	return creativeops.Explain(creativeops.ErrValidation, format, args...)
}

// invalidAt is invalid naming the field, a path inside the operation that
// decodeOps places in the batch; path may start with the dot of a field.
func invalidAt(path, format string, args ...any) error {
	return &creativeops.FieldError{Err: creativeops.ErrValidation, Path: strings.TrimPrefix(path, "."), Message: fmt.Sprintf(format, args...)}
}

// ErrUnreadable is a stored scene this server cannot read: most often one
// written by a newer version, with a field this one does not know. It is
// never the caller's mistake, so callers word it apart from a refused
// operation. It still matches creativeops.ErrValidation, so status mapping
// is unchanged.
var ErrUnreadable = errors.New("creative scene: stored scene unreadable")

// decodeScene reads a stored snapshot. Numbers inside free-form params come
// back as json.Number and are made float64 so comparisons and re-encoding
// behave like freshly applied values. Cameras stored before the depth of
// field fields existed are completed here instead of by a migration, and so
// is a render stored before its engine and resolution.
func decodeScene(p creativecontent.Payload) (Scene, error) {
	var s Scene
	if err := creativeops.Decode(p.Scene, &s); err != nil {
		return Scene{}, fmt.Errorf("%w: %w", ErrUnreadable, err)
	}
	completeRenderSettings(&s.Render)
	if err := completeSky(&s.Environment.Sky); err != nil {
		return Scene{}, fmt.Errorf("%w: %w", ErrUnreadable, err)
	}
	completeTimeline(&s)
	completeSceneAnimationInterps(&s)
	for i := range s.Objects {
		canonicalNumbers(&s.Objects[i])
		completeAnimationInterps(&s.Objects[i])
		if c := s.Objects[i].Camera; c != nil {
			// Stored before the mode existed, a camera was exposed by hand (W2).
			completeCamera(c, ExposureManual)
		}
		if l := s.Objects[i].Light; l != nil {
			// Stored before the sizes existed (data: 光源尺寸).
			if err := completeLight(l); err != nil {
				return Scene{}, fmt.Errorf("%w: %w", ErrUnreadable, err)
			}
		}
	}
	return s, nil
}

func canonicalNumbers(o *Object) {
	if o.Primitive != nil {
		for k, v := range o.Primitive.Params {
			if f, ok := number(v); ok {
				o.Primitive.Params[k] = f
			}
		}
	}
	for _, slot := range o.MaterialSlots {
		for k, v := range slot.Params {
			if f, ok := number(v); ok {
				slot.Params[k] = f
			}
		}
	}
}

func encodeScene(s Scene) (creativedocument.Snapshot, error) {
	// objects is always an array in the contract; a nil slice would store null.
	if s.Objects == nil {
		s.Objects = []Object{}
	}
	if len(s.Animation) == 0 {
		s.Animation = nil
	}
	raw, err := json.Marshal(persistedScene{
		Environment: s.Environment,
		Render:      persistedRender(s.Render),
		Timeline:    s.Timeline,
		Animation:   s.Animation,
		Objects:     s.Objects,
	})
	if err != nil {
		return creativedocument.Snapshot{}, err
	}
	refs := slices.Concat(modelRefs(s.Objects), imageRefs(s.Objects), hdriRefs(s.Environment))
	slices.Sort(refs)
	return creativedocument.Snapshot{Payload: creativecontent.Payload{Scene: raw}, Refs: refs}, nil
}

// decodeInput decodes client input strictly and then insists on every field
// whose json tag lacks omitempty, so a missing visible never reads as false.
// null passes only where the contract makes a field nullable, a pointer
// without omitempty (parent_id, fog): anywhere else it
// decodes as the zero value, and position [null, 0, 0] saved as the origin.
func decodeInput(raw json.RawMessage, target any) error {
	if err := creativeops.Decode(raw, target); err != nil {
		var public creativeops.Public
		if errors.As(err, &public) {
			return err
		}
		if err := shapeError(raw, reflect.TypeOf(target).Elem(), ""); err != nil {
			return err
		}
		return invalid("操作格式不合法")
	}
	return requireFields(raw, reflect.TypeOf(target).Elem(), "", false)
}

var jsonUnmarshaler = reflect.TypeFor[json.Unmarshaler]()

// shapeError says where input that failed to decode stops matching t: a
// field t does not have, with the ones it does, or a value of the wrong
// type. The decoder names an unknown field without its path, and the
// assistant writes these by hand.
func shapeError(raw json.RawMessage, t reflect.Type, path string) error {
	if string(raw) == "null" {
		return nil
	}
	if t.Kind() == reflect.Pointer {
		return shapeError(raw, t.Elem(), path)
	}
	wrong := func() error {
		if path == "" {
			return invalid("操作须是 JSON 对象")
		}
		return invalidAt(path, "字段 %s 的类型不对", strings.TrimPrefix(path, "."))
	}
	switch {
	case t.Kind() == reflect.Interface, t.Kind() == reflect.Slice && t.Elem().Kind() == reflect.Uint8:
		return nil
	case reflect.PointerTo(t).Implements(jsonUnmarshaler):
	case t.Kind() == reflect.Slice:
		var items []json.RawMessage
		if json.Unmarshal(raw, &items) != nil {
			return wrong()
		}
		for i, item := range items {
			if err := shapeError(item, t.Elem(), fmt.Sprintf("%s[%d]", path, i)); err != nil {
				return err
			}
		}
		return nil
	case t.Kind() == reflect.Map:
		var items map[string]json.RawMessage
		if json.Unmarshal(raw, &items) != nil {
			return wrong()
		}
		for _, k := range slices.Sorted(maps.Keys(items)) {
			if err := shapeError(items[k], t.Elem(), path+"."+k); err != nil {
				return err
			}
		}
		return nil
	case t.Kind() == reflect.Struct:
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil {
			return wrong()
		}
		var names []string
		types := map[string]reflect.Type{}
		for i := range t.NumField() {
			f := t.Field(i)
			name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
			if f.IsExported() && name != "-" && name != "" {
				names = append(names, name)
				types[name] = f.Type
			}
		}
		for _, k := range slices.Sorted(maps.Keys(fields)) {
			ft, ok := types[k]
			if !ok {
				where := "操作"
				if path != "" {
					where = strings.TrimPrefix(path, ".") + " "
				}
				return invalidAt(path+"."+k, "%s没有字段 %s，可用字段：%s", where, k, strings.Join(names, "、"))
			}
			if err := shapeError(fields[k], ft, path+"."+k); err != nil {
				return err
			}
		}
		return nil
	}
	if json.Unmarshal(raw, reflect.New(t).Interface()) != nil {
		return wrong()
	}
	return nil
}

func requireFields(raw json.RawMessage, t reflect.Type, path string, nullable bool) error {
	if string(raw) == "null" {
		if nullable {
			return nil
		}
		return invalidAt(path, "字段 %s 不能为 null", strings.TrimPrefix(path, "."))
	}
	switch t.Kind() {
	case reflect.Pointer:
		return requireFields(raw, t.Elem(), path, false)
	case reflect.Slice:
		if t.Elem().Kind() == reflect.Uint8 {
			return nil
		}
		var items []json.RawMessage
		if err := json.Unmarshal(raw, &items); err != nil {
			return err
		}
		for i, item := range items {
			if err := requireFields(item, t.Elem(), fmt.Sprintf("%s[%d]", path, i), freeForm(t.Elem())); err != nil {
				return err
			}
		}
	case reflect.Map:
		var items map[string]json.RawMessage
		if err := json.Unmarshal(raw, &items); err != nil {
			return err
		}
		// A pose patch's null bone goes back to rest.
		_, nullItems := reflect.Zero(t).Interface().(interface{ nullableItems() })
		for k, item := range items {
			if err := requireFields(item, t.Elem(), path+"."+k, freeForm(t.Elem()) || nullItems); err != nil {
				return err
			}
		}
	case reflect.Struct:
		// A value written as something other than an object, such as a face
		// path step's [name, n], was checked by its own UnmarshalJSON.
		if trimmed := bytes.TrimSpace(raw); len(trimmed) > 0 && trimmed[0] != '{' && reflect.PointerTo(t).Implements(jsonUnmarshaler) {
			return nil
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			return err
		}
		for i := range t.NumField() {
			f := t.Field(i)
			name, opts, _ := strings.Cut(f.Tag.Get("json"), ",")
			if !f.IsExported() || name == "-" || name == "" {
				continue
			}
			v, ok := fields[name]
			if !ok {
				if opts == "omitempty" {
					continue
				}
				return invalidAt(path+"."+name, "缺少字段 %s", strings.TrimPrefix(path+"."+name, "."))
			}
			// nullable:"true" lets a field be left out or written null, which
			// then means something of its own (primitive.faces null clears).
			nullable := f.Type.Kind() == reflect.Pointer && opts != "omitempty" || f.Tag.Get("nullable") == "true"
			if err := requireFields(v, f.Type, path+"."+name, nullable); err != nil {
				return err
			}
		}
	}
	return nil
}

// freeForm values, such as primitive params, may be anything JSON allows;
// the builtin catalog checks them.
func freeForm(t reflect.Type) bool { return t.Kind() == reflect.Interface }

// objectIDProblem says what is wrong with an id: hand-written ones are
// usually a character off.
func objectIDProblem(id string) error {
	rest, ok := strings.CutPrefix(id, "sobj_")
	if !ok {
		return invalid("物件 ID %q 不合法：须以 sobj_ 开头，后接 21 位字母、数字、_ 或 -", id)
	}
	return invalid("物件 ID %q 不合法：sobj_ 后须是 21 位字母、数字、_ 或 -，现在是 %d 位", id, utf8.RuneCountInString(rest))
}

// newObjectID is a 21-character nanoid; clients make their own the same way.
func newObjectID() string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
	b := make([]byte, 21)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = alphabet[b[i]&63]
	}
	return "sobj_" + string(b)
}

// Validate checks the invariants S1–S8 and the timeline's (data: 场景时间线)
// on a whole snapshot. The 512 KiB payload limit is enforced by the document
// layer.
func Validate(s Scene) error {
	if len(s.Objects) > maxObjects {
		return creativeops.Explain(creativedocument.ErrSizeLimit, "物件不能超过 %d 个", maxObjects)
	}
	if err := validateEnvironment(s.Environment); err != nil {
		return err
	}
	if err := validateRender(s.Render); err != nil {
		return err
	}
	if err := validateTimeline(s.Timeline); err != nil {
		return err
	}
	totalKeys, err := validateSceneAnimation(&s)
	if err != nil {
		return err
	}
	byID := make(map[string]*Object, len(s.Objects))
	cameras, volumes := 0, 0
	for i := range s.Objects {
		o := &s.Objects[i]
		if !objectIDPattern.MatchString(o.ID) {
			return objectIDProblem(o.ID)
		}
		if _, dup := byID[o.ID]; dup {
			return invalid("物件 ID %s 重复", o.ID)
		}
		byID[o.ID] = o
		if err := validateObject(o); err != nil {
			return invalid("物件 %s：%v", o.ID, err)
		}
		n, err := validateAnimation(o)
		if err != nil {
			return err
		}
		totalKeys += n + len(o.BoneLinks)
		switch o.Kind {
		case KindCamera:
			cameras++
		case KindVolume:
			volumes++
		}
	}
	if cameras > maxCameras {
		return creativeops.Explain(creativedocument.ErrSizeLimit, "摄像机不能超过 %d 台", maxCameras)
	}
	if volumes > maxVolumes {
		return creativeops.Explain(creativedocument.ErrSizeLimit, "体积物件不能超过 %d 个", maxVolumes)
	}
	if totalKeys > maxSceneKeys {
		return &creativedocument.LimitError{Limit: maxSceneKeys, Message: fmt.Sprintf("一个场景的关键帧不能超过 %d 个，现有 %d 个", maxSceneKeys, totalKeys)}
	}
	if n := len(modelRefs(s.Objects)); n > maxSceneModels {
		return creativeops.Explain(creativedocument.ErrSizeLimit, "一个场景引用的模型不能超过 %d 个，现有 %d 个", maxSceneModels, n)
	}
	if n := len(imageRefs(s.Objects)); n > maxSceneImages {
		return &creativedocument.LimitError{Limit: maxSceneImages, Message: fmt.Sprintf("一个场景引用的不同图片不能超过 %d 张，现有 %d 张", maxSceneImages, n)}
	}
	if err := validateTree(s.Objects, byID); err != nil {
		return err
	}
	if err := validateBoneLinks(s.Objects, byID); err != nil {
		return err
	}
	return validateTracking(s.Objects, byID)
}

func validateRender(r Render) error {
	if r.Mode != "clay" && r.Mode != "lit" {
		return invalid("渲染模式须为 clay 或 lit")
	}
	if !in(r.ExposureEV, -maxExposureEV, maxExposureEV) {
		return invalid("曝光补偿须在 −%d…%d 档之间", maxExposureEV, maxExposureEV)
	}
	if r.Engine != EngineWorkbench && r.Engine != EngineRealtimeGI {
		if r.Engine == "path_tracing" {
			return invalid("渲染器 engine 还不能选路径追踪（path_tracing），可选 workbench 或 realtime_gi")
		}
		return invalid("渲染器 engine 须为 workbench 或 realtime_gi")
	}
	if !slices.Contains(resolutions, r.Resolution) {
		return invalid("输出分辨率 resolution 须为 1k、2k、4k 或 8k")
	}
	if !in(r.ExposureEV100, minExposureEV100, maxExposureEV100) {
		return invalid("默认曝光 exposure_ev100 须在 %d…%d 之间", minExposureEV100, maxExposureEV100)
	}
	if r.ExposureMode != ExposureAmbient && r.ExposureMode != ExposureManual {
		return invalid("默认摄像机的曝光模式 exposure_mode 须为 ambient 或 manual")
	}
	if !in(r.ExposureCompensation, -maxExposureCompensation, maxExposureCompensation) {
		return invalid("默认摄像机的曝光补偿 exposure_compensation 须在 −%d…%d 档之间", maxExposureCompensation, maxExposureCompensation)
	}
	return nil
}

func validateEnvironment(e Environment) error {
	sky := e.Sky
	if names := sky.physicalOnly(); sky.Kind != SkyPhysical && len(names) > 0 {
		return invalid("%s 是物理天空（physical）的字段，%s 天空不带", strings.Join(names, "、"), sky.Kind)
	}
	if sky.Kind != "hdri" {
		if names := sky.hdriOnly(); len(names) > 0 {
			return invalidAt("environment.sky."+names[0], "%s 是 HDRI 天空的字段，%s 天空不带", strings.Join(names, "、"), sky.Kind)
		}
	}
	switch sky.Kind {
	case "procedural":
		if sky.HDRI != nil || sky.Color != nil || !between(sky.SunElevationDeg, -10, 90) || !between(sky.SunAzimuthDeg, 0, 360) || !between(sky.Turbidity, 1, 20) {
			return invalid("程序化天空须有太阳高度（-10…90）、方位（0…360）和浑浊度（1…20），且不带其他字段")
		}
	case "hdri":
		if err := validateHDRISky(sky); err != nil {
			return err
		}
	case "color":
		if sky.Color == nil || !colorPattern.MatchString(*sky.Color) || sky.HDRI != nil || sky.SunElevationDeg != nil || sky.SunAzimuthDeg != nil || sky.Turbidity != nil {
			return invalid("纯色天空须有 #rrggbb 颜色，且不带其他字段")
		}
	case SkyPhysical:
		if err := validatePhysicalSky(sky); err != nil {
			return err
		}
	default:
		return invalid("未知天空类型 %q", sky.Kind)
	}
	if !colorPattern.MatchString(e.Ambient.Color) || !in(e.Ambient.Intensity, 0, 10) {
		return invalid("环境光须有 #rrggbb 颜色和 0…10 的强度")
	}
	if f := e.Fog; f != nil && (!colorPattern.MatchString(f.Color) || !finite(f.Near) || !finite(f.Far) || f.Near <= 0 || f.Far <= f.Near) {
		return invalid("雾须有 #rrggbb 颜色，且 0 < near < far")
	}
	return nil
}

func validateObject(o *Object) error {
	if utf8.RuneCountInString(o.Name) > maxNameRunes {
		return fmt.Errorf("名称不能超过 %d 个字", maxNameRunes)
	}
	if o.Order < 0 {
		return errors.New("order 不能为负")
	}
	if err := validateTransform(o.Transform); err != nil {
		return err
	}
	content := map[string]bool{"primitive": o.Primitive != nil, "model": o.Model != nil, "light": o.Light != nil, "camera": o.Camera != nil, "volume": o.Volume != nil, "material_slots": len(o.MaterialSlots) > 0, "pose": len(o.Pose) > 0}
	var allowed []string
	switch o.Kind {
	case KindPrimitive:
		allowed = []string{"primitive", "material_slots"}
	case KindModelInstance:
		allowed = []string{"model", "material_slots", "pose"}
	case KindLight:
		allowed = []string{"light"}
	case KindCamera:
		allowed = []string{"camera"}
	case KindVolume:
		allowed = []string{"volume"}
	case KindGroup:
	default:
		return fmt.Errorf("不支持的类型 %q", o.Kind)
	}
	for field, present := range content {
		if present && !slices.Contains(allowed, field) {
			return fmt.Errorf("%s 物件不能有 %s", o.Kind, field)
		}
	}
	switch o.Kind {
	case KindPrimitive:
		if o.Primitive == nil {
			return errors.New("缺少 primitive")
		}
		b, err := lookupBuiltin(o.Primitive.Builtin)
		if err != nil {
			return err
		}
		if err := b.checkParams(o.Primitive.Params); err != nil {
			return err
		}
		return validateSlots(o.MaterialSlots)
	case KindModelInstance:
		if err := validateModelRef(o.Model); err != nil {
			return err
		}
		if err := validatePose(o.Pose, "pose"); err != nil {
			return err
		}
		return validateSlots(o.MaterialSlots)
	case KindLight:
		if o.Light == nil {
			for _, path := range slices.Sorted(maps.Keys(o.Animation)) {
				if spec := lookupChannel(path); spec != nil && len(spec.lightTypes) > 0 {
					return fmt.Errorf("缺少 light，灯光类型未设置，无法使用通道 %s，请在同一次更新的 animation.clear 中清除该通道", path)
				}
			}
			return errors.New("缺少 light")
		}
		return validateLight(*o.Light)
	case KindCamera:
		if o.Camera == nil {
			return errors.New("缺少 camera")
		}
		return validateCamera(*o.Camera)
	case KindVolume:
		if o.Volume == nil {
			return errors.New("缺少 volume")
		}
		return validateVolume(*o.Volume)
	}
	return nil
}

func validateTransform(t Transform) error {
	if len(t.Position) != 3 || len(t.Rotation) != 4 || len(t.Scale) != 3 {
		return errors.New("transform 须为 position[3]、rotation[4]、scale[3]")
	}
	for _, v := range t.Position {
		if !in(v, -maxPositionM, maxPositionM) {
			return fmt.Errorf("位置每轴须在 ±%d m 以内", maxPositionM)
		}
	}
	norm := 0.0
	for _, v := range t.Rotation {
		if !finite(v) {
			return errors.New("旋转须为有限数")
		}
		norm += v * v
	}
	if math.Abs(math.Sqrt(norm)-1) > quaternionSlack {
		return errors.New("旋转须为单位四元数")
	}
	for _, v := range t.Scale {
		if !in(v, minScale, maxScale) {
			return fmt.Errorf("缩放每项须在 %g…%g 之间", minScale, float64(maxScale))
		}
	}
	return nil
}

func validateSlots(slots map[string]MaterialSlot) error {
	if len(slots) > maxSlots {
		return fmt.Errorf("材质槽不能超过 %d 个", maxSlots)
	}
	for id, slot := range slots {
		if !slotKeyPattern.MatchString(id) || !versionedID.MatchString(slot.Preset) {
			return fmt.Errorf("材质槽 %q 的名称或预设不合法", id)
		}
		if len(slot.Params) > maxSlotParams {
			return fmt.Errorf("材质槽 %s 的参数不能超过 %d 个", id, maxSlotParams)
		}
		if field, err := checkTextures(slot); err != nil {
			return fmt.Errorf("材质槽 %s 的 %s：%w", id, field, err)
		}
		for k, v := range slot.Params {
			if !slotKeyPattern.MatchString(k) {
				return fmt.Errorf("材质槽 %s 的参数名 %q 不合法", id, k)
			}
			switch x := v.(type) {
			case bool:
			case string:
				if utf8.RuneCountInString(x) > maxSlotTextRunes {
					return fmt.Errorf("材质槽 %s 的参数 %s 过长", id, k)
				}
			default:
				if _, ok := number(v); !ok {
					return fmt.Errorf("材质槽 %s 的参数 %s 须为数值、文字或布尔值", id, k)
				}
			}
		}
	}
	return nil
}

// lightFields lists the fields filled by default for each light type besides
// type (L1, L2). A fixture on an area light is optional even after completion.
var lightFields = map[string][]string{
	"directional": {"color", "intensity", "cast_shadow", "angular_diameter_deg"},
	"point":       {"color", "intensity", "cast_shadow", "distance", "decay", "radius_m"},
	"spot":        {"color", "intensity", "cast_shadow", "distance", "decay", "angle", "penumbra", "radius_m"},
	"area":        {"color", "intensity", "cast_shadow", "shape", "width", "height"},
}

var lightNames = map[string]string{"directional": "平行光", "point": "点光", "spot": "聚光", "area": "面光源"}

// Area light shapes (data: 面光源).
const (
	shapeRectangle = "rectangle"
	shapeEllipse   = "ellipse"
)

// maxLightIntensity is the top of a light type's intensity: an area light's
// is a luminance in cd/m², the others' a luminous intensity in cd or, for a
// directional light, an illuminance in lux.
func maxLightIntensity(lightType string) float64 {
	if lightType == "area" {
		return 100000
	}
	return 1000
}

const (
	// defaultLightRadiusM is a point or spot light's radius left out (data: 光源尺寸).
	defaultLightRadiusM = 0.1
	// defaultSunDiameterDeg is a directional light's angular diameter left
	// out: the sun's, as sky.sun_size_deg defaults to (Epic design「天空的太阳和月亮」).
	defaultSunDiameterDeg = 0.545
	// defaultAreaLuminance and defaultAreaSizeM are an area light's
	// intensity and width and height left out: an LED panel's order of
	// luminance, about 625 cd along the normal at 0.25 m square (data: 面光源).
	defaultAreaLuminance = 10000.0
	defaultAreaSizeM     = 0.25
)

type lightField struct {
	name  string
	set   bool
	clear func()
}

// fields lists the defaultable properties of l in contract order.
func (l *Light) fields() []lightField {
	return []lightField{
		{"color", l.Color != nil, func() { l.Color = nil }},
		{"intensity", l.Intensity != nil, func() { l.Intensity = nil }},
		{"cast_shadow", l.CastShadow != nil, func() { l.CastShadow = nil }},
		{"distance", l.Distance != nil, func() { l.Distance = nil }},
		{"decay", l.Decay != nil, func() { l.Decay = nil }},
		{"angle", l.Angle != nil, func() { l.Angle = nil }},
		{"penumbra", l.Penumbra != nil, func() { l.Penumbra = nil }},
		{"radius_m", l.RadiusM != nil, func() { l.RadiusM = nil }},
		{"angular_diameter_deg", l.AngularDiameterDeg != nil, func() { l.AngularDiameterDeg = nil }},
		{"shape", l.Shape != nil, func() { l.Shape = nil }},
		{"width", l.Width != nil, func() { l.Width = nil }},
		{"height", l.Height != nil, func() { l.Height = nil }},
	}
}

// checkLightFields is L2: a light carries only fields its type has. The
// message names the first one that does not belong and the ones that do.
func checkLightFields(l *Light) error {
	if l.Fixture != nil {
		if l.Type != "area" {
			return errors.New("只有面光源可装配摄影器材")
		}
		if err := l.Fixture.validate(); err != nil {
			return err
		}
	}
	has, ok := lightFields[l.Type]
	if !ok {
		return fmt.Errorf("未知灯光类型 %q，可用：directional、point、spot、area", l.Type)
	}
	for _, f := range l.fields() {
		if f.set && !slices.Contains(has, f.name) {
			allowed := strings.Join(has, "、")
			if l.Type == "area" {
				allowed += "、fixture"
			}
			return fmt.Errorf("%s没有字段 %s，可用字段：type、%s", lightNames[l.Type], f.name, allowed)
		}
	}
	return nil
}

// completeLight checks L2 and fills the three.js default of every field the
// type has and l leaves out (L1).
func completeLight(l *Light) error {
	if err := checkLightFields(l); err != nil {
		return err
	}
	has := lightFields[l.Type]
	fill(&l.Color, "#ffffff")
	if l.Type == "area" {
		fill(&l.Intensity, defaultAreaLuminance)
	} else {
		fill(&l.Intensity, 1.0)
	}
	fill(&l.CastShadow, false)
	if slices.Contains(has, "distance") {
		fill(&l.Distance, 0.0)
		fill(&l.Decay, 2.0)
	}
	if slices.Contains(has, "angle") {
		fill(&l.Angle, math.Pi/3)
		fill(&l.Penumbra, 0.0)
	}
	if slices.Contains(has, "radius_m") {
		fill(&l.RadiusM, defaultLightRadiusM)
	}
	if slices.Contains(has, "angular_diameter_deg") {
		fill(&l.AngularDiameterDeg, defaultSunDiameterDeg)
	}
	if slices.Contains(has, "shape") {
		fill(&l.Shape, shapeRectangle)
		fill(&l.Width, defaultAreaSizeM)
		fill(&l.Height, defaultAreaSizeM)
	}
	return nil
}

// emittingArea is a completed area light's emitting area in m², its object's
// world transform scaling its local XY plane by areaScale (worldAreaScale).
func emittingArea(l Light, areaScale float64) float64 {
	a := *l.Width * *l.Height * areaScale
	if *l.Shape == shapeEllipse {
		a *= math.Pi / 4
	}
	return a
}

// mergeLight is L4: p changes only what it carries. The update itself must
// fit the resulting type; the current fields the type lacks are dropped and
// the ones it gains take their defaults. A type change that leaves out
// intensity keeps the light's equivalent luminous intensity to and from an
// area light (data: 面光源「换类型」, Epic I6): before and after are the
// object's worldAreaScale before and after the update, the old area taken
// at before and the new at after. Any type change caps it at the new type's
// top.
func mergeLight(cur Light, p lightPatch, before, after float64) (Light, error) {
	next := Light{Type: cur.Type, Color: p.Color, Intensity: p.Intensity, CastShadow: p.CastShadow, Distance: p.Distance, Decay: p.Decay, Angle: p.Angle, Penumbra: p.Penumbra,
		RadiusM: p.RadiusM, AngularDiameterDeg: p.AngularDiameterDeg, Shape: p.Shape, Width: p.Width, Height: p.Height}
	if p.Type != nil {
		next.Type = *p.Type
	}
	if next.Type == "area" {
		next.Fixture = p.Fixture
		keep(&next.Fixture, cur.Fixture)
	} else if p.Fixture != nil {
		return Light{}, errors.New("只有面光源可装配摄影器材")
	}
	if err := checkLightFields(&next); err != nil {
		return Light{}, err
	}
	keep(&next.Color, cur.Color)
	keep(&next.Intensity, cur.Intensity)
	keep(&next.CastShadow, cur.CastShadow)
	keep(&next.Distance, cur.Distance)
	keep(&next.Decay, cur.Decay)
	keep(&next.Angle, cur.Angle)
	keep(&next.Penumbra, cur.Penumbra)
	keep(&next.RadiusM, cur.RadiusM)
	keep(&next.AngularDiameterDeg, cur.AngularDiameterDeg)
	keep(&next.Shape, cur.Shape)
	keep(&next.Width, cur.Width)
	keep(&next.Height, cur.Height)
	has := lightFields[next.Type]
	for _, f := range next.fields() {
		if !slices.Contains(has, f.name) {
			f.clear()
		}
	}
	if err := completeLight(&next); err != nil {
		return Light{}, err
	}
	if next.Type != cur.Type && p.Intensity == nil {
		v := convertLightIntensity(cur, next, before, after, *next.Intensity)
		next.Intensity = &v
	}
	return next, nil
}

// convertLightIntensity converts a retained base value or key to the new light
// type's units and range. before and after are the world area scales.
func convertLightIntensity(cur, next Light, before, after, v float64) float64 {
	switch {
	case cur.Type == "area" && (next.Type == "point" || next.Type == "spot"):
		v *= emittingArea(cur, before)
	case next.Type == "area" && (cur.Type == "point" || cur.Type == "spot"):
		// A width or height out of range is refused by validateLight.
		if a := emittingArea(next, after); a > 0 {
			v /= a
		}
	}
	return math.Min(v, maxLightIntensity(next.Type))
}

// convertsArea reports whether the base intensity or its keys may need the
// world area scale when p changes the light's type.
func convertsArea(cur Light, p lightPatch) bool {
	return p.Type != nil && *p.Type != cur.Type && (cur.Type == "area" || *p.Type == "area")
}

// completeCamera fills every field c leaves out (L3); a missing exposure
// mode becomes mode: ambient for a camera being written, manual for one read
// from a snapshot stored before the mode existed.
func completeCamera(c *Camera, mode string) {
	fill(&c.FocalMM, 35.0)
	if c.SensorMM == nil {
		c.SensorMM = []float64{36, 24}
	}
	fill(&c.Aspect, "3:2")
	fill(&c.Near, 0.1)
	fill(&c.Far, 1000.0)
	fill(&c.Label, "")
	fill(&c.DepthOfField, false)
	fill(&c.FStop, 2.8)
	fill(&c.Focus, 10.0)
	fill(&c.FocusObjectID, "")
	fill(&c.ISO, 100.0)
	fill(&c.ShutterS, 1.0/4000)
	fill(&c.ExposureMode, mode)
	if *c.ExposureMode == exposureAuto {
		*c.ExposureMode = ExposureAmbient
	}
	fill(&c.ExposureCompensation, 0.0)
}

// lightComplete reports whether a stored light already holds every field of
// its type, so a snapshot needs no completion before it is shown.
func lightComplete(l Light) bool {
	has := lightFields[l.Type]
	for _, f := range l.fields() {
		if !f.set && slices.Contains(has, f.name) {
			return false
		}
	}
	return true
}

// cameraComplete reports whether c already holds every field, so a stored
// snapshot needs no completion before it is shown.
func cameraComplete(c Camera) bool {
	return c.FocalMM != nil && c.SensorMM != nil && c.Aspect != nil && c.Near != nil && c.Far != nil && c.Label != nil &&
		c.DepthOfField != nil && c.FStop != nil && c.Focus != nil && c.FocusObjectID != nil && c.ISO != nil && c.ShutterS != nil &&
		c.ExposureMode != nil && *c.ExposureMode != exposureAuto && c.ExposureCompensation != nil
}

// mergeCamera is L4 for cameras: p changes only what it carries. Merging
// cannot tell null from absent, so focus_object_id is cleared with "".
func mergeCamera(cur, p Camera) Camera {
	keep(&p.FocalMM, cur.FocalMM)
	if p.SensorMM == nil {
		p.SensorMM = cur.SensorMM
	}
	keep(&p.Aspect, cur.Aspect)
	keep(&p.Near, cur.Near)
	keep(&p.Far, cur.Far)
	keep(&p.Label, cur.Label)
	keep(&p.DepthOfField, cur.DepthOfField)
	keep(&p.FStop, cur.FStop)
	keep(&p.Focus, cur.Focus)
	keep(&p.FocusObjectID, cur.FocusObjectID)
	keep(&p.ISO, cur.ISO)
	keep(&p.ShutterS, cur.ShutterS)
	keep(&p.ExposureMode, cur.ExposureMode)
	keep(&p.ExposureCompensation, cur.ExposureCompensation)
	completeCamera(&p, ExposureAmbient)
	return p
}

// completeVolume fills every field v leaves out (data: 体积物件).
func completeVolume(v *Volume) {
	fill(&v.Shape, "box")
	fill(&v.ScatterColor, "#cccccc")
	fill(&v.ScatterDensity, 0.1)
	fill(&v.Anisotropy, 0.0)
	fill(&v.AbsorptionColor, "#cccccc")
	fill(&v.AbsorptionDensity, 0.0)
	fill(&v.EdgeFalloff, 0.1)
	fill(&v.CastShadow, false)
}

// mergeVolume changes only what p carries.
func mergeVolume(cur, p Volume) Volume {
	keep(&p.Shape, cur.Shape)
	keep(&p.ScatterColor, cur.ScatterColor)
	keep(&p.ScatterDensity, cur.ScatterDensity)
	keep(&p.Anisotropy, cur.Anisotropy)
	keep(&p.AbsorptionColor, cur.AbsorptionColor)
	keep(&p.AbsorptionDensity, cur.AbsorptionDensity)
	keep(&p.EdgeFalloff, cur.EdgeFalloff)
	keep(&p.CastShadow, cur.CastShadow)
	completeVolume(&p)
	return p
}

// validateVolume checks a completed volume against the contract's ranges,
// naming the field.
func validateVolume(v Volume) error {
	switch {
	case v.Shape == nil || *v.Shape != "box" && *v.Shape != "sphere":
		return errors.New("volume.shape 须为 box 或 sphere")
	case v.ScatterColor == nil || !colorPattern.MatchString(*v.ScatterColor):
		return errors.New("volume.scatter_color 须为 #rrggbb")
	case v.ScatterDensity == nil || !in(*v.ScatterDensity, 0, maxVolumeDensity):
		return fmt.Errorf("volume.scatter_density 须在 0…%d 之间（每米）", maxVolumeDensity)
	case v.Anisotropy == nil || !in(*v.Anisotropy, -maxVolumeAnisotropy, maxVolumeAnisotropy):
		return fmt.Errorf("volume.anisotropy 须在 −%g…%g 之间", maxVolumeAnisotropy, maxVolumeAnisotropy)
	case v.AbsorptionColor == nil || !colorPattern.MatchString(*v.AbsorptionColor):
		return errors.New("volume.absorption_color 须为 #rrggbb")
	case v.AbsorptionDensity == nil || !in(*v.AbsorptionDensity, 0, maxVolumeDensity):
		return fmt.Errorf("volume.absorption_density 须在 0…%d 之间（每米）", maxVolumeDensity)
	case v.EdgeFalloff == nil || !in(*v.EdgeFalloff, 0, 1):
		return errors.New("volume.edge_falloff 须在 0…1 之间")
	case v.CastShadow == nil:
		return errors.New("缺少 volume.cast_shadow")
	}
	return nil
}

// fill sets *p to v when it was not written.
func fill[T any](p **T, v T) {
	if *p == nil {
		*p = &v
	}
}

// keep sets *p to cur when it was not written.
func keep[T any](p **T, cur *T) {
	if *p == nil {
		*p = cur
	}
}

// validateLight checks a completed light: L1 and the ranges of the contract.
func validateLight(l Light) error {
	if err := checkLightFields(&l); err != nil {
		return err
	}
	has := lightFields[l.Type]
	for _, f := range l.fields() {
		if !f.set && slices.Contains(has, f.name) {
			return fmt.Errorf("%s缺少字段 %s", lightNames[l.Type], f.name)
		}
	}
	if top := maxLightIntensity(l.Type); !colorPattern.MatchString(*l.Color) || !in(*l.Intensity, 0, top) {
		return fmt.Errorf("%s须有 #rrggbb 颜色和 0…%g 的强度", lightNames[l.Type], top)
	}
	if l.Distance != nil && (!finite(*l.Distance) || *l.Distance < 0) {
		return errors.New("distance 须 ≥ 0 米（0 表示不截断）")
	}
	if l.Decay != nil && !in(*l.Decay, 0, 10) {
		return errors.New("decay 须在 0…10 之间")
	}
	if l.Angle != nil && (!finite(*l.Angle) || *l.Angle <= 0 || *l.Angle > math.Pi/2) {
		return errors.New("angle 是光锥半角，须为大于 0、不超过 π/2 的弧度")
	}
	if l.Penumbra != nil && !in(*l.Penumbra, 0, 1) {
		return errors.New("penumbra 须在 0…1 之间")
	}
	if l.RadiusM != nil && !in(*l.RadiusM, 0, 10) {
		return errors.New("radius_m 是光源半径，须在 0…10 米之间（0 表示理想点光源）")
	}
	if l.AngularDiameterDeg != nil && !in(*l.AngularDiameterDeg, 0, 30) {
		return errors.New("angular_diameter_deg 是光源角直径，须在 0…30 度之间（0 表示理想平行光）")
	}
	if l.Shape != nil && *l.Shape != shapeRectangle && *l.Shape != shapeEllipse {
		return fmt.Errorf("shape 须为 %s 或 %s", shapeRectangle, shapeEllipse)
	}
	if l.Width != nil && !in(*l.Width, 0.01, 20) {
		return errors.New("width 是发光面的宽，须在 0.01…20 米之间")
	}
	if l.Height != nil && !in(*l.Height, 0.01, 20) {
		return errors.New("height 是发光面的高，须在 0.01…20 米之间")
	}
	return nil
}

// validateCamera checks a completed camera (L3).
func validateCamera(c Camera) error {
	if !cameraComplete(c) {
		return errors.New("摄像机缺少字段")
	}
	if !in(*c.FocalMM, 8, 800) {
		return errors.New("焦距须在 8…800 mm 之间")
	}
	if len(c.SensorMM) != 2 || !in(c.SensorMM[0], 1, 100) || !in(c.SensorMM[1], 1, 100) {
		return errors.New("传感器尺寸须为 [宽, 高]，各 1…100 mm")
	}
	if !aspectPattern.MatchString(*c.Aspect) {
		return errors.New("画幅比须为「宽:高」，各 1…32 的整数")
	}
	if !finite(*c.Near) || !finite(*c.Far) || *c.Near <= 0 || *c.Far <= *c.Near {
		return errors.New("须满足 0 < near < far")
	}
	if utf8.RuneCountInString(*c.Label) > maxLabelRunes {
		return fmt.Errorf("标签不能超过 %d 个字", maxLabelRunes)
	}
	if !in(*c.FStop, 0.5, 64) {
		return errors.New("光圈 f_stop 须在 0.5…64 之间")
	}
	if !finite(*c.Focus) || *c.Focus <= 0 {
		return errors.New("对焦距离 focus 须大于 0 米")
	}
	if id := *c.FocusObjectID; id != "" && !objectIDPattern.MatchString(id) {
		return objectIDProblem(id)
	}
	if !in(*c.ISO, 25, 102400) {
		return errors.New("感光度 iso 须在 25…102400 之间")
	}
	if !in(*c.ShutterS, 1.0/8000, 30) {
		return errors.New("快门 shutter_s 须在 0.000125…30 秒（1/8000 s…30 s）之间")
	}
	if m := *c.ExposureMode; m != ExposureAmbient && m != ExposureManual && m != ExposurePhoto {
		return errors.New("曝光模式 exposure_mode 须为 ambient、manual 或 photo")
	}
	if !in(*c.ExposureCompensation, -maxExposureCompensation, maxExposureCompensation) {
		return fmt.Errorf("曝光补偿 exposure_compensation 须在 −%d…%d 档之间", maxExposureCompensation, maxExposureCompensation)
	}
	return nil
}

// focusTargetKinds are the objects a camera may focus on.
var focusTargetKinds = []string{KindPrimitive, KindModelInstance, KindGroup}

// checkFocusTargets validates the focus_object_id that an operation wrote,
// the base field's and its channel's keys alike, against the scene after the
// operation. Only written references are checked: one left dangling by a
// later removal stays valid (E7).
func checkFocusTargets(s *Scene, written map[string]bool) error {
	if len(written) == 0 {
		return nil
	}
	byID := make(map[string]*Object, len(s.Objects))
	for i := range s.Objects {
		byID[s.Objects[i].ID] = &s.Objects[i]
	}
	for _, id := range slices.Sorted(maps.Keys(written)) {
		o, ok := byID[id]
		if !ok || o.Camera == nil {
			continue
		}
		for _, target := range focusTargets(o) {
			if !objectIDPattern.MatchString(target) {
				return objectIDProblem(target)
			}
			if target == id {
				return invalid("摄像机 %s 不能对焦到自己", id)
			}
			t, ok := byID[target]
			if !ok {
				return invalid("摄像机 %s 的对焦物件 %s 不存在", id, target)
			}
			if !slices.Contains(focusTargetKinds, t.Kind) {
				return invalid("摄像机 %s 的对焦物件 %s 是 %s，只能对焦到基础体、模型实例或分组（空物体）", id, target, t.Kind)
			}
		}
	}
	return nil
}

// focusTargets are the objects camera object o focuses on at some frame.
func focusTargets(o *Object) []string {
	var targets []string
	if t := o.Camera.FocusObjectID; t != nil && *t != "" {
		targets = append(targets, *t)
	}
	for _, k := range o.Animation["camera.focus_object_id"].Keys {
		var t string
		if json.Unmarshal(k.Value, &t) == nil && t != "" && !slices.Contains(targets, t) {
			targets = append(targets, t)
		}
	}
	return targets
}

// validateTree is S2 and S3: parents exist, no cycles, and siblings
// never share an order.
func validateTree(objects []Object, byID map[string]*Object) error {
	type sibling struct {
		parent string
		order  int
	}
	taken := make(map[sibling]string, len(objects))
	for i := range objects {
		o := &objects[i]
		parent := ""
		if o.ParentID != nil {
			p, ok := byID[*o.ParentID]
			if !ok {
				return invalid("物件 %s 的父物件 %s 不存在", o.ID, *o.ParentID)
			}
			parent = p.ID
		}
		key := sibling{parent, o.Order}
		if other, dup := taken[key]; dup {
			return invalid("物件 %s 与 %s 的顺序重复", other, o.ID)
		}
		taken[key] = o.ID
	}
	const (
		visiting = 1
		done     = 2
	)
	state := make(map[string]int, len(objects))
	for i := range objects {
		var path []string
		for id := objects[i].ID; ; {
			if state[id] == done {
				break
			}
			if state[id] == visiting {
				return invalid("物件 %s 的层级成环", id)
			}
			state[id] = visiting
			path = append(path, id)
			parent := byID[id].ParentID
			if parent == nil {
				break
			}
			id = *parent
		}
		for _, id := range path {
			state[id] = done
		}
	}
	return nil
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

func in(v, lo, hi float64) bool { return finite(v) && v >= lo && v <= hi }

func between(v *float64, lo, hi float64) bool { return v != nil && in(*v, lo, hi) }
