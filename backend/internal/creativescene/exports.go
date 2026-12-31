package creativescene

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/samson/customer-manage-platform/backend/internal/creativecanvas"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Exports: the render host renders and stages the images; the photographer's
// export (POST scene-exports) and export_shots' completion both place them
// through placeExportsInTx (design「放置流程」).

const (
	exportOperationKey = "creative.scene_export"
	maxExportShots     = 32
	maxShotImages      = 3
	// maxExportImages keeps one export within a canvas change: each image is
	// a node and a version, and a change touches at most 100 objects.
	maxExportImages = 48
)

var passTitles = map[string]string{PassClay: "clay", PassLine: "线稿", PassLit: "材质光照"}

type ExportImage struct {
	Pass     string `json:"pass"`
	UploadID string `json:"upload_id"`
}

// ExportShot is one row: a shot (MarkerID), drawn at its frame through its
// camera, or a camera (CameraObjectID) drawn at Frame (defaults to 0).
type ExportShot struct {
	Shot           *creativedocument.ShotRef `json:"shot,omitempty"`
	Transparent    *bool                     `json:"shot_transparent_background,omitempty"`
	MarkerID       string                    `json:"marker_id,omitempty"`
	CameraObjectID string                    `json:"camera_object_id,omitempty"`
	Frame          *int                      `json:"frame,omitempty"`
	Images         []ExportImage             `json:"images"`
}

// ExportInput is the export request's payload; DocumentID comes from the path.
type ExportInput struct {
	DocumentID                     string               `json:"document_id"`
	CanvasID                       string               `json:"canvas_id"`
	SceneNodeID                    string               `json:"scene_node_id"`
	SceneRevision                  creativeops.Revision `json:"scene_revision"`
	EffectiveTransparentBackground *bool                `json:"effective_transparent_background,omitempty"`
	Shots                          []ExportShot         `json:"shots"`
	overrideTransparent            *bool
}

// rejectNullKey rejects explicit JSON null on optional pointer fields so legacy
// omission (key absent) stays distinguishable from invalid explicit null.
func rejectNullKey(raw json.RawMessage, key string) error {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return nil
	}
	if v, ok := fields[key]; ok && bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
		return invalid("字段 %s 不能为 null", key)
	}
	return nil
}

func rejectNullShotFrames(raw json.RawMessage) error {
	var body struct {
		Shots []json.RawMessage `json:"shots"`
	}
	if json.Unmarshal(raw, &body) != nil {
		return nil
	}
	for _, s := range body.Shots {
		if err := rejectNullKey(s, "shot_transparent_background"); err != nil {
			return err
		}
		if err := rejectNullKey(s, "shot"); err != nil {
			return err
		}
		if err := rejectNullKey(s, "frame"); err != nil {
			return err
		}
	}
	return nil
}

func derefInt(p *int) int {
	if p == nil {
		return 0
	}
	return *p
}

type ExportNode struct {
	Shot *creativedocument.ShotRef `json:"shot,omitempty"`
	// MarkerID is null for an export by camera.
	MarkerID          *string                        `json:"marker_id"`
	CameraObjectID    string                         `json:"camera_object_id"`
	Pass              string                         `json:"pass"`
	NodeID            string                         `json:"node_id"`
	ContentRevisionID string                         `json:"content_revision_id"`
	Lens              creativecanvas.SceneExportLens `json:"lens"`
}

// ExportResult is the export response and export_shots' job result.
type ExportResult struct {
	ChangeID         string               `json:"change_id"`
	SceneRevision    creativeops.Revision `json:"scene_revision"`
	Nodes            []ExportNode         `json:"nodes"`
	RenderCapability *RenderCapability    `json:"render_capability,omitempty"`
}

