DO $$
BEGIN
    IF EXISTS (SELECT FROM creative_image_edit_inputs WHERE run_id IS NOT NULL)
        OR EXISTS (SELECT FROM creative_image_agent_reads)
        OR EXISTS (SELECT FROM creative_image_edit_plans) THEN
        RAISE EXCEPTION 'cannot discard image agent read or edit grants';
    END IF;
END $$;
DROP TABLE creative_image_edit_plans;
DROP TABLE creative_image_agent_reads;
ALTER TABLE creative_image_edit_inputs DROP COLUMN run_id;
