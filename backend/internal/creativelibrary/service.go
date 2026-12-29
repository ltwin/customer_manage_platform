// Package creativelibrary owns personal asset entries independently of projects.
package creativelibrary

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/creativelibrary/textindex"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// DescriptionLimit counts Unicode code points for new or explicitly updated descriptions.
const DescriptionLimit = 1000

var (
	ErrNotFound        = errors.New("creative asset not found")
	ErrVersionConflict = errors.New("creative asset version conflict")
	ErrGroupNameTaken  = errors.New("creative group name taken at this level")
	ErrGroupDepth      = errors.New("creative group nesting too deep")
	// ErrGroupRestoreLimit refuses a group undo that would push an asset past
	// its 100-group limit; nothing is restored and the undo stays available.
	ErrGroupRestoreLimit = errors.New("creative group restore exceeds per-asset group limit")
)

type CreateAssetInput struct {
	GroupIDs    []string              `json:"group_ids,omitempty"`
	TagIDs      []string              `json:"tag_ids,omitempty"`
	NewTags     []NewTag              `json:"new_tags,omitempty"`
	Title       string                `json:"title"`
	Description string                `json:"description"`
	Content     creativecontent.Draft `json:"content"`
}
type AssetResult struct {
	Title             string               `json:"title"`
	Description       string               `json:"description"`
	TagsCreated       []TagFact            `json:"tags_created"`
	TagsReused        []TagFact            `json:"tags_reused"`
	TagMapping        map[string]string    `json:"tag_mapping"`
	ID                string               `json:"asset_id"`
	Revision          creativeops.Revision `json:"revision"`
	ContentRevisionID string               `json:"content_revision_id"`
	LibraryRevision   creativeops.Revision `json:"library_revision"`
	Reused            bool                 `json:"reused,omitempty"`
}
type AssetReference struct {
	ID                string               `json:"asset_id"`
	Revision          creativeops.Revision `json:"expected_asset_revision"`
	ContentRevisionID string               `json:"content_revision_id"`
}
type Asset struct {
	LayeredImage      *LayeredSummary                          `json:"layered_image,omitempty"`
	Palette           []PaletteColor                           `json:"palette"`
	Favorite          bool                                     `json:"is_favorite"`
	CreatedAt         time.Time                                `json:"created_at"`
	DeletedAt         *time.Time                               `json:"deleted_at"`
	PurgeAfter        *time.Time                               `json:"purge_after"`
	GroupIDs          []string                                 `json:"group_ids"`
	TagIDs            []string                                 `json:"tag_ids"`
	ID                string                                   `json:"id"`
	Title             string                                   `json:"title"`
	Description       string                                   `json:"description"`
	Kind              string                                   `json:"kind"`
	Revision          creativeops.Revision                     `json:"revision"`
	ContentID         string                                   `json:"content_id"`
	ContentRevisionID string                                   `json:"content_revision_id"`
	Content           *creativecontent.Revision                `json:"content,omitempty"`
	Character         *CharacterBrief                          `json:"character,omitempty"`
	Pose              *creativecontent.PoseBrief               `json:"pose,omitempty"`
	Unavailable       bool                                     `json:"unavailable"`
	Rating            *float64                                 `json:"rating"`
	Assembly          *creativecontent.AssemblyBrief           `json:"assembly,omitempty"`
	AssemblyModels    *map[string]creativecontent.ModelSummary `json:"assembly_models,omitempty"`
}