// validateShots checks the shape: 1–32 shots, all by marker or all by
// camera, without repeats, 1–3 images each without a repeated pass, at most
// 48 images in all.
func validateShots(shots []ExportShot) error {
	if len(shots) == 0 || len(shots) > maxExportShots {
		return invalid("shots 须为 1 到 %d 个分镜或摄像机", maxExportShots)
	}
	byMarker := shots[0].MarkerID != ""
	seen := map[string]bool{}
	total := 0
	for _, s := range shots {
		if (s.MarkerID != "") == (s.CameraObjectID != "") {
			return invalid("每个镜头须写 marker_id 或 camera_object_id 之一")
		}
		if (s.MarkerID != "") != byMarker {
			return invalid("一次导出的镜头须全部按分镜（marker_id）或全部按摄像机（camera_object_id）")
		}
		id := s.MarkerID + s.CameraObjectID
		if (s.Shot != nil) != (shots[0].Shot != nil) || s.Shot == nil && s.Transparent != nil {
			return invalid("独立摄影分镜不能与主世界混合导出")
		}
		if s.Shot != nil {
			if !s.Shot.Target("scene").Valid() || s.Shot.Revision < 1 || s.Shot.Generation < 1 {
				return invalid("分镜来源无效")
			}
			id = s.Shot.ShotID + "/" + id
		}
		if seen[id] {
			return invalid("镜头 %s 重复", id)
		}
		seen[id] = true
		if s.MarkerID != "" && s.Frame != nil {
			return invalid("按分镜导出（marker_id）时不能传 frame")
		}
		if s.Frame != nil && (*s.Frame < 0 || *s.Frame > maxFrame) {
			return invalid("镜头 %s 的帧号须在 0…%d 之间", id, maxFrame)
		}
		if len(s.Images) == 0 || len(s.Images) > maxShotImages {
			return invalid("镜头 %s 须有 1 到 %d 张图", id, maxShotImages)
		}
		passes := map[string]bool{}
		for _, img := range s.Images {
			if !slices.Contains(Passes, img.Pass) || passes[img.Pass] || img.UploadID == "" {
				return invalid("镜头 %s 的导出方式 %q 不合法、重复或缺少上传", id, img.Pass)
			}
			passes[img.Pass] = true
		}
		total += len(s.Images)
	}
	if total > maxExportImages {
		return creativeops.Explain(creativedocument.ErrSizeLimit, "一次最多导出 %d 张图，现有 %d 张", maxExportImages, total)
	}
	return nil
}

// Export places a photographer's export images on the canvas.
func Export(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	var in ExportInput
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{Key: exportOperationKey, Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			if err := creativeops.Decode(raw, &in); err != nil {
				return err
			}
			if err := rejectNullKey(raw, "effective_transparent_background"); err != nil {
				return err
			}
			if err := rejectNullShotFrames(raw); err != nil {
				return err
			}
			if in.DocumentID == "" || in.CanvasID == "" || in.SceneNodeID == "" || in.SceneRevision < 1 {
				return invalid("缺少场景、画布、场景节点或 scene_revision")
			}
			return validateShots(in.Shots)
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
			res, err := placeExportsInTx(ctx, tx, in, creativedocument.Photographer, c.OperationID)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			body, err := json.Marshal(res)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			id := res.ChangeID
			return creativeops.Outcome{HTTPStatus: 200, Response: body, ResultKind: "canvas_change", ResultID: &id}, nil
		}}, c)
}

// placeExportsInTx checks the export against the revision it was rendered
// from, fingerprints every image and places them all in one canvas change
// written by actor. The scene is read, never locked.
func placeExportsInTx(ctx context.Context, tx store.TxAccountScope, in ExportInput, actor creativedocument.Actor, operation string) (ExportResult, error) {
	if err := validateShots(in.Shots); err != nil {
		return ExportResult{}, err
	}
	// Columns follow the passes this export uses, in clay, line, lit order.
	used := map[string]bool{}
	for _, s := range in.Shots {
		for _, img := range s.Images {
			used[img.Pass] = true
		}
	}
	var columns []string
	for _, p := range Passes {
		if used[p] {
			columns = append(columns, p)
		}
	}
	rows := make([]creativecanvas.SceneExportRow, 0, len(in.Shots))
	cameras := make([]string, 0, len(in.Shots))
	var data *exportSceneData
	var prior string
	var readErr error
	for _, s := range in.Shots {
		source, revision, entryKey, err := exportSource(ctx, in, s)
		if err != nil {
			return ExportResult{}, err
		}
		if data == nil || entryKey != prior || data.revision != revision {
			data, readErr = loadExportScene(source, tx, in, s, revision, used)
			if readErr != nil {
				return ExportResult{}, readErr
			}
			prior = entryKey
		}
		row, camera, err := data.row(in, s, columns)
		if err != nil {
			return ExportResult{}, err
		}
		cameras = append(cameras, camera)
		rows = append(rows, row)
	}
	placed, err := creativecanvas.PlaceSceneExportsInTx(ctx, tx, creativecanvas.SceneExportPlacement{
		CanvasID: in.CanvasID, SceneNodeID: in.SceneNodeID, DocumentID: in.DocumentID, Rows: rows, Actor: actor, Operation: operation,
	})
	switch {
	case errors.Is(err, creativecanvas.ErrExportUploadUnavailable):
		return ExportResult{}, creativeops.Explain(ErrUploadUnavailable, "导出图的上传不可用，请重新导出")
	case errors.Is(err, creativecanvas.ErrLimit):
		return ExportResult{}, creativeops.Explain(creativedocument.ErrSizeLimit, "画布节点已到上限，放不下这次导出")
	case err != nil:
		return ExportResult{}, err
	}
	out := ExportResult{ChangeID: placed.ChangeID, SceneRevision: in.SceneRevision, Nodes: []ExportNode{}}
	for i, row := range rows {
		var marker *string
		if in.Shots[i].MarkerID != "" {
			marker = &in.Shots[i].MarkerID
		}
		for j, img := range row.Images {
			p := placed.Rows[i][j]
			out.Nodes = append(out.Nodes, ExportNode{Shot: img.BasedOn.Shot, MarkerID: marker, CameraObjectID: cameras[i], Pass: img.BasedOn.Pass, NodeID: p.NodeID, ContentRevisionID: p.ContentRevisionID, Lens: *img.BasedOn.Lens})
		}
	}
	return out, nil
}

