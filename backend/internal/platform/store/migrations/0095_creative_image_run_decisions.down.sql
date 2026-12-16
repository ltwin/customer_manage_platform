DO $$
BEGIN
    IF EXISTS (SELECT FROM creative_image_run_steps)
       OR EXISTS (SELECT FROM creative_image_collaboration_events WHERE decision_run_id IS NOT NULL) THEN
        RAISE EXCEPTION 'cannot discard image run decisions or adoption rights';
    END IF;
END $$;
DROP TABLE creative_image_run_steps;
ALTER TABLE creative_image_collaboration_events DROP COLUMN decision_run_id,
    DROP COLUMN decision_scope, DROP COLUMN target_action_ids;