func CreateAsset(ctx context.Context, scope store.AccountScope, command creativeops.Command) (creativeops.Receipt, error) {
	return (creativeops.Executor{}).Run(ctx, scope, creativeops.Operation{
		Key: "library.create_asset", Capability: "manual_write",
		Validate: func(raw json.RawMessage) error {
			var in CreateAssetInput
			if err := creativeops.Decode(raw, &in); err != nil {
				return err
			}
			if strings.TrimSpace(in.Title) == "" || utf8.RuneCountInString(in.Title) > 200 || utf8.RuneCountInString(in.Description) > DescriptionLimit {
				return creativeops.ErrValidation
			}
			return creativecontent.Validate(in.Content)
		},
		Apply: func(ctx context.Context, tx store.TxAccountScope, raw json.RawMessage) (creativeops.Outcome, error) {
			var in CreateAssetInput
			if err := creativeops.Decode(raw, &in); err != nil {
				return creativeops.Outcome{}, err
			}
			revision, err := lockLibrary(ctx, tx)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			id := "ccas_" + uuid.NewString()
			content, err := creativecontent.WriteAndRetain(ctx, tx, in.Content, "", nil, func(r creativecontent.Revision) error {
				return tx.Insert(ctx, "creative_assets", []string{"id", "kind", "title", "normalized_title", "description", "content_id", "content_revision_id", "source_url"}, id, r.Kind, in.Title, textindex.Normalize(in.Title), in.Description, r.ContentID, r.ID, in.Content.Payload.URL)
			})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			mapping, err := organizeNew(ctx, tx, id, in.GroupIDs, in.TagIDs, in.NewTags)
			if err != nil {
				return creativeops.Outcome{}, err
			}
			if err = indexAsset(ctx, tx, Asset{ID: id, Title: in.Title, Description: in.Description, Revision: 1}, in.Content.Payload); err != nil {
				return creativeops.Outcome{}, err
			}
			if _, err := tx.Update(ctx, "creative_library_settings", "library_revision=library_revision+1", ""); err != nil {
				return creativeops.Outcome{}, err
			}
			body, err := json.Marshal(AssetResult{TagMapping: mapping.Mapping, TagsCreated: mapping.Created, TagsReused: mapping.Reused, Title: in.Title, Description: in.Description, ID: id, Revision: 1, ContentRevisionID: content.ID, LibraryRevision: revision + 1})
			if err != nil {
				return creativeops.Outcome{}, err
			}
			v := creativeops.Revision(1)
			return creativeops.Outcome{HTTPStatus: 201, Response: body, ResultKind: "asset", ResultID: &id, ResultRevision: &v}, nil
		}}, command)
}

func lockLibrary(ctx context.Context, tx store.TxAccountScope) (creativeops.Revision, error) {
	// The account writer barrier precedes this port; only the first writer creates the root.
	exists, err := tx.Exists(ctx, "creative_library_settings", "")
	if err != nil {
		return 0, err
	}
	if !exists {
		if err := tx.Insert(ctx, "creative_library_settings", []string{"revision"}, int64(1)); err != nil {
			return 0, err
		}
	}
	var revision int64
	if err := tx.QueryRowForUpdate(ctx, "creative_library_settings", "library_revision", "").Scan(&revision); err != nil {
		return 0, err
	}
	return creativeops.Revision(revision), nil
}

// LockLibraryInTx takes the library root lock for callers that must order it
// before upload/candidate and canvas locks.
func LockLibraryInTx(ctx context.Context, tx store.TxAccountScope) (creativeops.Revision, error) {
	return lockLibrary(ctx, tx)
}

// ImportTarget is the library-side description of a media publication target.
type ImportTarget struct {
	Title       string   `json:"title"`
	Description string   `json:"description,omitempty"`
	GroupIDs    []string `json:"group_ids,omitempty"`
	TagIDs      []string `json:"tag_ids,omitempty"`
	NewTags     []NewTag `json:"new_tags,omitempty"`
	Favorite    bool     `json:"is_favorite,omitempty"`
}

// ValidateImportTarget checks static field rules before any lock is taken.
func ValidateImportTarget(t ImportTarget) error {
	if strings.TrimSpace(t.Title) == "" || utf8.RuneCountInString(t.Title) > 200 || utf8.RuneCountInString(t.Description) > DescriptionLimit || len(t.NewTags) > 50 {
		return creativeops.ErrValidation
	}
	if _, err := uniqueIDs(t.GroupIDs, 100); err != nil {
		return err
	}
	_, err := uniqueIDs(t.TagIDs, 50)
	return err
}

