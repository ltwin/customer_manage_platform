package store

import "context"

// AdvanceImagePreview updates the pointer only if the upload rendered a newer
// revision. Its caller holds the document lock and consumes the staged upload
// in this transaction, including when an older preview arrives late.
func (sc TxAccountScope) AdvanceImagePreview(ctx context.Context, doc string, revision int64, content string) (current int64, applied bool, err error) {
	if sc.AccountID() == "" {
		return 0, false, ErrEmptyAccountScope
	}
	result, err := sc.scope.execRunner().Exec(ctx, `INSERT INTO creative_image_document_previews
	 (account_id,document_id,rendered_revision,preview_content_revision_id)
	 VALUES ($1,$2,$3,$4) ON CONFLICT (account_id,document_id) DO UPDATE
	 SET rendered_revision=excluded.rendered_revision,preview_content_revision_id=excluded.preview_content_revision_id
	 WHERE excluded.rendered_revision>creative_image_document_previews.rendered_revision`, sc.AccountID(), doc, revision, content)
	if err != nil {
		return 0, false, err
	}
	if result.RowsAffected() == 1 {
		// A save can beat the editor's asynchronous preview upload. Only
		// backfill assets showing this picture (directory-only edits share it).
		_, err = sc.scope.execRunner().Exec(ctx, `WITH updated AS (
          UPDATE creative_layered_assets la SET preview_id=$4
          WHERE la.account_id=$1 AND la.source_document_id=$2
            AND $3 BETWEEN la.picture_revision AND la.source_revision AND la.preview_id IS NULL
          RETURNING la.asset_id)
          INSERT INTO creative_layered_asset_refs (account_id,asset_id,content_revision_id)
          SELECT $1,asset_id,$4 FROM updated ON CONFLICT DO NOTHING`, sc.AccountID(), doc, revision, content)
		return revision, true, err
	}
	err = sc.QueryRow(ctx, "creative_image_document_previews", "rendered_revision", "document_id=$2", doc).Scan(&current)
	return current, false, err
}
