package creativedocument

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const MainWorld = "main"

type ShotRef struct {
	ShotID     string               `json:"shot_id"`
	Revision   creativeops.Revision `json:"revision"`
	Generation int                  `json:"generation,omitempty"`
}

func (r ShotRef) Target(id string) SceneTarget {
	return SceneTarget{DocumentID: id, ShotID: r.ShotID, Generation: r.Generation}
}

type ShotFrame struct {
	CastRefs       json.RawMessage `json:"cast_refs,omitempty"`
	CameraObjectID string          `json:"camera_object_id"`
	Frame          int             `json:"frame"`
	Aspect         string          `json:"aspect"`
	FocalMM        float64         `json:"focal_mm"`
	Missing        bool            `json:"missing"`
}

type SceneShot struct {
	ShotFrame
	ID           string               `json:"id"`
	Title        string               `json:"title"`
	Revision     creativeops.Revision `json:"revision"`
	Generation   int                  `json:"generation"`
	Source       ShotRef              `json:"source"`
	MarkerID     string               `json:"marker_id,omitempty"`
	Archived     bool                 `json:"archived"`
	PreviewReady bool                 `json:"preview_ready"`
	position     int64
}
type SceneCatalog struct {
	Revision creativeops.Revision `json:"revision"`
	Items    []SceneShot          `json:"items"`
	Writable bool                 `json:"writable"`
}
type ShotResult struct {
	CatalogRevision creativeops.Revision `json:"catalog_revision"`
	ShotID          string               `json:"shot_id,omitempty"`
	Revision        creativeops.Revision `json:"revision,omitempty"`
	Existing        bool                 `json:"existing,omitempty"`
}

type shotChange struct {
	Initial         []json.RawMessage    `json:"initial_operations,omitempty"`
	DocumentID      string               `json:"document_id"`
	Action          string               `json:"action"`
	CatalogRevision creativeops.Revision `json:"catalog_revision,omitempty"`
	Source          ShotRef              `json:"source"`
	ShotID          string               `json:"shot_id,omitempty"`
	MarkerID        string               `json:"marker_id,omitempty"`
	CameraObjectID  string               `json:"camera_object_id,omitempty"`
	Frame           *int                 `json:"frame,omitempty"`
	Title           string               `json:"title,omitempty"`
	Order           []string             `json:"order,omitempty"`
	ViewCamera      json.RawMessage      `json:"view_camera,omitempty"`
	Preview         string               `json:"preview,omitempty"`
}

type shotType interface {
	Type
	CaptureShot(context.Context, store.TxAccountScope, Current, ShotFrame, string, json.RawMessage) (Snapshot, ShotFrame, error)
	ShotFrame(creativecontent.Payload, ShotFrame) (ShotFrame, error)
}

func ListShots(ctx context.Context, scope store.AccountScope, id string) (SceneCatalog, error) {
	var c SceneCatalog
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if e := tx.RequireCreativeRead(ctx); e != nil {
			return e
		}
		var err error
		c, err = readCatalog(ctx, tx, id)
		return err
	})
	return c, err
}

func readCatalog(ctx context.Context, tx rowsReader, id string) (SceneCatalog, error) {
	c := SceneCatalog{Items: []SceneShot{}}
	var n int64
	var trashed any
	err := tx.QueryRow(ctx, "creative_documents", "shot_catalog_revision,trashed_at", "id=$2 AND type_key='scene'", id).Scan(&n, &trashed)
	if errors.Is(err, store.ErrNoRows) {
		return c, ErrNotFound
	}
	if err != nil {
		return c, err
	}
	c.Revision = creativeops.Revision(n)
	c.Writable = SceneShotsWritable() && trashed == nil
	rows, err := tx.Query(ctx, "creative_scene_shots", "shot_id,title,revision,generation,source_id,source_revision,marker_id,archived,framing,position,preview_ready", "document_id=$2", id)
	if err != nil {
		return c, err
	}
	defer rows.Close()
	for rows.Next() {
		var s SceneShot
		var raw []byte
		var r, from int64
		if err = rows.Scan(&s.ID, &s.Title, &r, &s.Generation, &s.Source.ShotID, &from, &s.MarkerID, &s.Archived, &raw, &s.position, &s.PreviewReady); err != nil {
			return c, err
		}
		s.Revision = creativeops.Revision(r)
		s.Source.Revision = creativeops.Revision(from)
		if err = json.Unmarshal(raw, &s.ShotFrame); err != nil {
			return c, err
		}
		s.CastRefs = nil // Return cast assignments only with the exact scene revision.
		c.Items = append(c.Items, s)
	}
	sort.Slice(c.Items, func(i, j int) bool {
		a, b := c.Items[i], c.Items[j]
		if a.Archived != b.Archived {
			return !a.Archived
		}
		if a.position == b.position {
			return a.ID < b.ID
		}
		return a.position < b.position
	})
	return c, rows.Err()
}

