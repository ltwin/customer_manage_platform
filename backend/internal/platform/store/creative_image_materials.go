package store

import "context"

// Under the existing GC write barrier, verify ownership rather than inferring
// liveness from the current directory. A missing document ref would otherwise
// make a retained historical image look like an orphan. Source assets are
// deliberately absent: replacing or removing them is a normal operation.
func (tx TxAccountScope) checkImageMaterialReferences(ctx context.Context) error {
	if tx.AccountID() == "" {
		return ErrEmptyAccountScope
	}
	const query = `
 WITH revisions AS (
   SELECT r.account_id,r.document_id,r.revision,
     c.payload->'layered_image'->'composition' AS header,
     c.payload->'layered_image'->'source_origin'->>'initial_content_revision_id' AS origin
   FROM creative_document_revisions r
   LEFT JOIN creative_content_revisions c ON (c.account_id,c.id)=(r.account_id,r.content_revision_id)
   WHERE r.account_id=$1 AND r.unit_revs ? 'cg:materials'
 ), members AS (
   SELECT s.document_id, s.root_id, e.value->>'content_revision_id' AS image
   FROM creative_image_material_sets s CROSS JOIN LATERAL jsonb_each(s.body) e
   WHERE s.account_id=$1
 )
 SELECT EXISTS(
   SELECT FROM revisions r
   LEFT JOIN creative_image_document_materials h USING(account_id,document_id,revision)
   LEFT JOIN creative_image_material_sets s USING(account_id,document_id,root_id)
   WHERE s.root_id IS NULL OR (r.header->>'version') IS DISTINCT FROM '1'
      OR (r.header->>'materials_root_id') IS DISTINCT FROM s.root_id::text
   UNION ALL
   SELECT FROM creative_image_document_materials h
    WHERE h.account_id=$1 AND NOT EXISTS(SELECT FROM revisions r WHERE (r.document_id,r.revision)=(h.document_id,h.revision))
   UNION ALL
   SELECT FROM creative_image_material_sets s
    WHERE s.account_id=$1 AND NOT EXISTS(SELECT FROM creative_image_document_materials h
      WHERE h.account_id=$1 AND (h.document_id,h.root_id)=(s.document_id,s.root_id))
   UNION ALL
   SELECT FROM (
     SELECT h.document_id,h.revision,m.image FROM creative_image_document_materials h
       JOIN members m USING(document_id,root_id) WHERE h.account_id=$1
     UNION ALL SELECT document_id,revision,origin FROM revisions WHERE origin IS NOT NULL
   ) required
   LEFT JOIN creative_document_content_refs f ON f.account_id=$1
     AND (f.document_id,f.revision,f.content_revision_id)=(required.document_id,required.revision,required.image)
   WHERE f.content_revision_id IS NULL
 )`
	var broken bool
	if err := tx.scope.execRunner().QueryRow(ctx, query, tx.AccountID()).Scan(&broken); err != nil {
		return err
	}
	if broken {
		return ErrCreativeTextReferences
	}
	return nil
}
