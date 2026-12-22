-- Do not lose the only representation of a directory, including old revisions.
DO $$
BEGIN
 IF EXISTS(SELECT FROM creative_image_agent_reads WHERE material_read IS NOT NULL) OR
    EXISTS(SELECT FROM creative_image_material_sets) OR
    EXISTS(SELECT FROM creative_image_document_materials) OR
    EXISTS(SELECT FROM creative_document_revisions WHERE unit_revs ? 'cg:materials') THEN
  RAISE EXCEPTION 'Restore a compatible service. Image material revisions are still in use.';
 END IF;
END $$;
DROP INDEX creative_image_material_revisions;
DROP TABLE creative_image_document_materials, creative_image_material_sets;

ALTER TABLE creative_image_agent_reads DROP COLUMN material_read;
