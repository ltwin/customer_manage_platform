package creativescene

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
)

// An export image is stale once the scene changes in a way that would render
// it differently. The render fingerprint hashes what one camera and one pass
// would draw (design「过时判断」): the whole scene, with what that pass cannot
// show cleared. Clearing rather than listing fields means a field added later
// counts by default.

const (
	PassClay = "clay"
	PassLine = "line"
	PassLit  = "lit"

	fingerprintVersion = "v1"
	viewTransformAgX   = "agx"
	// worldTraceVersion is how the real-time GI's lit images draw what is
	// off the picture: 1 since S2's probes (scene-probe-gi).
	worldTraceVersion = 1
	// lightModelVersion is how lights are drawn (data: 光源尺寸「渲染指纹」):
	// lights-v2 since they have a size (scene-light-radius), lights-v3 since Q1
	// (scene-gi-sharpness-aa) gave cubePCSS a slope-scaled depth margin. It
	// counts in a lit image of a scene with a light or whose sky's sun casts. A
	// change that redraws existing documents' lights bumps it in the same commit.
	lightModelVersion = "lights-v3"
)

// Passes in node column order.
var Passes = []string{PassClay, PassLine, PassLit}

// Fingerprint is the render fingerprint of camera cameraID drawn as pass. ok
// is false when the scene has no such camera. s comes from decodeScene, so
// its cameras are complete.
func Fingerprint(s Scene, cameraID, pass string) (string, bool) {
	// Clay draws with the fixed studio light and line art with none: the
	// environment only lights lit images.
	p := Scene{Environment: s.Environment}
	if pass != PassLit {
		p.Environment = Environment{}
	}
	// Under a physical sky a lit image is exposed by its camera: ISO, shutter
	// and aperture (W2). A photo camera also exposes non-physical sets.
	physicalLit := pass == PassLit && s.Environment.Sky.Kind == SkyPhysical
	shown := shownIn(s.Objects)
	keepFull, keepAncestor := fingerprintScope(s.Objects, cameraID, pass)
	found := false
	for _, o := range s.Objects {
		o.Tracking = renderTracking(&o, cameraID, pass)
		if keepAncestor[o.ID] {
			ancestor := Object{
				ID:        o.ID,
				Kind:      o.Kind,
				ParentID:  o.ParentID,
				Transform: o.Transform,
				Tracking:  o.Tracking,
				Visible:   shown(o.ID),
			}
			// An off-axis camera can turn its children when its focal
			// length changes, even if this pass uses another camera.
			if o.Tracking != nil && o.Tracking.Anchor != nil && o.Camera != nil {
				ancestor.Camera = &Camera{FocalMM: o.Camera.FocalMM, SensorMM: o.Camera.SensorMM, Aspect: o.Camera.Aspect}
			}
			p.Objects = append(p.Objects, ancestor)
			continue
		}
		if !keepFull[o.ID] {
			continue
		}
		o.Name, o.Locked, o.Order = "", false, 0
		if (o.Kind != KindCamera || o.ID != cameraID) && o.Visible && !shown(o.ID) {
			o.Visible = false
		}
		if pass != PassLit {
			o.MaterialSlots = nil
		}
		if o.Camera != nil {
			found = true
			c := *o.Camera
			if pass == PassLit && c.ExposureMode != nil && *c.ExposureMode == ExposurePhoto {
				physicalLit = true
			}
			c.Label = nil
			// Depth of field only blurs clay and lit images.
			if pass == PassLine || c.DepthOfField != nil && !*c.DepthOfField {
				c.Focus, c.FocusObjectID = nil, nil
				if !physicalLit {
					c.FStop = nil
				}
			}
			// Cleared rather than left as read: a camera stored before the
			// fields existed fingerprints as it did. Under a physical sky a
			// manual camera is exposed by its ISO, shutter and aperture (W2),
			// an ambient-metered one by its mode and compensation (Epic revision
			// v5); a manual camera's mode is left out, so one read as manual
			// fingerprints as it did in W2.
			switch {
			case !physicalLit:
				c.ISO, c.ShutterS, c.ExposureMode, c.ExposureCompensation = nil, nil, nil, nil
			case *c.ExposureMode == ExposurePhoto:
				c.ExposureCompensation = nil
			case *c.ExposureMode == ExposureAmbient:
				c.ISO, c.ShutterS = nil, nil
				if !*c.DepthOfField {
					c.FStop = nil
				}
			default:
				c.ExposureMode, c.ExposureCompensation = nil, nil
			}
			if pass == PassLine {
				c.DepthOfField = nil
			}
			o.Camera = &c
		}
		p.Objects = append(p.Objects, o)
	}
	if !found {
		return "", false
	}
	slices.SortFunc(p.Objects, func(a, b Object) int { return strings.Compare(a.ID, b.ID) })
	// The render settings never counted, except the exposure compensation
	// and the renderer of a lit image (clay and line art are the
	// workbench's); at 0 and the workbench they are left out, so
	// fingerprints from before they existed still match. Under a physical
	// sky the camera's exposure replaces the compensation. The output
	// resolution and the default camera's exposure never count: no export
	// comes from the default camera.
	render := fingerprintRender{}
	if pass != PassLine && s.Render.TransparentBackground {
		render.TransparentBackground = true
	}
	if pass == PassLit {
		if !physicalLit {
			render.ExposureEV = s.Render.ExposureEV
		}
		if s.Render.Engine != EngineWorkbench {
			render.Engine = s.Render.Engine
		}
		// The real-time GI's lit images take light from what is off the
		// picture since S2 (scene-probe-gi, AC-S2-10): its exports from
		// before read as stale once.
		if s.Render.Engine == EngineRealtimeGI {
			render.WorldTrace = worldTraceVersion
		}
		if lightsDrawn(s) {
			render.LightModel = lightModelVersion
		}
	}
	// Clay and lit images have been tone mapped with AgX since W1
	// (scene-display-look); the key makes their older exports stale once
	// without a version bump, and leaves line art's JSON as it was.
	viewTransform := ""
	if pass != PassLine {
		viewTransform = viewTransformAgX
	}
	raw, err := json.Marshal(struct {
		V             int              `json:"v"`
		Pass          string           `json:"pass"`
		CameraID      string           `json:"camera_id"`
		ViewTransform string           `json:"view_transform,omitempty"`
		Scene         fingerprintScene `json:"scene"`
	}{1, pass, cameraID, viewTransform, fingerprintScene{p.Environment, render, p.Objects}})
	if err != nil {
		return "", false
	}
	sum := sha256.Sum256(raw)
	return fingerprintVersion + ":" + hex.EncodeToString(sum[:]), true
}