func ChangeShots(ctx context.Context, scope store.AccountScope, c creativeops.Command) (creativeops.Receipt, error) {
	var in shotChange
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{Key: "scene.shots", Capability: "manual_write", Validate: func(raw json.RawMessage) error {
		if err := creativeops.Decode(raw, &in); err != nil {
			return err
		}
		if len(in.Initial) > 0 && (in.Action != "capture" || len(in.Initial) > 16) {
			return creativeops.ErrValidation
		}
		if in.Source.ShotID == MainWorld && in.Source.Generation != 0 {
			return creativeops.ErrValidation
		}
		if in.DocumentID == "" || in.Action == "" || utf8.RuneCountInString(in.Title) > 80 {
			return creativeops.ErrValidation
		}
		return nil
	}, Apply: func(ctx context.Context, tx store.TxAccountScope, _ json.RawMessage) (creativeops.Outcome, error) {
		result, err := changeShotsInTx(ctx, tx, in)
		if err != nil {
			return creativeops.Outcome{}, err
		}
		body, err := json.Marshal(result)
		return creativeops.Outcome{HTTPStatus: 200, Response: body, ResultKind: "document", ResultID: &in.DocumentID}, err
	}}, c)
}

func changeShotsInTx(ctx context.Context, tx store.TxAccountScope, in shotChange) (ShotResult, error) {
	var r ShotResult
	if !SceneShotsWritable() {
		return r, ErrShotReadOnly
	}
	d, err := lockHead(ctx, tx, in.DocumentID)
	if err != nil {
		return r, err
	}
	t, _ := Lookup(d.TypeKey)
	typ, ok := t.(shotType)
	if !ok {
		return r, ErrNotFound
	}
	if d.TrashedAt != nil {
		return r, ErrTrashed
	}
	// Preview writes are per version. Reading every card for every thumbnail
	// would make a cold album quadratic in the number of shots.
	if in.Action == "preview" || in.Action == "reframe" {
		var revision int64
		if err = tx.QueryRow(ctx, "creative_documents", "shot_catalog_revision", "id=$2", d.ID).Scan(&revision); err != nil {
			return r, err
		}
		r.CatalogRevision = creativeops.Revision(revision)
		r.ShotID = in.Source.ShotID
		if in.Action == "preview" {
			r.Revision = in.Source.Revision
			return r, savePreview(ctx, tx, in)
		}
		r.Revision, err = reframe(ctx, tx, typ, in)
		return r, err
	}
	c, err := readCatalog(ctx, tx, d.ID)
	if err != nil {
		return r, err
	}
	r.CatalogRevision = c.Revision
	if in.Action == "convert" && in.MarkerID != "" {
		for _, s := range c.Items {
			if s.MarkerID == in.MarkerID && s.Source.ShotID == in.Source.ShotID && s.Source.Revision == in.Source.Revision {
				r.ShotID, r.Revision, r.Existing = s.ID, s.Revision, true
				return r, nil
			}
		}
	}
	if in.CatalogRevision != c.Revision {
		return r, conflictAt("catalog", int64(in.CatalogRevision), int64(c.Revision))
	}
	switch in.Action {
	case "capture", "copy", "convert":
		r.ShotID, err = captureShot(ctx, tx, typ, d, c, in)
		r.Revision = 1
	case "rename", "archive", "unarchive", "reorder":
		r.ShotID = in.ShotID
		err = editCatalog(ctx, tx, c, in)
	default:
		return r, creativeops.ErrValidation
	}
	if err != nil {
		return r, err
	}
	_, err = tx.Update(ctx, "creative_documents", "shot_catalog_revision=shot_catalog_revision+1", "id=$2", d.ID)
	r.CatalogRevision++
	return r, err
}

