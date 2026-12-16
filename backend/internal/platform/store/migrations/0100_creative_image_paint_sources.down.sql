DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM creative_image_paint_sources) THEN
        RAISE EXCEPTION 'cannot remove retained image paint sources';
    END IF;
END $$;
DROP VIEW creative_image_paint_details;
DROP INDEX creative_image_paint_protection;
DROP TABLE creative_image_document_paint;
DROP FUNCTION collect_image_paint_source();
DROP TABLE creative_image_paint_sources;
