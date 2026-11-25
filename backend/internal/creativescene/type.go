// Package creativescene is the scene document type: a 3D arrangement of
// objects edited by hand and by the assistant. It plugs into
// creativedocument, which owns revisions, per-unit concurrency, history and
// trash; this package owns the payload, its units, operations and restore.
package creativescene

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	TypeKey     = "scene"
	NodeTypeKey = "core.scene"
	contentKind = "scene"
)

type sceneType struct{}

// init registers the type; cmd/server and cmd/creative-worker import the
// package for this side effect.
func init() { creativedocument.Register(sceneType{}) }

func (sceneType) Key() string         { return TypeKey }
func (sceneType) NodeTypeKey() string { return NodeTypeKey }
func (sceneType) ContentKind() string { return contentKind }
func (sceneType) Creatable() bool     { return true }

// newScene is the first snapshot: a procedural sky and one locked ground.
func newScene() Scene {
	elevation, azimuth, turbidity := 35.0, 135.0, 3.0
	ground := builtins["ground@1"]
	return Scene{
		Environment: Environment{
			Sky:     Sky{Kind: "procedural", SunElevationDeg: &elevation, SunAzimuthDeg: &azimuth, Turbidity: &turbidity},
			Ambient: Ambient{Color: "#ffffff", Intensity: 0.4},
		},
		Render: Render{Mode: "clay", Engine: EngineWorkbench, Resolution: defaultResolution, ExposureEV100: defaultExposureEV100, ExposureMode: ExposureAmbient},
		Objects: []Object{{
			ID:        newObjectID(),
			Kind:      KindPrimitive,
			Name:      "地面",
			Transform: Transform{Position: []float64{0, 0, 0}, Rotation: []float64{0, 0, 0, 1}, Scale: []float64{1, 1, 1}},
			Visible:   true,
			Locked:    true,
			Primitive: &Primitive{Builtin: ground.Builtin, Params: ground.defaults()},
		}},
	}
}

func (sceneType) Empty(_ context.Context, _ store.TxAccountScope, _ string, opts json.RawMessage) (creativedocument.Snapshot, error) {
	if trimmed := bytes.TrimSpace(opts); len(trimmed) > 0 && !bytes.Equal(trimmed, []byte("null")) && !bytes.Equal(trimmed, []byte("{}")) {
		return creativedocument.Snapshot{}, invalid("新建场景不接受 document_options")
	}
	return encodeScene(newScene())
}

func (sceneType) Units(p creativecontent.Payload) ([]string, error) {
	s, err := decodeScene(p)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, 4+2*len(s.Objects))
	out = append(out, unitEnvironment, unitRender, unitObjects, unitTimeline)
	for _, o := range s.Objects {
		out = append(out, placementUnit(o.ID), contentUnit(o.ID))
	}
	return out, nil
}

func (sceneType) Touched(_ context.Context, _ store.TxAccountScope, cur creativedocument.Current, _ creativedocument.Actor, raws []json.RawMessage) ([]string, error) {
	s, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	ops, err := decodeOps(raws)
	if err != nil {
		return nil, err
	}
	byID := indexObjects(s.Objects)
	var out []string
	seen := make(map[string]bool)
	for _, op := range ops {
		units, err := op.touched(s, byID)
		if err != nil {
			return nil, err
		}
		for _, unit := range units {
			if seen[unit] {
				return nil, invalid("单元 %s 在一次提交里被改了两次", unit)
			}
			seen[unit] = true
			out = append(out, unit)
		}
	}
	markers, err := markerAnimations(ops)
	if err != nil {
		return nil, err
	}
	// Touched drives expected checks under the document row lock. Only
	// apply's changes advance a unit's revision.
	if len(markers) > 0 && !seen[unitTimeline] {
		out = append(out, unitTimeline)
	}
	return out, nil
}

type markerAnimation struct {
	patch *animationPatch
	op    int
	path  string
}

func (m markerAnimation) invalid(format string, args ...any) error {
	return &creativeops.FieldError{
		Err: creativeops.ErrValidation, Op: m.op, Path: m.path + ".marker_id",
		Message: fmt.Sprintf(format, args...),
	}
}

func markerAnimations(ops []sceneOp) ([]markerAnimation, error) {
	var markers []markerAnimation
	writesTimeline := false
	for i, op := range ops {
		switch v := op.(type) {
		case *setTimelineOp:
			writesTimeline = true
		case *setEnvironmentOp:
			if p := v.Animation; p != nil && p.MarkerID != nil {
				markers = append(markers, markerAnimation{patch: p, op: i, path: "animation"})
			}
		case *setRenderOp:
			if p := v.Animation; p != nil && p.MarkerID != nil {
				markers = append(markers, markerAnimation{patch: p, op: i, path: "animation"})
			}
		case *updateObjectsOp:
			for j, u := range v.Updates {
				if p := u.Animation; p != nil && p.MarkerID != nil {
					markers = append(markers, markerAnimation{patch: p, op: i, path: fmt.Sprintf("updates[%d].animation", j)})
				}
			}
		}
	}
	if writesTimeline && len(markers) > 0 {
		return nil, markers[0].invalid("按分镜写入关键帧不能与 set_timeline 同批提交")
	}
	return markers, nil
}

