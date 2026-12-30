package creativescene

import (
	"context"
	"encoding/json"
	"maps"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// view is the scene branch of a read: the stored snapshot, plus a summary of
// every model and image revision it references, read in the same snapshot
// with a fixed number of queries.
func view(ctx context.Context, tx store.ReadTxAccountScope, cur creativedocument.Current) (json.RawMessage, error) {
	scene, objects, hdris, err := completedScene(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	return referencedView(ctx, tx, scene, objects, hdris)
}

// referencedView is a read's scene with the models and images objects
// reference, and the account HDRIs listed (hdris, the environment's).
func referencedView(ctx context.Context, tx store.ReadTxAccountScope, scene any, objects []Object, hdris []string) (json.RawMessage, error) {
	models, err := readModels(ctx, tx, modelRefs(objects))
	if err != nil {
		return nil, err
	}
	images, err := readImages(ctx, tx, imageRefs(objects))
	if err != nil {
		return nil, err
	}
	hdriViews, err := readHDRIs(ctx, tx, hdris)
	if err != nil {
		return nil, err
	}
	return json.Marshal(map[string]any{"scene": scene, "models": models, "images": images, "hdris": hdriViews})
}

// completedScene is the stored snapshot as is, unless a camera, a light, the
// render, a physical sky, the timeline or a scene key lacks a field: then
// the snapshot is decoded, which completes it, so the response always
// carries every field.
// A physical sky's night (W3) and aerial perspective (W4) are each checked
// as a whole: completeSky fills them in one go. An HDRI sky is always
// decoded: the snapshot leaves its defaults out and the read fills them in.
// hdris is the account HDRI the environment references, if any.
func completedScene(p creativecontent.Payload) (any, []Object, []string, error) {
	var stored struct {
		Render      storedRender `json:"render"`
		Environment struct {
			Sky struct {
				Kind              string           `json:"kind"`
				Night             *json.RawMessage `json:"night"`
				AerialPerspective *json.RawMessage `json:"aerial_perspective"`
			} `json:"sky"`
		} `json:"environment"`
		Timeline  *json.RawMessage   `json:"timeline"`
		Animation map[string]Channel `json:"animation"`
		Objects   []Object           `json:"objects"`
	}
	if err := json.Unmarshal(p.Scene, &stored); err != nil {
		return nil, nil, nil, err
	}
	sky := stored.Environment.Sky
	complete := stored.Objects != nil && stored.Timeline != nil && stored.Render.complete() && sky.Kind != "hdri" && (sky.Kind != SkyPhysical ||
		sky.Night != nil && nightComplete(*sky.Night) && sky.AerialPerspective != nil && aerialComplete(*sky.AerialPerspective))
	for _, o := range stored.Objects {
		complete = complete && (o.Camera == nil || cameraComplete(*o.Camera)) && (o.Light == nil || lightComplete(*o.Light))
	}
	for _, ch := range stored.Animation {
		complete = complete && !slices.ContainsFunc(ch.Keys, func(k Key) bool { return k.Interp == "" })
	}
	if complete {
		if stored.Render.TransparentBackground != nil {
			return p.Scene, stored.Objects, nil, nil
		}
		// A current snapshot intentionally omits false. Complete just render
		// and pass the already decoded objects to the reference readers.
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(p.Scene, &fields); err != nil {
			return nil, nil, nil, err
		}
		var render Render
		if err := json.Unmarshal(fields["render"], &render); err != nil {
			return nil, nil, nil, err
		}
		raw, err := json.Marshal(render)
		if err != nil {
			return nil, nil, nil, err
		}
		fields["render"] = raw
		return fields, stored.Objects, nil, nil
	}
	s, err := decodeScene(p)
	if err != nil {
		return nil, nil, nil, err
	}
	if s.Objects == nil {
		s.Objects = []Object{}
	}
	hdris := hdriRefs(s.Environment)
	s.Environment.Sky = s.Environment.Sky.withHDRIDefaults()
	return s, s.Objects, hdris, nil
}

// storedRender tells which render fields a stored snapshot holds.
type storedRender struct {
	ExposureEV            *float64 `json:"exposure_ev"`
	Engine                *string  `json:"engine"`
	Resolution            *string  `json:"resolution"`
	TransparentBackground *bool    `json:"transparent_background"`
	ExposureEV100         *float64 `json:"exposure_ev100"`
	ExposureMode          *string  `json:"exposure_mode"`
}

// complete reports whether render has all fields except the optional stored
// transparent_background flag.
func (r storedRender) complete() bool {
	return r.ExposureEV != nil && r.Engine != nil && r.Resolution != nil && r.ExposureEV100 != nil && r.ExposureMode != nil && *r.ExposureMode != exposureAuto
}

// unitView narrows a read to the listed units. Each object appears once with
// its id and kind plus the fields of every listed unit it has; units the
// revision does not hold are skipped. models and images cover the objects
// whose content units are listed.
func unitView(ctx context.Context, tx store.ReadTxAccountScope, s Scene, units []string) (json.RawMessage, error) {
	var listed []Object
	var hdris []string
	out := map[string]any{}
	sceneAnim := map[string]Channel{}
	hierarchy := false
	fields := map[string]map[string]any{}
	add := func(id string, kv map[string]any) {
		if fields[id] == nil {
			fields[id] = map[string]any{}
		}
		for k, v := range kv {
			fields[id][k] = v
		}
	}
	byID := indexObjects(s.Objects)
	for _, u := range units {
		switch u {
		case unitEnvironment:
			e := s.Environment
			hdris = hdriRefs(e)
			e.Sky = e.Sky.withHDRIDefaults()
			out[unitEnvironment] = e
			maps.Copy(sceneAnim, sceneUnitChannels(s, u))
			continue
		case unitRender:
			out[unitRender] = s.Render
			maps.Copy(sceneAnim, sceneUnitChannels(s, u))
			continue
		case unitObjects:
			hierarchy = true
			continue
		case unitTimeline:
			out[unitTimeline] = s.Timeline
			continue
		}
		id, content, ok := objectOfUnit(u)
		i, exists := byID[id]
		if !ok || !exists {
			continue
		}
		o := s.Objects[i]
		if content {
			add(id, map[string]any{"primitive": o.Primitive, "model": o.Model, "material_slots": o.MaterialSlots, "light": o.Light, "camera": o.Camera, "volume": o.Volume})
			listed = append(listed, o)
		} else {
			add(id, map[string]any{"name": o.Name, "transform": o.Transform, "visible": o.Visible, "locked": o.Locked})
			if o.Tracking != nil {
				add(id, map[string]any{"tracking": o.Tracking})
			}
			if len(o.BoneLinks) > 0 {
				add(id, map[string]any{"bone_links": o.BoneLinks})
			}
		}
		// animation holds the channels of the listed units, both when both are.
		anim, _ := fields[id]["animation"].(map[string]Channel)
		if anim == nil {
			anim = map[string]Channel{}
		}
		maps.Copy(anim, unitChannels(o, content))
		fields[id]["animation"] = anim
	}
	if len(sceneAnim) > 0 {
		out["animation"] = sceneAnim
	}
	if hierarchy {
		for _, o := range s.Objects {
			add(o.ID, map[string]any{"parent_id": o.ParentID, "order": o.Order})
		}
	}
	if len(fields) > 0 {
		objects := make([]map[string]any, 0, len(fields))
		for _, o := range s.Objects {
			if f := fields[o.ID]; f != nil {
				f["id"], f["kind"] = o.ID, o.Kind
				objects = append(objects, f)
			}
		}
		out[unitObjects] = objects
	}
	return referencedView(ctx, tx, out, listed, hdris)
}

// summary is what a canvas card shows: object counts, the ground included.
func summary(cur creativedocument.Current) (json.RawMessage, error) {
	var s struct {
		Objects []struct {
			Kind string `json:"kind"`
		} `json:"objects"`
	}
	if err := json.Unmarshal(cur.Content.Payload.Scene, &s); err != nil {
		return nil, err
	}
	counts := map[string]int{"objects": len(s.Objects), "primitives": 0, "lights": 0, "cameras": 0}
	for _, o := range s.Objects {
		switch o.Kind {
		case KindPrimitive:
			counts["primitives"]++
		case KindLight:
			counts["lights"]++
		case KindCamera:
			counts["cameras"]++
		}
	}
	return json.Marshal(counts)
}

// aerialComplete reports whether a stored aerial perspective holds every field.
func aerialComplete(raw json.RawMessage) bool {
	var a AerialPerspective
	return json.Unmarshal(raw, &a) == nil && a.Enabled != nil && a.DistanceScale != nil
}

// nightComplete reports whether a stored night sky holds every field.
func nightComplete(raw json.RawMessage) bool {
	var n Night
	if json.Unmarshal(raw, &n) != nil {
		return false
	}
	return n.Moon != nil && n.Stars != nil && n.MilkyWay != nil && n.MoonStrength != nil && n.MoonTemperatureK != nil &&
		n.StarsStrength != nil && n.StarsTemperatureK != nil && n.NightLook != nil
}
