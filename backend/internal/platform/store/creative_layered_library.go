package store

import "context"

// RetainLayeredAsset copies only immutable references and document-scoped
// descriptors. The caller holds the source head through asset creation.
func (sc TxAccountScope) RetainLayeredAsset(ctx context.Context, asset, doc string, rev int64) error {
	if sc.AccountID() == "" {
		return ErrEmptyAccountScope
	}
	for _, stmt := range []string{
		`INSERT INTO creative_layered_asset_manifests
 SELECT DISTINCT account_id,$2,manifest_id FROM creative_image_document_manifests
 WHERE account_id=$1 AND document_id=$3 AND revision=$4`,
		`INSERT INTO creative_layered_asset_refs
 SELECT account_id,$2,content_revision_id FROM creative_document_content_refs
 WHERE account_id=$1 AND document_id=$3 AND revision=$4
 UNION SELECT account_id,$2,preview_id FROM creative_layered_assets
 WHERE account_id=$1 AND asset_id=$2 AND preview_id IS NOT NULL`,
		`INSERT INTO creative_layered_asset_paint
 SELECT DISTINCT h.account_id,$2,h.source_id,s.definition FROM creative_image_document_paint h
 JOIN creative_image_paint_sources s ON s.account_id=h.account_id AND s.id=h.source_id AND s.document_id=h.document_id
 WHERE h.account_id=$1 AND h.document_id=$3 AND h.revision=$4`,
	} {
		if _, err := sc.scope.execRunner().Exec(ctx, stmt, sc.AccountID(), asset, doc, rev); err != nil {
			return err
		}
	}
	return nil
}