// Disabled constraints and unused focus distances cannot change this pass.
// Fingerprint receives the sampled frame. A key in another shot must not
// make this image stale or pull its other camera into the dependency graph.
func renderTracking(o *Object, cameraID, pass string) *Tracking {
	if o.Tracking.empty() || o.Tracking.Disabled {
		return nil
	}
	t := *o.Tracking
	if o.ID != cameraID || pass == PassLine || o.Camera == nil || o.Camera.DepthOfField == nil || !*o.Camera.DepthOfField {
		t.Focus = nil
	}
	if t.empty() {
		return nil
	}
	return &t
}

// fingerprintScope splits scene objects into those hashed in full for (cameraID, pass)
// and non-drawn ancestors (e.g. a non-current camera or non-lit light/volume) whose
// transform and visibility still move or hide a descendant kept in this pass.
func fingerprintScope(objects []Object, cameraID, pass string) (keepFull, keepAncestor map[string]bool) {
	byID := make(map[string]*Object, len(objects))
	keepFull = make(map[string]bool, len(objects))
	for i := range objects {
		o := &objects[i]
		byID[o.ID] = o
		// Lights and volumes only draw in lit images (W5, data: 体积物件).
		if o.Kind == KindCamera && o.ID != cameraID || (o.Kind == KindLight || o.Kind == KindVolume) && pass != PassLit {
			continue
		}
		keepFull[o.ID] = true
	}
	keepAncestor = map[string]bool{}
	var depend func(string)
	dependencies := func(o *Object) {
		if o.ParentID != nil {
			depend(*o.ParentID)
		}
		if t := renderTracking(o, cameraID, pass); t != nil {
			if t.Target != nil {
				depend(t.Target.ObjectID)
			}
			if t.Focus != nil {
				depend(t.Focus.ObjectID)
			}
		}
	}
	depend = func(id string) {
		if keepFull[id] || keepAncestor[id] || byID[id] == nil {
			return
		}
		keepAncestor[id] = true
		dependencies(byID[id])
	}
	for id := range keepFull {
		dependencies(byID[id])
	}
	return keepFull, keepAncestor
}

