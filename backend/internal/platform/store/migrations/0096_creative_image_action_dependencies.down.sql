-- Losing these dependencies could make a historical inverse look safe.
DO $$
BEGIN
    IF EXISTS (SELECT FROM creative_image_actions WHERE hard_reads IS NOT NULL OR field_writes IS NOT NULL) THEN
        RAISE EXCEPTION 'cannot discard image action dependencies';
    END IF;
END $$;
ALTER TABLE creative_image_actions DROP COLUMN field_writes, DROP COLUMN hard_reads;
