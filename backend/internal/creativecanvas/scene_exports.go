package creativecanvas

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"sync"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/creativestaging"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// Scene exports land as image nodes beside the scene node. The scene package
// decides what to place and writes based_on; this file owns where the nodes
// go and the single canvas change that creates them.

const (
	exportCellWidth    = 300
	exportGap          = 40
	exportOffset       = 80
	exportMaxNudges    = 50
	sceneNodeTypeKey   = "core.scene"
	exportBasedOnKey   = "based_on"
	exportImageTypeKey = "core.image"
)

// ErrExportUploadUnavailable is a staged export image that is missing,
// expired, already used or not an image. Nothing is placed.
var ErrExportUploadUnavailable = errors.New("creative canvas: staged export image unavailable")

// SceneExportImage is one export image: its staged upload, title, column
// (the pass's position among the export's passes) and based_on without
// content_revision_id, which placement adds from the staged upload.
type SceneExportImage struct {
	UploadID string
	Title    string
	Column   int
	BasedOn  SceneExportBasedOn
}

// SceneExportBasedOn is where an export image came from, kept in its node's
// config under based_on. The scene package fills it in and this package
// reads it back; both go through this type, so a renamed key cannot leave
// the reader silently finding nothing.
type SceneExportBasedOn struct {
	FollowFraming   bool                      `json:"follow_framing,omitempty"`
	Shot            *creativedocument.ShotRef `json:"shot,omitempty"`
	SourceType      string                    `json:"source_type,omitempty"`
	SceneDocumentID string                    `json:"scene_document_id"`
	SceneRevision   creativeops.Revision      `json:"scene_revision"`
	// MarkerID and Frame are the shot exported and its frame then (data:
	// 导出图来源). An export by camera leaves MarkerID empty and records the
	// evaluated frame (omitted when 0; legacy nodes read as frame 0).
	MarkerID       string `json:"marker_id,omitempty"`
	Frame          int    `json:"frame,omitempty"`
	CameraObjectID string `json:"camera_object_id"`
	Pass           string `json:"pass"`
	Fingerprint    string `json:"fingerprint"`
	// ContentRevisionID is the exported image; placement sets it. Once the
	// node's content is something else, the based_on no longer applies.
	ContentRevisionID string `json:"content_revision_id"`
	// Lens is how the camera shot it; nodes placed before it existed lack it.
	Lens *SceneExportLens `json:"lens,omitempty"`
	// TransparentBackground is set only when agent export_shots explicitly
	// overrode the scene setting (data: 导出图来源).
	TransparentBackground *bool `json:"transparent_background,omitempty"`
}

// SceneExportLens is the camera's lens when the image was exported, for
// whoever reads the image (the assistant writing a repaint prompt). It does
// not decide freshness: the fingerprint already counts these settings.
type SceneExportLens struct {
	FocalMM      float64 `json:"focal_mm"`
	DepthOfField bool    `json:"depth_of_field"`
	FStop        float64 `json:"f_stop"`
	// FocusM is where it focused, in metres: the focus object's depth along
	// the view while it exists, else focus; kept between near and far.
	FocusM float64 `json:"focus_m"`
	// FocusObjectName is "" when it focused by distance or the object is gone.
	FocusObjectName string `json:"focus_object_name"`
}

// SceneExportRow is one camera: its images and frame aspect (width / height).
type SceneExportRow struct {
	Aspect float64
	Images []SceneExportImage
}

type SceneExportPlacement struct {
	CanvasID    string
	SceneNodeID string
	DocumentID  string
	Rows        []SceneExportRow
	Actor       creativedocument.Actor
	// Operation is recorded as the canvas change's operation.
	Operation string
}

type PlacedExportImage struct {
	NodeID            string
	ContentRevisionID string
}

type SceneExportPlaced struct {
	ChangeID string
	// Rows mirrors SceneExportPlacement.Rows.
	Rows [][]PlacedExportImage
}

// ValidateSceneExportTargetInTx checks that the upload scope names a scene
// attached to this account's canvas. Placement rechecks the live attachment.
func ValidateSceneExportTargetInTx(ctx context.Context, tx store.TxAccountScope, target creativestaging.SceneExportTarget) error {
	if _, err := lockCanvas(ctx, tx, target.CanvasID, true); err != nil {
		if errors.Is(err, ErrNotFound) {
			return ErrTargetChanged
		}
		return err
	}
	exists, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND id=$3 AND type_key=$4 AND document_id IS NOT NULL", target.CanvasID, target.SceneNodeID, sceneNodeTypeKey)
	if err == nil && !exists {
		return ErrTargetChanged
	}
	return err
}