func editCatalog(ctx context.Context, tx store.TxAccountScope, c SceneCatalog, in shotChange) error {
	if in.Action == "reorder" {
		ids := map[string]bool{}
		for _, s := range c.Items {
			if !s.Archived {
				ids[s.ID] = true
			}
		}
		if len(ids) != len(in.Order) {
			return creativeops.ErrValidation
		}
		for _, id := range in.Order {
			if !ids[id] {
				return creativeops.ErrValidation
			}
			delete(ids, id)
		}
		if len(in.Order) == 0 {
			return creativeops.ErrValidation
		}
		_, err := tx.Update(ctx, "creative_scene_shots", "position=array_position($3::text[],shot_id)", "document_id=$2 AND NOT archived", in.DocumentID, in.Order)
		return err
	}
	title := strings.TrimSpace(in.Title)
	for _, s := range c.Items {
		if s.ID != in.ShotID {
			continue
		}
		if in.Action == "rename" {
			if title == "" || s.Archived {
				return creativeops.ErrValidation
			}
			_, err := tx.Update(ctx, "creative_scene_shots", "title=$4", shotWhere, in.DocumentID, s.ID, title)
			return err
		}
		if s.Archived != (in.Action == "unarchive") {
			return conflictAt("shot", 0, 0)
		}
		_, err := tx.Update(ctx, "creative_scene_shots", "archived=NOT archived,generation=generation+1,position=$4", shotWhere, in.DocumentID, s.ID, nextPosition(c))
		return err
	}
	return ErrNotFound
}
func nextPosition(c SceneCatalog) int64 {
	var pos int64
	for _, s := range c.Items {
		pos = max(pos, s.position)
	}
	return pos + 1
}

func initialFrame(ctx context.Context, tx store.TxAccountScope, d Document, in shotChange) (ShotFrame, error) {
	if in.Action == "capture" {
		if in.Frame == nil {
			return ShotFrame{}, creativeops.ErrValidation
		}
		return ShotFrame{CameraObjectID: in.CameraObjectID, Frame: *in.Frame, CastRefs: d.Framing.CastRefs}, nil
	}
	if in.Frame != nil || in.CameraObjectID != "" || len(in.ViewCamera) > 0 {
		return ShotFrame{}, creativeops.ErrValidation
	}
	if in.Action == "copy" {
		if d.ShotID == "" {
			return ShotFrame{}, creativeops.ErrValidation
		}
		return readFraming(ctx, tx, d, int64(in.Source.Revision))
	}
	return ShotFrame{}, nil
}

// The pose rack may set up a camera and a performer on the new shot only.
// Apply the normal scene validation without committing to the source journal.
func initialChanges(ctx context.Context, tx store.TxAccountScope, t shotType, cur Current, ops []json.RawMessage) (Current, error) {
	for _, raw := range ops {
		var h opHead
		if json.Unmarshal(raw, &h) != nil || (h.Op != "update_objects" && h.Op != "add_objects") {
			return cur, creativeops.ErrValidation
		}
	}
	if _, err := t.Touched(ctx, tx, cur, Photographer, ops); err != nil {
		return cur, err
	}
	proposal, _, err := t.Apply(ctx, tx, cur, Photographer, func(creativecontent.Revision) error { return creativeops.ErrValidation }, ops)
	if err != nil {
		return cur, err
	}
	cur.Content.Payload = proposal.Payload
	cur.Refs = proposal.Refs
	return cur, nil
}

