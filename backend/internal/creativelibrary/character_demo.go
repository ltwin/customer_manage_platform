//go:build shootdemo

package creativelibrary

import (
	"context"
	"errors"

	"github.com/samson/customer-manage-platform/backend/internal/creativecontent"
	"github.com/samson/customer-manage-platform/backend/internal/platform/creativeops"
	"github.com/samson/customer-manage-platform/backend/internal/platform/store"
)

// NormalizeProjectCharacter uses the same IP aliases as the asset editor.
func NormalizeProjectCharacter(in creativecontent.CharacterPayload) (creativecontent.CharacterPayload, error) {
	return normalizeLibraryCharacter(in)
}

// FileProjectCharacterInTx adds a library root for the exact canvas revision.
// The caller already holds the library lock. Never replace a library revision.
func FileProjectCharacterInTx(ctx context.Context, tx store.TxAccountScope, r creativecontent.Revision, libraryRevision creativeops.Revision) (AssetResult, error) {
	if r.Kind != creativecontent.CharacterKind || r.Payload.Character == nil {
		return AssetResult{}, ErrNotCharacter
	}
	var current, asset string
	err := tx.QueryRow(ctx, "creative_assets", "id,content_revision_id", "kind='character' AND content_id=$2 AND deleted_at IS NULL", r.ContentID).Scan(&asset, &current)
	if err == nil {
		if current != r.ID {
			return AssetResult{}, ErrVersionConflict
		}
		return AssetResult{ID: asset, ContentRevisionID: r.ID, LibraryRevision: libraryRevision, Reused: true}, nil
	}
	if !errors.Is(err, store.ErrNoRows) {
		return AssetResult{}, err
	}
	title := characterTitle(*r.Payload.Character)
	return createAssetFromRevision(ctx, tx, r, ImportTarget{Title: title}, libraryRevision)
}
