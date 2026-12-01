package creativelibrary

import (
	"context"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// CreateFromPoseRevisionInTx files a new pose under the caller's library lock.
func CreateFromPoseRevisionInTx(ctx context.Context, tx store.TxAccountScope, r creativecontent.Revision, target ImportTarget, libraryRevision creativeops.Revision) (AssetResult, error) {
	if r.Kind != creativecontent.PoseKind || r.Payload.Pose == nil {
		return AssetResult{}, creativeops.ErrValidation
	}
	if err := ValidateImportTarget(target); err != nil {
		return AssetResult{}, err
	}
	return createAssetFromRevision(ctx, tx, r, target, libraryRevision)
}

// LockPoseAssetForRevisionInTx checks the current asset under the library lock.
func LockPoseAssetForRevisionInTx(ctx context.Context, tx store.TxAccountScope, id string, expected creativeops.Revision) (Asset, error) {
	a, err := scanAsset(tx.QueryRowForUpdate(ctx, "creative_assets", assetColumns, "id=$2", id))
	if err != nil {
		return Asset{}, err
	}
	switch {
	case a.Kind != creativecontent.PoseKind:
		return Asset{}, &creativeops.FieldError{Err: creativeops.ErrValidation, Op: -1, Path: "asset_id", Message: "只能为姿态资产保存新版本"}
	case a.DeletedAt != nil:
		return Asset{}, ErrTrashed
	case a.Revision != expected:
		return Asset{}, ErrVersionConflict
	}
	return a, nil
}

// UpdatePoseRevisionInTx advances the locked pose asset and its search projection.
func UpdatePoseRevisionInTx(ctx context.Context, tx store.TxAccountScope, a Asset, r creativecontent.Revision, libraryRevision creativeops.Revision) (AssetResult, error) {
	if a.Kind != creativecontent.PoseKind || r.Kind != a.Kind || r.ContentID != a.ContentID || r.Payload.Pose == nil {
		return AssetResult{}, creativeops.ErrValidation
	}
	n, err := tx.Update(ctx, "creative_assets", "content_revision_id=$2,revision=revision+1,updated_at=clock_timestamp()",
		"id=$3 AND revision=$4 AND deleted_at IS NULL", r.ID, a.ID, int64(a.Revision))
	if err != nil {
		return AssetResult{}, err
	}
	if n != 1 {
		return AssetResult{}, ErrVersionConflict
	}
	a.Revision++
	if err := indexAsset(ctx, tx, a, r.Payload); err != nil {
		return AssetResult{}, err
	}
	if _, err := tx.Update(ctx, "creative_library_settings", "library_revision=library_revision+1", ""); err != nil {
		return AssetResult{}, err
	}
	return AssetResult{
		ID: a.ID, Revision: a.Revision, ContentRevisionID: r.ID, LibraryRevision: libraryRevision + 1,
		Title: a.Title, Description: a.Description, TagMapping: map[string]string{},
		TagsCreated: []TagFact{}, TagsReused: []TagFact{},
	}, nil
}