// ValidateImportTargetInTx verifies that referenced groups/tags still exist
// under the library lock; publication re-runs it before creating the asset.
func ValidateImportTargetInTx(ctx context.Context, tx store.TxAccountScope, t ImportTarget) error {
	if err := ValidateImportTarget(t); err != nil {
		return err
	}
	if _, err := lockLibrary(ctx, tx); err != nil {
		return err
	}
	for _, g := range t.GroupIDs {
		if err := requireEntity(ctx, tx, "creative_asset_groups", g); err != nil {
			return err
		}
	}
	for _, id := range t.TagIDs {
		if err := requireEntity(ctx, tx, "creative_tags", id); err != nil {
			return err
		}
	}
	return nil
}

// CreateFromRevisionInTx creates an asset for an already retained, usable
// revision inside the caller's operation. The caller has locked the library
// root and verified the revision's usage; this never writes a second receipt.
func CreateFromRevisionInTx(ctx context.Context, tx store.TxAccountScope, r creativecontent.Revision, t ImportTarget) (AssetResult, error) {
	if r.Kind == creativecontent.CharacterKind || r.Kind == creativecontent.PoseKind {
		return AssetResult{}, creativeops.ErrValidation
	}
	if err := ValidateImportTarget(t); err != nil {
		return AssetResult{}, err
	}
	revision, err := lockLibrary(ctx, tx)
	if err != nil {
		return AssetResult{}, err
	}
	return createAssetFromRevision(ctx, tx, r, t, revision)
}

func createAssetFromRevision(ctx context.Context, tx store.TxAccountScope, r creativecontent.Revision, t ImportTarget, revision creativeops.Revision) (AssetResult, error) {
	id := "ccas_" + uuid.NewString()
	if err := tx.Insert(ctx, "creative_assets", []string{"id", "kind", "title", "normalized_title", "description", "content_id", "content_revision_id", "source_url", "is_favorite"}, id, r.Kind, t.Title, textindex.Normalize(t.Title), t.Description, r.ContentID, r.ID, r.Payload.URL, t.Favorite); err != nil {
		return AssetResult{}, err
	}
	mapping, err := organizeNew(ctx, tx, id, t.GroupIDs, t.TagIDs, t.NewTags)
	if err != nil {
		return AssetResult{}, err
	}
	if err = indexAsset(ctx, tx, Asset{ID: id, Title: t.Title, Description: t.Description, Revision: 1}, r.Payload); err != nil {
		return AssetResult{}, err
	}
	if _, err := tx.Update(ctx, "creative_library_settings", "library_revision=library_revision+1", ""); err != nil {
		return AssetResult{}, err
	}
	return AssetResult{TagMapping: mapping.Mapping, TagsCreated: mapping.Created, TagsReused: mapping.Reused, Title: t.Title, Description: t.Description, ID: id, Revision: 1, ContentRevisionID: r.ID, LibraryRevision: revision + 1}, nil
}

// SaveRevisionInTx files a canvas revision into the library. A live asset
// already pinned to the same revision only gains the chosen groups and tags,
// so saving the same picture twice never duplicates it.
func SaveRevisionInTx(ctx context.Context, tx store.TxAccountScope, r creativecontent.Revision, t ImportTarget) (AssetResult, error) {
	if r.Kind == creativecontent.CharacterKind || r.Kind == creativecontent.PoseKind {
		return AssetResult{}, creativeops.ErrValidation
	}
	if err := ValidateImportTarget(t); err != nil {
		return AssetResult{}, err
	}
	revision, err := lockLibrary(ctx, tx)
	if err != nil {
		return AssetResult{}, err
	}
	a, err := scanAsset(tx.QueryRowForUpdate(ctx, "creative_assets", assetColumns, "content_revision_id=$2 AND deleted_at IS NULL", r.ID))
	if errors.Is(err, ErrNotFound) {
		return CreateFromRevisionInTx(ctx, tx, r, t)
	}
	if err != nil {
		return AssetResult{}, err
	}
	before, err := relationCount(ctx, tx, a.ID)
	if err != nil {
		return AssetResult{}, err
	}
	mapping, err := organizeExisting(ctx, tx, a.ID, t.GroupIDs, t.TagIDs, t.NewTags)
	if err != nil {
		return AssetResult{}, err
	}
	after, err := relationCount(ctx, tx, a.ID)
	if err != nil {
		return AssetResult{}, err
	}
	if after != before {
		if _, err := tx.Update(ctx, "creative_assets", "revision=revision+1,updated_at=clock_timestamp()", "id=$2", a.ID); err != nil {
			return AssetResult{}, err
		}
		a.Revision++
		if _, err := tx.Update(ctx, "creative_asset_search", "asset_revision=$2", "asset_id=$3", a.Revision, a.ID); err != nil {
			return AssetResult{}, err
		}
		if _, err := tx.Update(ctx, "creative_library_settings", "library_revision=library_revision+1", ""); err != nil {
			return AssetResult{}, err
		}
		revision++
	}
	return AssetResult{TagMapping: mapping.Mapping, TagsCreated: mapping.Created, TagsReused: mapping.Reused, Title: a.Title, Description: a.Description, ID: a.ID, Revision: a.Revision, ContentRevisionID: r.ID, LibraryRevision: revision, Reused: true}, nil
}

