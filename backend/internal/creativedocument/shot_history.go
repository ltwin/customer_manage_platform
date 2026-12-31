package creativedocument

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// SceneTarget is set from the route, frozen run input or a leased job.
// It doesn't grant permission. All current reads check the document and
// shot in the account scope. A zero generation is for read-only requests.
type SceneTarget struct {
	DocumentID string `json:"document_id"`
	ShotID     string `json:"shot_id"`
	Generation int    `json:"generation"`
}

func (s SceneTarget) Valid() bool {
	if s.DocumentID == "" || !strings.HasPrefix(s.ShotID, "cshot_") {
		return false
	}
	id, err := uuid.Parse(strings.TrimPrefix(s.ShotID, "cshot_"))
	return err == nil && "cshot_"+id.String() == s.ShotID && s.Generation >= 0
}
func (s SceneTarget) Key() string {
	return fmt.Sprintf("%s/%s/%d", s.DocumentID, s.ShotID, s.Generation)
}

type targetKey struct{}

func WithSceneShot(ctx context.Context, s SceneTarget) context.Context {
	return context.WithValue(ctx, targetKey{}, s)
}

func SceneShotTarget(ctx context.Context) (SceneTarget, bool) {
	s, ok := ctx.Value(targetKey{}).(SceneTarget)
	return s, ok
}

func targetFor(ctx context.Context, id string) (SceneTarget, bool) {
	s, ok := SceneShotTarget(ctx)
	return s, ok && s.DocumentID == id
}

var ErrShotReadOnly = errors.New("scene shots read only")

// SceneShotsWritable is shared by the editor, assistant and async workers.
// Turning it off leaves the main world and pinned historical reads available.
func SceneShotsWritable() bool { return os.Getenv("CREATIVE_SCENE_SHOTS_READONLY") != "1" }

func conflictAt(unit string, expected, current int64) error {
	c := Conflict{Unit: unit}
	if expected > 0 {
		c.ExpectedRev = rev(expected)
	}
	if current > 0 {
		c.CurrentRev = rev(current)
	}
	return &ConflictError{Conflicts: []Conflict{c}}
}

const shotColumns = "title,content_revision_id,revision,unit_revs,created_at,updated_at,generation,archived,framing"
const shotWhere = "document_id=$2 AND shot_id=$3"

func scanShotHead(head Document, target SceneTarget, row store.Row) (Document, error) {
	if !target.Valid() || head.TypeKey != "scene" || head.ID != target.DocumentID {
		return Document{}, ErrNotFound
	}
	var units, frame []byte
	err := row.Scan(&head.Title, &head.ContentRevisionID, &head.Revision, &units, &head.CreatedAt, &head.UpdatedAt, &head.Generation, &head.Archived, &frame)
	if errors.Is(err, store.ErrNoRows) {
		return Document{}, ErrNotFound
	}
	if err != nil {
		return Document{}, err
	}
	if target.Generation > 0 && (target.Generation != head.Generation || head.Archived) {
		return Document{}, conflictAt("shot", int64(target.Generation), int64(head.Generation))
	}
	head.ShotID = target.ShotID
	head.UnitRevs = nil
	if err = json.Unmarshal(units, &head.UnitRevs); err != nil {
		return Document{}, err
	}
	err = json.Unmarshal(frame, &head.Framing)
	return head, err
}

func shotHead(ctx context.Context, tx rowReader, parent Document, s SceneTarget) (Document, error) {
	return scanShotHead(parent, s, tx.QueryRow(ctx, "creative_scene_shots", shotColumns, shotWhere, parent.ID, s.ShotID))
}

func lockEditable(ctx context.Context, tx store.TxAccountScope, id string) (Document, error) {
	s, ok := SceneShotTarget(ctx)
	if !ok {
		return lockHead(ctx, tx, id)
	}
	if !SceneShotsWritable() {
		return Document{}, ErrShotReadOnly
	}
	if s.DocumentID != id || !s.Valid() || s.Generation < 1 {
		return Document{}, ErrNotFound
	}
	parent, err := scanHead(tx.QueryRowForShare(ctx, "creative_documents", headColumns, "id=$2", id))
	if err != nil {
		return Document{}, err
	}
	if parent.TrashedAt != nil {
		return Document{}, ErrTrashed
	}
	return scanShotHead(parent, s, tx.QueryRowForUpdate(ctx, "creative_scene_shots", shotColumns, shotWhere, id, s.ShotID))
}

// Document and shot journals have the same columns for history, actors
// and unit revisions. Restrict every history query, including agent undo.
type journal struct {
	history, refs, cond string
	args                []any
}

