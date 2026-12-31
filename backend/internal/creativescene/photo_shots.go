package creativescene

import (
	"context"
	"encoding/json"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	doc "github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// CaptureShot preserves the unbaked hierarchy, constraints, animation and
// object IDs. Evaluation is exclusively for the card's camera metadata.
func (t sceneType) CaptureShot(ctx context.Context, tx store.TxAccountScope, cur doc.Current, frame doc.ShotFrame, marker string, view json.RawMessage) (doc.Snapshot, doc.ShotFrame, error) {
	snap := doc.Snapshot{Payload: cur.Content.Payload, Refs: cur.Refs}
	s, err := decodeScene(snap.Payload)
	if err != nil {
		return snap, frame, err
	}
	if err = checkShotModels(s); err != nil {
		return snap, frame, err
	}
	frame, err = sourceFraming(s, frame, marker, cur.Document.ShotID != "")
	if err != nil {
		return snap, frame, err
	}
	if len(view) > 0 {
		if frame.CameraObjectID != "" {
			return snap, frame, invalid("请选择一台机位或从当前视角拍摄")
		}
		frame.CameraObjectID, err = addViewCamera(&s, view)
		if err != nil {
			return snap, frame, err
		}
		if snap, err = encodeScene(s); err != nil {
			return snap, frame, err
		}
	}
	if _, err = t.AfterRestore(ctx, tx, cur, snap, 1); err != nil {
		return snap, frame, err
	}
	frame, err = sampleShot(s, frame)
	if err == nil && frame.Missing {
		err = invalid("找不到这台取景相机，请重新选择")
	}
	return snap, frame, err
}

func checkShotModels(s Scene) error {
	for _, o := range s.Objects {
		if o.Model == nil || o.Model.Builtin == "" {
			continue
		}
		if _, ok := BuiltinModelByID(o.Model.Builtin); !ok {
			return builtinModelUnavailable(o.Model.Builtin)
		}
	}
	return nil
}

// Only an explicit conversion picks the cast of one legacy marker. Multiple
// markers can share a camera and frame. Never borrow an arbitrary cast or the
// current head's metadata when copying an older shot.
func sourceFraming(s Scene, frame doc.ShotFrame, marker string, fromShot bool) (doc.ShotFrame, error) {
	if marker == "" && (fromShot || frame.CameraObjectID == "") {
		return frame, nil
	}
	var match *Marker
	for i := range s.Timeline.Markers {
		m := &s.Timeline.Markers[i]
		if marker != "" {
			if m.ID == marker {
				match = m
				break
			}
			continue
		}
		if m.CameraObjectID == frame.CameraObjectID && m.Frame == frame.Frame {
			if match != nil {
				return frame, nil
			}
			match = m
		}
	}
	if marker != "" {
		if match == nil || match.CameraObjectID == "" {
			return frame, invalid("此版本没有该时间标记或可用机位")
		}
		frame.CameraObjectID, frame.Frame = match.CameraObjectID, match.Frame
	}
	if match == nil || len(match.CastRefs) == 0 {
		return frame, nil
	}
	raw, err := json.Marshal(match.CastRefs)
	frame.CastRefs = raw
	return frame, err
}

func addViewCamera(s *Scene, view json.RawMessage) (string, error) {
	var input struct {
		Transform Transform `json:"transform"`
		Camera    *Camera   `json:"camera"`
	}
	if creativeops.Decode(view, &input) != nil || input.Camera == nil {
		return "", invalid("临时机位需要有效的变换和镜头参数")
	}
	order := 0
	for _, o := range s.Objects {
		if o.ParentID == nil {
			order = max(order, o.Order+1)
		}
	}
	o := Object{ID: newObjectID(), Kind: KindCamera, Name: "取景相机", Visible: true, Transform: input.Transform, Camera: input.Camera, Order: order}
	c := newChangeSet()
	if err := addOneObject(nil, s, c, o); err != nil {
		return "", err
	}
	if err := checkFocusTargets(s, c.focus); err != nil {
		return "", err
	}
	return o.ID, Validate(*s)
}

func (sceneType) ShotFrame(p creativecontent.Payload, frame doc.ShotFrame) (doc.ShotFrame, error) {
	s, err := decodeScene(p)
	if err != nil {
		return frame, err
	}
	return sampleShot(s, frame)
}

func sampleShot(s Scene, frame doc.ShotFrame) (doc.ShotFrame, error) {
	if frame.Frame < 0 || frame.Frame > maxFrame || frame.CameraObjectID == "" {
		return frame, invalid("请确认取景帧和相机")
	}
	for _, o := range EvaluateAt(s, frame.Frame).Objects {
		if o.ID == frame.CameraObjectID && o.Camera != nil {
			frame.Missing = false
			frame.FocalMM = *o.Camera.FocalMM
			frame.Aspect = *o.Camera.Aspect
			return frame, nil
		}
	}
	frame.Missing = true
	return frame, nil
}