// FindModelAssetInTx returns the content revision of the live model asset
// copied from source with exactly these materials (JSON equality, key order
// aside), if there is one. The caller holds the library root lock, so the
// answer holds until it commits. It reads the model assets first and then
// only their revisions, never the account's other content (every scene
// revision is a content revision too), so its cost follows the library.
func FindModelAssetInTx(ctx context.Context, tx store.TxAccountScope, source string, materials json.RawMessage) (string, bool, error) {
	rows, err := tx.Query(ctx, "creative_assets", "content_revision_id", "kind='model' AND deleted_at IS NULL")
	if err != nil {
		return "", false, err
	}
	defer rows.Close()
	var revisions []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return "", false, err
		}
		revisions = append(revisions, id)
	}
	if err := rows.Err(); err != nil || len(revisions) == 0 {
		return "", false, err
	}
	var id string
	err = tx.QueryRow(ctx, "creative_content_revisions", "id", "id=ANY($2) AND payload->'model'->>'source_revision_id'=$3 AND payload->'model'->'materials'=$4::jsonb",
		revisions, source, string(materials)).Scan(&id)
	if errors.Is(err, store.ErrNoRows) {
		return "", false, nil
	}
	return id, err == nil, err
}

// FindMaterialAssetsInTx returns the content revisions of the live material
// assets whose slot is exactly this one (JSON equality, key order aside),
// sorted; where the slot came from is no part of it. Like FindModelAssetInTx
// it reads the material assets first, under the caller's library root lock.
// Several can match (a copy made while another could not be shown): the
// caller takes the first it can still use.
func FindMaterialAssetsInTx(ctx context.Context, tx store.TxAccountScope, slot json.RawMessage) ([]string, error) {
	revisions, err := queryStrings(ctx, tx, "creative_assets", "content_revision_id", "kind='material' AND deleted_at IS NULL")
	if err != nil || len(revisions) == 0 {
		return nil, err
	}
	hits, err := queryStrings(ctx, tx, "creative_content_revisions", "id", "id=ANY($2) AND payload->'material'->'slot'=$3::jsonb", revisions, string(slot))
	slices.Sort(hits)
	return hits, err
}

// FindAssemblyAssetsInTx returns the content revisions of live assembly assets
// with the exact normalized content_hash, sorted. Follows the holder-first
// query shape: read live assembly assets first, then filter their revisions by PK.
func FindAssemblyAssetsInTx(ctx context.Context, tx store.TxAccountScope, contentHash string) ([]string, error) {
	revisions, err := queryStrings(ctx, tx, "creative_assets", "content_revision_id", "kind=$2 AND deleted_at IS NULL", creativecontent.AssemblyKind)
	if err != nil || len(revisions) == 0 {
		return nil, err
	}
	hits, err := queryStrings(ctx, tx, "creative_content_revisions", "id", "id=ANY($2) AND payload->'assembly'->>'content_hash'=$3", revisions, contentHash)
	slices.Sort(hits)
	return hits, err
}

