DO $$
BEGIN
    IF EXISTS (SELECT FROM creative_image_resolutions) OR EXISTS (SELECT FROM creative_image_collaboration_events WHERE resolution_id IS NOT NULL) THEN
        RAISE EXCEPTION 'cannot discard image resolutions';
    END IF;
END $$;
ALTER TABLE creative_image_collaboration_events DROP COLUMN resolution_id;
DROP TABLE creative_image_resolutions;