// PlaceSceneExportsInTx creates every export image node in one canvas change
// under the canvas lock, so two exports never land on the same spot. The
// scene node must be on the canvas and hold the scene document.
func PlaceSceneExportsInTx(ctx context.Context, tx store.TxAccountScope, in SceneExportPlacement) (SceneExportPlaced, error) {
	c, err := lockCanvas(ctx, tx, in.CanvasID, true)
	if err != nil {
		return SceneExportPlaced{}, err
	}
	g, ids, err := loadGraph(ctx, tx, c.ID)
	if err != nil {
		return SceneExportPlaced{}, err
	}
	scene, ok := g.Nodes[in.SceneNodeID]
	if !ok || scene.TypeKey != sceneNodeTypeKey || scene.DocumentID == nil || *scene.DocumentID != in.DocumentID {
		return SceneExportPlaced{}, ErrNotFound
	}
	// Lock the uploads first: canvas edits report an unavailable upload as a
	// version conflict, and export callers need to tell it apart.
	staged := map[string]creativestaging.Staged{}
	target := creativestaging.SceneExportTarget{CanvasID: c.ID, SceneNodeID: scene.ID}
	for _, row := range in.Rows {
		for _, img := range row.Images {
			s, err := creativestaging.LockSceneExport(ctx, tx, img.UploadID, target)
			if errors.Is(err, creativestaging.ErrUnavailable) || err == nil && s.Kind != "image" {
				return SceneExportPlaced{}, ErrExportUploadUnavailable
			}
			if err != nil {
				return SceneExportPlaced{}, err
			}
			staged[img.UploadID] = s
		}
	}

	x, y := exportOrigin(g, scene, in.Rows)
	var actions []Action
	out := SceneExportPlaced{Rows: make([][]PlacedExportImage, len(in.Rows))}
	rowY := y
	for i, row := range in.Rows {
		for _, img := range row.Images {
			id := "cwnode_" + uuid.NewString()
			basedOn := img.BasedOn
			basedOn.ContentRevisionID = staged[img.UploadID].ContentRevisionID
			actions = append(actions,
				Action{Type: "add_node", NodeID: id, TypeKey: exportImageTypeKey, Title: img.Title, ParentID: scene.ParentID,
					X: x + float64(img.Column)*(exportCellWidth+exportGap), Y: rowY, Config: map[string]any{exportBasedOnKey: basedOn}},
				Action{Type: "fill_from_upload", NodeID: id, UploadID: img.UploadID})
			out.Rows[i] = append(out.Rows[i], PlacedExportImage{NodeID: id, ContentRevisionID: basedOn.ContentRevisionID})
		}
		rowY += exportCellWidth/row.Aspect + exportGap
	}
	// Group expansion checks the placement of existing children as well as
	// their parent groups. Use the node revisions read under the canvas lock.
	reads := make([]ObjectRead, 0, len(g.Nodes))
	for id := range g.Nodes {
		ident := ids[id]
		reads = append(reads, ObjectRead{Kind: "node", ID: id, PlacementRevision: ident.P, DataRevision: ident.D})
	}
	actor := in.Actor
	if actor.Kind == "" {
		actor = creativedocument.Photographer
	}
	r, err := applyBatchAs(ctx, tx, BatchInput{CanvasID: c.ID, ExpectedTopologyRevision: c.TopologyRevision, ReadSet: reads, Actions: actions}, in.Operation, actor, staged)
	if err != nil {
		return SceneExportPlaced{}, err
	}
	out.ChangeID = r.ChangeID
	return out, nil
}

// exportOrigin is the top-left corner of the export block: right of the scene
// node, moved below whatever sibling it would overlap.
func exportOrigin(g graphState, scene Node, rows []SceneExportRow) (float64, float64) {
	cols := 0
	height := 0.0
	for i, row := range rows {
		for _, img := range row.Images {
			cols = max(cols, img.Column+1)
		}
		height += exportCellWidth / row.Aspect
		if i > 0 {
			height += exportGap
		}
	}
	width := float64(cols)*exportCellWidth + float64(max(cols-1, 0))*exportGap
	x, y := scene.X+scene.Width+exportOffset, scene.Y
	for range exportMaxNudges {
		bottom, hit := math.Inf(-1), false
		for _, n := range g.Nodes {
			if !sameParent(n.ParentID, scene.ParentID) {
				continue
			}
			if n.X < x+width && x < n.X+n.Width && n.Y < y+height && y < n.Y+n.Height {
				hit = true
				bottom = max(bottom, n.Y+n.Height)
			}
		}
		if !hit {
			break
		}
		y = bottom + exportGap
	}
	return x, y
}

