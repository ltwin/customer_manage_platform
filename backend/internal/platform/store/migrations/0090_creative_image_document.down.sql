DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM creative_contents WHERE kind='layered_image')
        OR EXISTS (SELECT 1 FROM creative_image_tiles)
        OR EXISTS (SELECT 1 FROM creative_image_tile_uploads)
        OR EXISTS (SELECT 1 FROM creative_image_manifests)
        OR EXISTS (SELECT 1 FROM creative_image_document_previews) THEN
        RAISE EXCEPTION 'cannot roll back image document storage while image data exists';
    END IF;
END $$;

DROP TABLE creative_image_document_previews, creative_image_document_manifests, creative_image_manifest_tiles,
    creative_image_manifests, creative_image_tile_uploads, creative_image_tiles;
ALTER TABLE creative_contents DROP CONSTRAINT creative_contents_kind_check;
ALTER TABLE creative_contents ADD CONSTRAINT creative_contents_kind_check
    CHECK (kind IN ('text','link','image','video','audio','scene','model','material','character','pose'));