func captureShot(ctx context.Context, tx store.TxAccountScope, t shotType, parent Document, c SceneCatalog, in shotChange) (string, error) {
	if in.Source.Revision < 1 || (in.Action == "convert") != (in.MarkerID != "") || in.ShotID != "" {
		return "", creativeops.ErrValidation
	}
	d := parent
	var err error
	if in.Source.ShotID != MainWorld {
		target := in.Source.Target(d.ID)
		if !target.Valid() || target.Generation < 1 {
			return "", creativeops.ErrValidation
		}
		ctx = WithSceneShot(ctx, target)
		d, err = shotHead(ctx, tx, d, target)
		if err != nil {
			return "", err
		}
	}
	k := int64(in.Source.Revision)
	if in.Action == "capture" && k != d.Revision {
		return "", conflictAt("*", k, d.Revision)
	}
	cur, err := loadInTx(ctx, tx, d, k)
	if err != nil {
		return "", err
	}
	frame, err := initialFrame(ctx, tx, d, in)
	if err != nil {
		return "", err
	}
	if err = checkReader(ctx, t, cur); err != nil {
		return "", err
	}
	if len(in.Initial) > 0 {
		cur, err = initialChanges(ctx, tx, t, cur, in.Initial)
		if err != nil {
			return "", err
		}
	}
	snapshot, frame, err := t.CaptureShot(ctx, tx, cur, frame, in.MarkerID, in.ViewCamera)
	if err != nil {
		return "", err
	}
	title := strings.TrimSpace(in.Title)
	if title == "" {
		title = fmt.Sprintf("分镜 %02d", len(c.Items)+1)
	}
	shot := SceneShot{ShotFrame: frame, ID: "cshot_" + uuid.NewString(), Title: title, Source: in.Source, MarkerID: in.MarkerID, position: nextPosition(c)}
	ctx = WithSceneShot(ctx, SceneTarget{DocumentID: d.ID, ShotID: shot.ID, Generation: 1})
	return shot.ID, startShot(ctx, tx, t, cur, snapshot, shot, len(in.ViewCamera) > 0 || len(in.Initial) > 0)
}

func startShot(ctx context.Context, tx store.TxAccountScope, t Type, cur Current, snap Snapshot, s SceneShot, derived bool) error {
	if err := checkPayloadSize(snap.Payload); err != nil {
		return err
	}
	keys, err := t.Units(snap.Payload)
	if err != nil {
		return err
	}
	revs := map[string]int64{MetaUnit: 1}
	for _, key := range keys {
		if !unitName.MatchString(key) || key == MetaUnit {
			return ErrTypeContract
		}
		revs[key] = 1
	}
	if len(revs) > maxUnits {
		return ErrSizeLimit
	}
	id := cur.Document.ID
	raw, err := json.Marshal(revs)
	if err != nil {
		return err
	}
	refs := dedupe(snap.Refs)
	for _, ref := range refs {
		if _, err = creativecontent.RequireUsable(ctx, tx, ref, "display"); err != nil {
			return err
		}
	}
	save := func(r creativecontent.Revision) error {
		err := tx.Insert(ctx, "creative_scene_shots", []string{"document_id", "shot_id", "title", "position", "source_id", "source_revision", "marker_id", "revision", "content_revision_id", "unit_revs", "framing"}, id, s.ID, s.Title, s.position, s.Source.ShotID, int64(s.Source.Revision), s.MarkerID, 1, r.ID, raw, s.ShotFrame)
		if err != nil {
			return err
		}
		v := shotVersion{frame: s.ShotFrame, units: raw, contentID: r.ID, changed: []string{"*"}}
		return v.append(ctx, tx, Document{ID: id, ShotID: s.ID, Title: s.Title}, Photographer)
	}
	if derived {
		draft := creativecontent.Draft{Kind: t.ContentKind(), Payload: snap.Payload, DeclarationID: cur.Content.DeclarationID}
		if draft.DeclarationID == "" {
			draft.Rights = creativecontent.RightsDeclarationInput{}.OrDefault()
		}
		_, err = creativecontent.WriteDocumentAndRetain(ctx, tx, draft, save)
	} else {
		err = save(cur.Content)
	}
	if err != nil {
		return err
	}
	return insertRefs(ctx, tx, id, 1, refs, nil)
}