func checkMarkerAnimations(t *Timeline, markers []markerAnimation) error {
	for _, m := range markers {
		id := *m.patch.MarkerID
		i := slices.IndexFunc(t.Markers, func(marker Marker) bool { return marker.ID == id })
		if i < 0 {
			return m.invalid("分镜 %s 不存在", id)
		}
		frame := t.Markers[i].Frame
		if !slices.ContainsFunc(m.patch.Set, func(w keyWrite) bool { return w.Frame == frame }) {
			return m.invalid("按%s写入关键帧时，animation.set 须包含第 %d 帧", markerLabel(*t, id), frame)
		}
	}
	return nil
}

func (sceneType) Apply(ctx context.Context, tx store.TxAccountScope, cur creativedocument.Current, _ creativedocument.Actor, retain creativedocument.Retain, raws []json.RawMessage) (creativedocument.Snapshot, creativedocument.Changes, error) {
	s, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	ops, err := decodeOps(raws)
	if err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	markers, err := markerAnimations(ops)
	if err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	if err := checkMarkerAnimations(s.Timeline, markers); err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	env := newOpEnv(ctx, tx, retain, cur)
	if err := env.verifyExisting(ops); err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	before := slices.Clone(s.Objects)
	c := newChangeSet()
	for i, op := range ops {
		if err := op.apply(env, &s, c); err != nil {
			var field *creativeops.FieldError
			if errors.As(err, &field) {
				field.Op = i
			}
			return creativedocument.Snapshot{}, creativedocument.Changes{}, err
		}
	}
	response, err := env.finish(s)
	if err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	if err := checkFocusTargets(&s, c.focus); err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	if c.markers {
		if err := checkMarkerCameras(&s); err != nil {
			return creativedocument.Snapshot{}, creativedocument.Changes{}, err
		}
	}
	if err := Validate(s); err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	if err := checkPoses(ctx, tx, before, s, c.changed, ops); err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	if err := verifyImages(ctx, tx, opImageUses(ops), func(id string) bool { return env.held[id] }); err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	snap, err := encodeScene(s)
	changes := c.result()
	changes.Response = response
	return snap, changes, err
}

func (sceneType) RestoreTouched(_ context.Context, _ store.TxAccountScope, old, cur creativedocument.Current, units []string) ([]string, error) {
	o, err := decodeScene(old.Content.Payload)
	if err != nil {
		return nil, err
	}
	c, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	return restoreTouched(o, c, units)
}

func (sceneType) RestoreUnits(ctx context.Context, tx store.TxAccountScope, old, cur creativedocument.Current, _ creativedocument.Retain, units []string) (creativedocument.Snapshot, creativedocument.Changes, error) {
	o, err := decodeScene(old.Content.Payload)
	if err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	c, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	next, changes, err := restoreUnits(o, c, units)
	if err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	changed := make(map[string]bool, len(changes.Changed))
	for _, u := range changes.Changed {
		changed[u] = true
	}
	// Both revisions' reference rows hold every image brought back.
	if err := verifyImages(ctx, tx, sceneImageUses(next, changed), func(string) bool { return true }); err != nil {
		return creativedocument.Snapshot{}, creativedocument.Changes{}, err
	}
	snap, err := encodeScene(next)
	return snap, changes, err
}

// AfterRestore checks the images of a whole restore as RestoreUnits does:
// the old revision's reference rows hold them, but one may no longer be
// displayable.
func (sceneType) AfterRestore(ctx context.Context, tx store.TxAccountScope, _ creativedocument.Current, restored creativedocument.Snapshot, _ int64) (creativedocument.Snapshot, error) {
	s, err := decodeScene(restored.Payload)
	if err != nil {
		return creativedocument.Snapshot{}, err
	}
	if err := verifyImages(ctx, tx, sceneImageUses(s, nil), func(string) bool { return true }); err != nil {
		return creativedocument.Snapshot{}, err
	}
	return restored, nil
}

func (sceneType) View(ctx context.Context, tx store.ReadTxAccountScope, cur creativedocument.Current, units []string) (json.RawMessage, error) {
	if units == nil {
		return view(ctx, tx, cur)
	}
	s, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	return unitView(ctx, tx, s, units)
}

func (sceneType) Summary(_ context.Context, _ store.ReadTxAccountScope, cur creativedocument.Current) (json.RawMessage, error) {
	return summary(cur)
}