func sameParent(a, b *string) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// ExportSource is the based_on of one export image node whose current content
// is still the exported image.
type ExportSource struct {
	FollowFraming bool
	Shot          *creativedocument.ShotRef
	SourceType    string
	ExportParams  ImageExportParams
	NodeID        string
	DocumentID    string
	// MarkerID is the shot exported, empty for an export by camera.
	MarkerID              string
	Frame                 int
	CameraObjectID        string
	Pass                  string
	Fingerprint           string
	TransparentBackground *bool
}

// ExportFreshness tells whether export images still match their scene. The
// scene package implements it; cmd/server registers it at start-up so this
// package never imports the scene package. current holds the current
// snapshot of every usable source document; Check reads nothing else.
// Check returns current or stale for each node.
type ExportFreshness interface {
	Check(sources []ExportSource, current map[string]creativecontent.Revision) map[string]string
}

var freshnessByType = struct {
	sync.RWMutex
	providers map[string]ExportFreshness
}{providers: make(map[string]ExportFreshness)}

func RegisterExportFreshness(key string, f ExportFreshness) {
	freshnessByType.Lock()
	defer freshnessByType.Unlock()
	freshnessByType.providers[key] = f
}

func freshnessProvider(key string) ExportFreshness {
	freshnessByType.RLock()
	defer freshnessByType.RUnlock()
	return freshnessByType.providers[key]
}

// SetExportFreshness registers the freshness check; call it once at start-up.
func SetExportFreshness(f ExportFreshness) { RegisterExportFreshness("scene", f) }

const (
	BasedOnCurrent     = "current"
	BasedOnStale       = "stale"
	BasedOnUnavailable = "unavailable"
)

// SceneExportOf reads n's based_on; ok is false when the node has none or
// its content is no longer the exported image.
func SceneExportOf(n Node) (SceneExportBasedOn, bool) {
	if n.TypeKey != exportImageTypeKey || n.ContentRevisionID == nil || len(n.Config) == 0 {
		return SceneExportBasedOn{}, false
	}
	var cfg struct {
		BasedOn *SceneExportBasedOn `json:"based_on"`
	}
	if json.Unmarshal(n.Config, &cfg) != nil || cfg.BasedOn == nil || cfg.BasedOn.ContentRevisionID != *n.ContentRevisionID || cfg.BasedOn.SceneDocumentID == "" || cfg.BasedOn.SourceType != "" && cfg.BasedOn.SourceType != "scene" {
		return SceneExportBasedOn{}, false
	}
	return *cfg.BasedOn, true
}

// exportSource is what the freshness check needs of n's based_on.
func exportSource(n Node) (ExportSource, bool) {
	if b, ok := imageExportOf(n); ok {
		return ExportSource{SourceType: "layered_image", NodeID: n.ID, DocumentID: b.DocumentID, ExportParams: b.Params, Fingerprint: b.Fingerprint}, true
	}
	b, ok := SceneExportOf(n)
	if !ok {
		return ExportSource{}, false
	}
	return ExportSource{FollowFraming: b.FollowFraming, Shot: b.Shot, SourceType: "scene", NodeID: n.ID, DocumentID: b.SceneDocumentID, MarkerID: b.MarkerID, Frame: b.Frame, CameraObjectID: b.CameraObjectID, Pass: b.Pass, Fingerprint: b.Fingerprint, TransparentBackground: b.TransparentBackground}, true
}

