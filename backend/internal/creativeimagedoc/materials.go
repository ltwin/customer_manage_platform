package creativeimagedoc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativedocument"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

const (
	MaterialUnit     = "cg:materials"
	materialSets     = "creative_image_material_sets"
	materialHolders  = "creative_image_document_materials"
	MaxMaterials     = 256
	maxMaterialBytes = 768 << 10
)

var errDirectoryIntegrity = errors.New("image material directory integrity check failed")

// MaterialsEnabled gates new commands and discovery, never reading old data.
func MaterialsEnabled() bool { return os.Getenv("CREATIVE_IMAGE_MATERIALS") == "1" }

type MaterialSource struct {
	Kind           string `json:"kind"`
	AssetID        string `json:"asset_id,omitempty"`
	CanvasID       string `json:"canvas_id,omitempty"`
	NodeID         string `json:"node_id,omitempty"`
	RevisionID     string `json:"source_revision_id,omitempty"`
	CardRevisionID string `json:"card_revision_id,omitempty"`
	ViewIndex      int    `json:"view_index,omitempty"`
	View           string `json:"view,omitempty"`
}

type Material struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	RevisionID  string          `json:"content_revision_id"`
	Source      *MaterialSource `json:"source,omitempty"`
	DerivedFrom string          `json:"derived_from,omitempty"`
}

// One use per entry. Changes never follow another entry, even when the
// underlying immutable image is the same.
type Materials map[string]Material

type materialView struct {
	Version   int       `json:"version"`
	Materials Materials `json:"materials"`
}

type materialReader interface {
	QueryRow(context.Context, string, string, string, ...any) store.Row
}

func validEntryID(id string) bool {
	u, err := uuid.Parse(id)
	return err == nil && u != uuid.Nil && u.String() == id
}

func (m Material) valid() bool {
	return m.Name == strings.TrimSpace(m.Name) && m.Name != "" && utf8.RuneCountInString(m.Name) <= 200 &&
		utf8.RuneCountInString(m.Description) <= 2000 && !strings.ContainsRune(m.Description+m.Name, 0) &&
		strings.HasPrefix(m.RevisionID, "ccrv_") && len(m.RevisionID) <= 128
}

func (ms Materials) refs(d DocumentState) []string {
	set := map[string]bool{}
	if d.Origin != nil {
		set[d.Origin.RevisionID] = true
	}
	for _, entry := range ms {
		set[entry.RevisionID] = true
	}
	return slices.Sorted(maps.Keys(set))
}

func materialCountLimit() error {
	return &creativedocument.LimitError{Limit: MaxMaterials, Message: fmt.Sprintf("每个工程最多保留 %d 项素材，请减少选择或先移除不用的素材", MaxMaterials)}
}

func (ms Materials) body() ([]byte, error) {
	if ms == nil {
		return nil, creativeops.ErrValidation
	}
	if len(ms) > MaxMaterials {
		return nil, materialCountLimit()
	}
	for id, entry := range ms {
		if !validEntryID(id) || !entry.valid() {
			return nil, creativeops.ErrValidation
		}
	}
	raw, err := json.Marshal(ms)
	if err == nil && len(raw) > maxMaterialBytes {
		err = &creativedocument.LimitError{Limit: maxMaterialBytes, Message: "工程素材目录超过 768 KiB，请缩短描述或减少条目。原图和图层未更改"}
	}
	return raw, err
}

func compareEntries(a, b Materials) []string {
	changes := map[string]bool{}
	for k, v := range a {
		next, ok := b[k]
		if !ok || !sameMaterial(v, next) {
			changes[k] = true
		}
	}
	for k := range b {
		if _, ok := a[k]; !ok {
			changes[k] = true
		}
	}
	return slices.Sorted(maps.Keys(changes))
}

func sameMaterial(a, b Material) bool {
	if a.Source != nil && b.Source != nil {
		if *a.Source != *b.Source {
			return false
		}
		a.Source, b.Source = nil, nil
	}
	return a == b
}

func directoryBody(ctx context.Context, tx materialReader, doc string, root string, rev int64) (Materials, error) {
	var raw []byte
	var size int
	cond := "document_id=$2 AND root_id=$3 AND version=1"
	args := []any{doc, root}
	if rev > 0 {
		cond += ` AND EXISTS (SELECT 1 FROM creative_image_document_materials h WHERE h.account_id=$1 AND h.document_id=$2 AND h.root_id=$3 AND h.revision=$4)`
		args = append(args, rev)
	}
	err := tx.QueryRow(ctx, materialSets, "body,byte_size", cond, args...).Scan(&raw, &size)
	if errors.Is(err, store.ErrNoRows) {
		return nil, errDirectoryIntegrity
	}
	if err != nil {
		return nil, err
	}
	var ms Materials
	if err = creativeops.Decode(raw, &ms); err != nil {
		return nil, errDirectoryIntegrity
	}
	enc, err := ms.body()
	if err != nil || len(enc) != size {
		return nil, errDirectoryIntegrity
	}
	return ms, nil
}