func reframe(ctx context.Context, tx store.TxAccountScope, t shotType, in shotChange) (creativeops.Revision, error) {
	if in.Frame == nil || in.CameraObjectID == "" || in.Source.Generation < 1 {
		return 0, creativeops.ErrValidation
	}
	ctx = WithSceneShot(ctx, in.Source.Target(in.DocumentID))
	d, err := lockEditable(ctx, tx, in.DocumentID)
	if err != nil {
		return 0, err
	}
	if int64(in.Source.Revision) != d.Revision {
		return 0, conflictAt("*", int64(in.Source.Revision), d.Revision)
	}
	cur, err := loadInTx(ctx, tx, d, 0)
	if err != nil {
		return 0, err
	}
	frame, err := t.ShotFrame(cur.Content.Payload, ShotFrame{Frame: *in.Frame, CameraObjectID: in.CameraObjectID, CastRefs: d.Framing.CastRefs})
	if err != nil {
		return 0, err
	}
	if frame.Missing {
		return 0, creativeops.ErrValidation
	}
	raw, err := json.Marshal(d.UnitRevs)
	if err != nil {
		return 0, err
	}
	v := shotVersion{frame: frame, units: raw, contentID: cur.Content.ID, changed: []string{"shot_frame"}}
	if err = v.append(ctx, tx, d, Photographer); err != nil {
		return 0, err
	}
	if err = insertRefs(ctx, tx, d.ID, d.Revision+1, cur.Refs, nil); err != nil {
		return 0, err
	}
	return creativeops.Revision(d.Revision + 1), v.advance(ctx, tx, d)
}

const previewPrefix = "data:image/jpeg;base64,"

func savePreview(ctx context.Context, tx store.TxAccountScope, in shotChange) error {
	if len(in.Preview) > 131072 || !strings.HasPrefix(in.Preview, previewPrefix) || in.Source.Generation < 1 {
		return creativeops.ErrValidation
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(in.Preview, previewPrefix))
	if err != nil {
		return creativeops.ErrValidation
	}
	c, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || c.Width > 512 || c.Height > 512 {
		return creativeops.ErrValidation
	}
	if _, err = jpeg.Decode(bytes.NewReader(data)); err != nil {
		return creativeops.ErrValidation
	}
	ctx = WithSceneShot(ctx, in.Source.Target(in.DocumentID))
	d, err := lockEditable(ctx, tx, in.DocumentID)
	if err != nil {
		return err
	}
	k := int64(in.Source.Revision)
	if k != d.Revision {
		return conflictAt("*", k, d.Revision)
	}
	if d.Framing.Missing {
		return creativeops.ErrValidation
	}
	n, err := tx.Update(ctx, "creative_scene_shot_revisions", "preview=$5", shotWhere+" AND revision=$4 AND preview IS NULL", d.ID, d.ShotID, k, in.Preview)
	if err != nil || n == 0 {
		return err
	}
	_, err = tx.Update(ctx, "creative_scene_shots", "preview_ready=true", shotWhere, d.ID, d.ShotID)
	return err
}

type ShotPreview struct {
	Preview string `json:"preview"`
}

func ReadShotPreview(ctx context.Context, scope store.AccountScope, id, shot string, revision int64) (ShotPreview, error) {
	var preview ShotPreview
	ctx = WithSceneShot(ctx, SceneTarget{DocumentID: id, ShotID: shot})
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		cur, err := ReadAtInSnapshot(ctx, tx, id, "scene", revision)
		if err != nil {
			return err
		}
		results, err := creativecontent.ReadDisplayBatch(ctx, tx, cur.Refs)
		if err != nil {
			return err
		}
		for _, id := range cur.Refs {
			if r, ok := results[id]; !ok || r.Err != nil {
				return creativecontent.ErrUsageDenied
			}
		}
		err = tx.QueryRow(ctx, "creative_scene_shot_revisions", "preview", shotWhere+" AND revision=$4 AND preview IS NOT NULL", id, shot, revision).Scan(&preview.Preview)
		if errors.Is(err, store.ErrNoRows) {
			return ErrNotFound
		}
		return err
	})
	return preview, err
}