// Do not share a frame evaluation across separate shots, even when both
// use the same camera, time and local revision.
func exportSource(ctx context.Context, in ExportInput, s ExportShot) (context.Context, creativeops.Revision, string, error) {
	target, bound := creativedocument.SceneShotTarget(ctx)
	if s.Shot == nil {
		if bound {
			return ctx, 0, "", invalid("缺少任务的分镜来源")
		}
		return ctx, in.SceneRevision, "main", nil
	}
	ref := s.Shot.Target(in.DocumentID)
	if bound && target != ref {
		return ctx, 0, "", invalid("任务目标已变化")
	}
	key := ref.Key()
	if s.Transparent != nil {
		key += fmt.Sprintf("/%t", *s.Transparent)
	}
	return creativedocument.WithSceneShot(ctx, ref), s.Shot.Revision, key, nil
}

func (data *exportSceneData) row(in ExportInput, s ExportShot, columns []string) (creativecanvas.SceneExportRow, string, error) {
	revision := data.revision
	scene := data.scene
	shot, err := resolveShot(scene, s, revision)
	if err != nil {
		return creativecanvas.SceneExportRow{}, "", err
	}
	shown := data.at(shot.frame)
	i, ok := indexObjects(shown.Objects)[shot.camera]
	if !ok || shown.Objects[i].Kind != KindCamera {
		if s.MarkerID != "" {
			return creativecanvas.SceneExportRow{}, "", invalid("分镜 %s 绑定的摄像机 %s 在修订 %d 中不存在", s.MarkerID, shot.camera, revision)
		}
		return creativecanvas.SceneExportRow{}, "", invalid("摄像机 %s 在修订 %d 中不存在", s.CameraObjectID, revision)
	}
	cam := shown.Objects[i]
	name := shot.title
	if s.Shot != nil && s.MarkerID == "" {
		name = data.title
	}
	if name == "" {
		name = *cam.Camera.Label
	}
	if name == "" {
		name = cam.Name
	}
	if name == "" {
		name = "摄像机"
	}
	if s.MarkerID == "" && shot.frame > 0 {
		name = fmt.Sprintf("%s · 第 %d 帧", name, shot.frame)
	}
	lens := lensOf(shown, cam)
	images := slices.Clone(s.Images)
	slices.SortFunc(images, func(a, b ExportImage) int {
		return slices.Index(Passes, a.Pass) - slices.Index(Passes, b.Pass)
	})
	row := creativecanvas.SceneExportRow{Aspect: cameraAspect(*cam.Camera)}
	shownForFP := shown
	if in.overrideTransparent != nil {
		shownForFP.Render.TransparentBackground = *in.overrideTransparent
	}
	for _, img := range images {
		fp, _ := Fingerprint(shownForFP, shot.camera, img.Pass)
		row.Images = append(row.Images, creativecanvas.SceneExportImage{
			UploadID: img.UploadID,
			Title:    name + " · " + passTitles[img.Pass],
			Column:   slices.Index(columns, img.Pass),
			BasedOn: creativecanvas.SceneExportBasedOn{
				SceneDocumentID:       in.DocumentID,
				SceneRevision:         revision,
				Shot:                  s.Shot,
				FollowFraming:         s.Shot != nil && s.MarkerID == "" && shot.camera == data.frame.CameraObjectID && shot.frame == data.frame.Frame,
				MarkerID:              s.MarkerID,
				Frame:                 shot.frame,
				CameraObjectID:        shot.camera,
				Pass:                  img.Pass,
				Fingerprint:           fp,
				Lens:                  &lens,
				TransparentBackground: in.overrideTransparent,
			},
		})
	}
	return row, shot.camera, nil
}