func journalFor(ctx context.Context, id, cond string, rest ...any) journal {
	j := journal{"creative_document_revisions", "creative_document_content_refs", cond, append([]any{id}, rest...)}
	if s, ok := targetFor(ctx, id); ok {
		j.history, j.refs = "creative_scene_shot_revisions", "creative_scene_shot_refs"
		j.cond += fmt.Sprintf(" AND shot_id=$%d", len(j.args)+2)
		j.args = append(j.args, s.ShotID)
	}
	return j
}
func historyPage(ctx context.Context, tx PageReader, columns, cond string, order []store.OrderBy, limit, offset int, id string, rest ...any) (store.Rows, error) {
	j := journalFor(ctx, id, cond, rest...)
	return tx.QueryPage(ctx, j.history, columns, j.cond, order, limit, offset, j.args...)
}

func FramingInTx(ctx context.Context, tx store.TxAccountScope, cur Current) (ShotFrame, error) {
	return readFraming(ctx, tx, cur.Document, cur.Revision)
}

func readFraming(ctx context.Context, tx rowReader, d Document, revision int64) (ShotFrame, error) {
	if d.ShotID == "" {
		return ShotFrame{}, ErrNotFound
	}
	if revision == d.Revision {
		return d.Framing, nil
	}
	var raw []byte
	var v ShotFrame
	err := tx.QueryRow(ctx, "creative_scene_shot_revisions", "framing", shotWhere+" AND revision=$4", d.ID, d.ShotID, revision).Scan(&raw)
	if errors.Is(err, store.ErrNoRows) {
		return v, ErrRevisionNotFound
	}
	if err != nil {
		return v, err
	}
	err = json.Unmarshal(raw, &v)
	return v, err
}

type shotVersion struct {
	frame                       ShotFrame
	units                       []byte
	contentID                   string
	changed, annotated, removed []string
	restored                    *int64
}

func (v shotVersion) append(ctx context.Context, tx store.TxAccountScope, d Document, actor Actor) error {
	var before *int64
	if d.Revision > 0 {
		before = &d.Revision
	}
	return tx.Insert(ctx, "creative_scene_shot_revisions",
		[]string{"document_id", "shot_id", "revision", "before_revision", "content_revision_id", "title", "actor_kind", "run_id", "restored_from", "changed_units", "annotated_units", "removed_units", "unit_revs", "framing"},
		d.ID, d.ShotID, d.Revision+1, before, v.contentID, d.Title, actor.Kind, actor.RunID, v.restored, orEmpty(v.changed), orEmpty(v.annotated), orEmpty(v.removed), v.units, v.frame)
}
func (v shotVersion) advance(ctx context.Context, tx store.TxAccountScope, d Document) error {
	n, err := tx.Update(ctx, "creative_scene_shots", "revision=revision+1,content_revision_id=$4,unit_revs=$5,framing=$6,preview_ready=false,updated_at=clock_timestamp()", shotWhere+" AND revision=$7 AND NOT archived AND generation=$8",
		d.ID, d.ShotID, v.contentID, v.units, v.frame, d.Revision, d.Generation)
	if err == nil && n != 1 {
		return conflictAt("shot", d.Revision, 0)
	}
	return err
}

func persistShot(ctx context.Context, tx store.TxAccountScope, t Type, cur Current, actor Actor, w write, next int64, pre map[string]bool, draft creativecontent.Draft, refs []string, units []byte, changed, annotated, removed []string) (CommandResult, error) {
	var zero CommandResult
	d := cur.Document
	typ, ok := t.(shotType)
	if !ok {
		return zero, ErrTypeContract
	}
	frame := d.Framing
	var err error
	if w.wholeRestore {
		frame, err = readFraming(ctx, tx, d, *w.restoredFrom)
		if err != nil {
			return zero, err
		}
	}
	frame, err = typ.ShotFrame(draft.Payload, frame)
	if err != nil {
		return zero, err
	}
	v := shotVersion{frame: frame, units: units, changed: changed, annotated: annotated, removed: removed, restored: w.restoredFrom}
	_, err = creativecontent.WriteDocumentAndRetain(ctx, tx, draft, func(r creativecontent.Revision) error {
		v.contentID = r.ID
		return v.append(ctx, tx, d, actor)
	})
	if err != nil {
		return zero, err
	}
	if err = insertRefs(ctx, tx, d.ID, next, refs, pre); err != nil {
		return zero, err
	}
	if err = v.advance(ctx, tx, d); err != nil {
		return zero, err
	}
	r := receipt(next, w.wholeRestore, changed, annotated, removed)
	r.Extra = w.changes.Response
	r.ShotID = d.ShotID
	r.BeforeRevision = creativeops.Revision(cur.Revision)
	return r, nil
}