func readMaterials(ctx context.Context, tx materialReader, cur creativedocument.Current, d DocumentState) (Materials, error) {
	if (d.Composition != nil) != (cur.UnitRevs[MaterialUnit] > 0) {
		return nil, errDirectoryIntegrity
	}
	if d.Composition == nil {
		return Materials{}, nil
	}
	ms, err := directoryBody(ctx, tx, cur.Document.ID, d.Composition.RootID, cur.Revision)
	if err != nil {
		return nil, err
	}
	if !slices.Equal(ms.refs(d), slices.Sorted(slices.Values(cur.Refs))) {
		return nil, errDirectoryIntegrity
	}
	return ms, nil
}

func saveMaterials(ctx context.Context, tx store.TxAccountScope, doc string, d DocumentState, ms Materials) (creativedocument.Snapshot, error) {
	raw, err := ms.body()
	if err != nil {
		return creativedocument.Snapshot{}, err
	}
	root := uuid.NewString()
	if err = tx.Insert(ctx, materialSets, []string{"document_id", "root_id", "version", "body", "byte_size"}, doc, root, 1, raw, len(raw)); err != nil {
		return creativedocument.Snapshot{}, err
	}
	d.Composition = &creativecontent.ImageDirectory{Version: 1, RootID: root}
	s, err := d.snapshot()
	s.Refs = ms.refs(d)
	return s, err
}

func (d *DocumentState) nativeSnapshot(cur creativedocument.Current) (creativedocument.Snapshot, error) {
	s, err := d.snapshot()
	if err == nil && d.Composition != nil {
		s.Refs = cur.Refs
	}
	return s, err
}

// Run under the head lock, after the common revision + references were written.
// Nothing in the directory is a tile or an editable pixel layer.
func holdDirectory(ctx context.Context, tx store.TxAccountScope, id string, rev int64, d DocumentState, s creativedocument.Snapshot) error {
	if d.Composition == nil {
		return nil
	}
	root := d.Composition.RootID
	// Check the de-duplicated IDs in storage without transferring or decoding
	// the full directory on every native brush stroke.
	origin := ""
	if d.Origin != nil {
		origin = d.Origin.RevisionID
	}
	ok, err := tx.Exists(ctx, materialSets, `document_id=$2 AND root_id=$3 AND version=1
 AND ARRAY(SELECT id FROM (
    SELECT m->>'content_revision_id' AS id FROM jsonb_each(body) AS e(k,m)
    UNION SELECT $4::text WHERE $4<>''
 ) images ORDER BY id COLLATE "C")=$5::text[]`, id, root, origin, s.Refs)
	if err != nil {
		return err
	}
	if !ok {
		return errDirectoryIntegrity
	}
	return tx.Insert(ctx, materialHolders, []string{"document_id", "revision", "root_id"}, id, rev, root)
}

// Only the originating request position goes back to a caller. Never include
// titles, paths, or the identity of an inaccessible source in this error.
type MaterialError struct {
	Index int
	Err   error
}

func (e *MaterialError) Error() string { return fmt.Sprintf("第 %d 张素材无法使用", e.Index+1) }
func (e *MaterialError) Unwrap() error { return e.Err }

func materialsOnly(cmd *creativedocument.AppliedCommand) bool {
	return cmd != nil && slices.Equal(cmd.Changed, []string{MaterialUnit})
}

func recordMaterialDelta(ctx context.Context, tx store.TxAccountScope, doc string, rev int64, before, after DocumentState, a *store.ImageAction) error {
	if after.Composition == nil {
		return errDirectoryIntegrity
	}
	ms, err := directoryBody(ctx, tx, doc, after.Composition.RootID, rev)
	if err != nil {
		return err
	}
	var old Materials
	if before.Composition != nil {
		old, err = directoryBody(ctx, tx, doc, before.Composition.RootID, rev-1)
		if err != nil {
			return err
		}
	}
	ids := compareEntries(old, ms)
	if len(ids) == 0 {
		return creativeops.ErrValidation
	}
	// A run decision may also compensate layer attributes in this revision.
	a.FieldWrites[MaterialUnit] = ids
	return nil
}

// The directory never renders. All visual changes including layer removal
// advance at least one surviving native unit. Whole restores reset all units.
func samePicture(cur creativedocument.Current, rev int64) bool {
	return rev >= pictureRevision(cur.Revision, cur.UnitRevs) && rev <= cur.Revision
}

func pictureRevision(head int64, units map[string]int64) int64 {
	if head <= 0 || units[MaterialUnit] != head || units["canvas"] < 1 || units["layers"] < 1 {
		return head
	}
	var last int64
	for k, v := range units {
		if k != MaterialUnit {
			last = max(last, v)
		}
	}
	return last
}