// exportShot is what one row of an export draws: the frame, the camera and,
// for a shot, its title.
type exportShot struct {
	frame  int
	camera string
	title  string
}

// resolveShot finds s in scene: a shot by its marker, or a camera at its frame (default 0).
func resolveShot(scene Scene, s ExportShot, revision creativeops.Revision) (exportShot, error) {
	if s.MarkerID == "" {
		return exportShot{frame: derefInt(s.Frame), camera: s.CameraObjectID}, nil
	}
	i := slices.IndexFunc(scene.Timeline.Markers, func(m Marker) bool { return m.ID == s.MarkerID })
	if i < 0 {
		return exportShot{}, invalid("分镜 %s 在修订 %d 中不存在", s.MarkerID, revision)
	}
	m := scene.Timeline.Markers[i]
	if m.CameraObjectID == "" {
		return exportShot{}, invalid("分镜 %s 在修订 %d 中未绑定摄像机", s.MarkerID, revision)
	}
	return exportShot{frame: m.Frame, camera: m.CameraObjectID, title: markerTitle(*scene.Timeline, i)}, nil
}

// cameraAspect is the camera's frame width over height.
func cameraAspect(c Camera) float64 {
	w, h, ok := strings.Cut(*c.Aspect, ":")
	if !ok {
		return 1.5
	}
	var a, b float64
	if json.Unmarshal([]byte(w), &a) != nil || json.Unmarshal([]byte(h), &b) != nil || a <= 0 || b <= 0 {
		return 1.5
	}
	return a / b
}

type exportSceneData struct {
	frame    creativedocument.ShotFrame
	scene    Scene
	revision creativeops.Revision
	title    string
	at       func(int) Scene
}

func loadExportScene(ctx context.Context, tx store.TxAccountScope, in ExportInput, s ExportShot, revision creativeops.Revision, used map[string]bool) (*exportSceneData, error) {
	head, err := creativedocument.ReadHeadInTx(ctx, tx, in.DocumentID, TypeKey)
	if err != nil {
		return nil, err
	}
	if head.TrashedAt != nil {
		return nil, creativedocument.ErrTrashed
	}
	if int64(revision) > head.Revision {
		return nil, invalid("scene_revision %d 晚于当前修订 %d", revision, head.Revision)
	}
	cur, err := creativedocument.ReadAtInTx(ctx, tx, in.DocumentID, TypeKey, int64(revision))
	if errors.Is(err, creativedocument.ErrRevisionNotFound) {
		return nil, invalid("场景修订 %d 不存在", revision)
	}
	if err != nil {
		return nil, err
	}
	scene, err := decodeScene(cur.Content.Payload)
	if err != nil {
		return nil, err
	}
	// Shots on one frame share an evaluation.
	evaluated := map[int]Scene{}
	at := func(frame int) Scene {
		e, ok := evaluated[frame]
		if !ok {
			e = EvaluateAt(scene, frame)
			evaluated[frame] = e
		}
		return e
	}

	// Verify effective background mode against the rendered scene revision and any
	// explicit job override BEFORE locking staged uploads or placing nodes.
	hasClayOrLit := used[PassClay] || used[PassLit]
	expectedTransparent := false
	if hasClayOrLit {
		if in.overrideTransparent != nil {
			expectedTransparent = *in.overrideTransparent
		} else {
			expectedTransparent = scene.Render.TransparentBackground
		}
	}
	mustReport := hasClayOrLit && (in.overrideTransparent != nil || expectedTransparent)
	actual := in.EffectiveTransparentBackground
	if s.Transparent != nil {
		actual = s.Transparent
	}
	if (mustReport && actual == nil) ||
		(actual != nil && *actual != expectedTransparent) {
		return nil, invalid("导出背景设置不一致，请刷新页面后重新导出")
	}

	var frame creativedocument.ShotFrame
	if s.Shot != nil {
		frame, err = creativedocument.FramingInTx(ctx, tx, cur)
		if err != nil {
			return nil, err
		}
	}
	return &exportSceneData{scene: scene, frame: frame, title: cur.Title, revision: revision, at: at}, nil
}
