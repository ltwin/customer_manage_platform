ALTER TABLE creative_image_agent_reads
    DROP COLUMN read_token, DROP COLUMN entries_read, DROP COLUMN plan_id,
    DROP COLUMN resolution_id, DROP COLUMN next_event, DROP COLUMN delivered_by,
    DROP COLUMN projection_digest;
DROP INDEX image_recent_decisions;
ALTER TABLE creative_image_collaboration_events DROP COLUMN decision_actor_run_id;
ALTER TABLE creative_image_actions DROP COLUMN agent_intent;