// fingerprintScene is Scene as hashed: the same JSON for the same fields.
type fingerprintScene struct {
	Environment Environment       `json:"environment"`
	Render      fingerprintRender `json:"render"`
	Objects     []Object          `json:"objects"`
}

type fingerprintRender struct {
	Mode                  string  `json:"mode"`
	ExposureEV            float64 `json:"exposure_ev,omitempty"`
	Engine                string  `json:"engine,omitempty"`
	WorldTrace            int     `json:"world_trace,omitempty"`
	LightModel            string  `json:"light_model,omitempty"`
	TransparentBackground bool    `json:"transparent_background,omitempty"`
}

// lightsDrawn reports whether a lit image of s draws a light: a light object,
// or the sun of a procedural or physical sky. Under an HDRI or a plain colour
// without lights the light model draws nothing.
func lightsDrawn(s Scene) bool {
	if k := s.Environment.Sky.Kind; k == "procedural" || k == SkyPhysical {
		return true
	}
	return slices.ContainsFunc(s.Objects, func(o Object) bool { return o.Kind == KindLight })
}

// Freshness is the canvas's ExportFreshness: it compares each export image's
// fingerprint with the current snapshot's.
type Freshness struct{}

var _ creativecanvas.ExportFreshness = Freshness{}

// Check decodes each source scene once, evaluates it once per frame and
// fingerprints each (scene, shot, pass) once: every re-export adds nodes
// that share them. A shot's image is checked at the shot's current frame
// through its current camera, so moving the shot keeps it current and
// binding another camera makes it stale (data: 导出图来源); an image by
// camera is checked at its recorded frame (0 for legacy nodes). A fingerprint
// of another version can only come from a future projection; until one exists
// it reads as stale.
func (Freshness) Check(sources []creativecanvas.ExportSource, current map[string]creativecontent.Revision) map[string]string {
	type shot struct {
		doc, marker, camera, pass string
		frame                     int
		hasOverride, transparent  bool
	}
	type moment struct {
		doc   string
		frame int
	}
	scenes := map[string]*Scene{}
	evaluated := map[moment]Scene{}
	prints := map[shot]string{}
	out := make(map[string]string, len(sources))
	for _, src := range sources {
		out[src.NodeID] = creativecanvas.BasedOnStale
		if !strings.HasPrefix(src.Fingerprint, fingerprintVersion+":") {
			continue
		}
		key := shot{doc: src.DocumentID, marker: src.MarkerID, camera: src.CameraObjectID, pass: src.Pass}
		if src.MarkerID == "" {
			key.frame = src.Frame
		}
		if src.TransparentBackground != nil {
			key.hasOverride = true
			key.transparent = *src.TransparentBackground
		}
		fp, ok := prints[key]
		if !ok {
			s, decoded := scenes[src.DocumentID]
			if !decoded {
				if d, err := decodeScene(current[src.DocumentID].Payload); err == nil {
					s = &d
				}
				scenes[src.DocumentID] = s
			}
			if camera, frame, ok := shotNow(s, src); ok {
				m := moment{src.DocumentID, frame}
				e, done := evaluated[m]
				if !done {
					e = EvaluateAt(*s, frame)
					evaluated[m] = e
				}
				if src.TransparentBackground != nil {
					e.Render.TransparentBackground = *src.TransparentBackground
				}
				fp, _ = Fingerprint(e, camera, src.Pass)
			}
			prints[key] = fp
		}
		if fp != "" && fp == src.Fingerprint {
			out[src.NodeID] = creativecanvas.BasedOnCurrent
		}
	}
	return out
}

// shotNow is the camera and frame src's image would be drawn from in s now;
// ok is false when s is unreadable or src's shot is gone or unbound.
func shotNow(s *Scene, src creativecanvas.ExportSource) (camera string, frame int, ok bool) {
	if s == nil {
		return "", 0, false
	}
	if src.MarkerID == "" {
		return src.CameraObjectID, src.Frame, true
	}
	i := slices.IndexFunc(s.Timeline.Markers, func(m Marker) bool { return m.ID == src.MarkerID })
	if i < 0 || s.Timeline.Markers[i].CameraObjectID == "" {
		return "", 0, false
	}
	m := s.Timeline.Markers[i]
	return m.CameraObjectID, m.Frame, true
}