// fillBasedOn sets BasedOnState on export image nodes. documents already
// holds every source document (fillNodeViews reads them with the others).
// Add one batched read for independent shots. The composite ID exists only
// in this temporary projection so every existing fingerprint cache is scoped
// by both parent and shot, including two cameras with identical object IDs.
func fillShotSources(ctx context.Context, tx store.ReadTxAccountScope, sources []ExportSource, documents map[string]creativedocument.NodeSummary) error {
	var ids, parents []string
	for i := range sources {
		s := &sources[i]
		if s.Shot == nil {
			continue
		}
		d := documents[s.DocumentID]
		if d.Exists && !d.Trashed && d.TypeKey == "scene" {
			ids = append(ids, s.Shot.ShotID)
			parents = append(parents, s.DocumentID)
		}
		s.DocumentID = s.DocumentID + "/" + s.Shot.ShotID
	}
	if len(ids) == 0 {
		return nil
	}
	var revisions []string
	heads := map[string]string{}
	frames := map[string]creativedocument.ShotFrame{}
	err := snapshotRows(ctx, tx, "creative_scene_shots", "document_id,shot_id,content_revision_id,framing",
		"(document_id,shot_id) IN (SELECT * FROM unnest($2::text[],$3::text[])) AND NOT archived", func(r store.Row) error {
			var parent, shot, rev string
			var frame creativedocument.ShotFrame
			if err := r.Scan(&parent, &shot, &rev, &frame); err != nil {
				return err
			}
			heads[parent+"/"+shot] = rev
			frames[parent+"/"+shot] = frame
			revisions = append(revisions, rev)
			return nil
		}, parents, ids)
	if err != nil {
		return err
	}
	// A deliberate camera export follows its chosen view. An exposure
	// exported from the strip also follows the shot's camera and sample frame.
	for i := range sources {
		s := &sources[i]
		if !s.FollowFraming {
			continue
		}
		f, ok := frames[s.DocumentID]
		if ok && (f.Missing || f.CameraObjectID != s.CameraObjectID || f.Frame != s.Frame) {
			s.Fingerprint = ""
		}
	}
	read, err := creativecontent.ReadDisplayBatch(ctx, tx, revisions)
	if err != nil {
		return err
	}
	for k, rev := range heads {
		if item, ok := read[rev]; ok && item.Err == nil {
			documents[k] = creativedocument.NodeSummary{Exists: true, Usable: true, TypeKey: "scene", Content: item.Revision}
		}
	}
	return nil
}

func fillBasedOn(nodes map[string]*Node, sources []ExportSource, documents map[string]creativedocument.NodeSummary) {
	groups := map[string][]ExportSource{}
	for _, s := range sources {
		groups[s.SourceType] = append(groups[s.SourceType], s)
	}
	for key, group := range groups {
		provider := freshnessProvider(key)
		if provider == nil {
			continue
		}
		current := map[string]creativecontent.Revision{}
		usable := make([]ExportSource, 0, len(group))
		for _, s := range group {
			n := nodes[s.NodeID]
			n.BasedOnSourceType = key
			d := documents[s.DocumentID]
			if !d.Exists || d.Trashed || !d.Usable || d.TypeKey != key {
				n.BasedOnState = BasedOnUnavailable
				continue
			}
			current[s.DocumentID] = d.Content
			usable = append(usable, s)
		}
		states := provider.Check(usable, current)
		for _, s := range usable {
			nodes[s.NodeID].BasedOnState = states[s.NodeID]
		}
	}
}

// DocumentNodeInTx is the node on the canvas holding the document, the
// earliest created when there are several; ErrNotFound when there is none.
func DocumentNodeInTx(ctx context.Context, tx store.TxAccountScope, canvasID, documentID string) (string, error) {
	rows, err := tx.QueryPage(ctx, "creative_nodes", "id", "canvas_id=$2 AND document_id=$3", []store.OrderBy{{Column: "created_at"}, {Column: "id"}}, 1, 0, canvasID, documentID)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	if !rows.Next() {
		if err := rows.Err(); err != nil {
			return "", err
		}
		return "", ErrNotFound
	}
	var id string
	if err := rows.Scan(&id); err != nil {
		return "", err
	}
	return id, rows.Err()
}

func ValidateImageExportTargetInTx(ctx context.Context, tx store.TxAccountScope, t creativestaging.ImageExportTarget) error {
	_, err := LockImageDocumentNodeInTx(ctx, tx, t.CanvasID, t.DocumentNodeID, t.DocumentID, int64(t.RenderedRevision))
	return err
}

// LockImageDocumentNodeInTx verifies the live canvas attachment under the project
// and canvas locks. The caller locks the document next for an exact head check.
func LockImageDocumentNodeInTx(ctx context.Context, tx store.TxAccountScope, canvasID, nodeID, documentID string, minRevision int64) (string, error) {
	canvas, err := lockCanvas(ctx, tx, canvasID, true)
	if err != nil {
		return "", err
	}
	ok, err := tx.Exists(ctx, "creative_nodes", "canvas_id=$2 AND id=$3 AND type_key='core.layered_image' AND document_id=$4 AND EXISTS (SELECT 1 FROM creative_documents d WHERE d.account_id=creative_nodes.account_id AND d.id=creative_nodes.document_id AND d.type_key='layered_image' AND d.trashed_at IS NULL AND d.revision >= $5)", canvasID, nodeID, documentID, minRevision)
	if err == nil && !ok {
		return "", ErrTargetChanged
	}
	return canvas.ProjectID, err
}