// queryStrings reads one text column of the matching rows.
func queryStrings(ctx context.Context, tx store.TxAccountScope, table, column, cond string, args ...any) ([]string, error) {
	rows, err := tx.Query(ctx, table, column, cond, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// ResolveAssetsInTx locks the library and selected asset before canvas locks.
// It fixes identity/revision only; the canvas checks content usage after taking
// its project/canvas locks, preserving the library -> canvas -> content order.
func ResolveAssetsInTx(ctx context.Context, tx store.TxAccountScope, ref AssetReference) (Asset, error) {
	if ref.ID == "" || ref.Revision < 1 || ref.ContentRevisionID == "" {
		return Asset{}, creativeops.ErrValidation
	}
	if _, err := lockLibrary(ctx, tx); err != nil {
		return Asset{}, err
	}
	a, err := scanAsset(tx.QueryRowForUpdate(ctx, "creative_assets", assetColumns, "id=$2 AND deleted_at IS NULL", ref.ID))
	if err != nil {
		return Asset{}, err
	}
	if a.Revision != ref.Revision || a.ContentRevisionID != ref.ContentRevisionID {
		return Asset{}, ErrVersionConflict
	}
	return a, nil
}

const assetColumns = "id,title,description,kind,revision,content_id,content_revision_id,is_favorite,created_at,deleted_at,purge_after,rating_halves"

func scanAsset(row store.Row) (Asset, error) {
	a := Asset{GroupIDs: []string{}, TagIDs: []string{}, Palette: []PaletteColor{}}
	var revision int64
	var halves *int16
	err := row.Scan(&a.ID, &a.Title, &a.Description, &a.Kind, &revision, &a.ContentID, &a.ContentRevisionID, &a.Favorite, &a.CreatedAt, &a.DeletedAt, &a.PurgeAfter, &halves)
	if errors.Is(err, store.ErrNoRows) {
		return Asset{}, ErrNotFound
	}
	a.Revision = creativeops.Revision(revision)
	if halves != nil {
		r := float64(*halves) / 2
		a.Rating = &r
	}
	return a, err
}
func GetAsset(ctx context.Context, scope store.AccountScope, id string) (Asset, error) {
	var a Asset
	err := scope.WithReadSnapshot(ctx, func(tx store.ReadTxAccountScope) error {
		if err := tx.RequireCreativeRead(ctx); err != nil {
			return err
		}
		var err error
		a, err = scanAsset(tx.QueryRow(ctx, "creative_assets", assetColumns, "id=$2", id))
		if err != nil {
			return err
		}
		if err = attachRelations(ctx, tx, &a); err != nil {
			return err
		}
		r, err := creativecontent.ReadInSnapshot(ctx, tx, a.ContentRevisionID, "display")
		if errors.Is(err, creativecontent.ErrUsageDenied) {
			a.Unavailable = true
			return nil
		}
		if err != nil {
			return err
		}
		if r.ContentID != a.ContentID || r.Kind != a.Kind {
			return creativecontent.ErrMissingRoot
		}
		r = creativecontent.WithoutModelCode(r)
		a.Content = &r
		a.Character = characterBrief(r.Payload.Character)
		if brief, ok := creativecontent.PoseBriefOf(r.Payload); ok {
			a.Pose = &brief
		}
		if brief, ok := creativecontent.AssemblyBriefOf(r.Payload); ok {
			a.Assembly = &brief
		}
		if a.Kind == creativecontent.AssemblyKind {
			summaries, err := creativecontent.ReadModelSummaries(ctx, tx, creativecontent.AssemblyModelRevisionIDs(r.Payload))
			if err != nil {
				return err
			}
			a.AssemblyModels = &summaries
		}
		items := []Asset{a}
		if err = attachLayered(ctx, tx, items); err != nil {
			return err
		}
		err = attachPalettes(ctx, tx, items)
		a = items[0]
		return err
	})
	if err != nil {
		return Asset{}, err
	}
	return a, nil
}
