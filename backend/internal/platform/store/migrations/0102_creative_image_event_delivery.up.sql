-- A published tool result is only an offer. Its contiguous prefix becomes
-- evidence when a model request carrying that projection succeeds.
ALTER TABLE creative_image_agent_reads
    ADD COLUMN projection_digest text,
    ADD COLUMN delivered_by text,
    ADD COLUMN next_event bigint CHECK (next_event BETWEEN 0 AND event_seq),
    ADD COLUMN resolution_id text,
    ADD COLUMN plan_id text,
    ADD COLUMN entries_read integer CHECK (entries_read >= 0),
    ADD COLUMN read_token text,
    ADD FOREIGN KEY (account_id,delivered_by) REFERENCES creative_agent_steps(account_id,id) ON DELETE CASCADE;
CREATE INDEX image_read_cursor ON creative_image_agent_reads(account_id,document_id,run_id,next_event DESC)
    WHERE delivered_by IS NOT NULL;
CREATE INDEX image_read_plan ON creative_image_agent_reads(account_id,run_id,plan_id,entries_read DESC)
    WHERE plan_id IS NOT NULL;

-- Preserve exact rejected intents independently of context summarization.
ALTER TABLE creative_image_actions ADD COLUMN agent_intent text;
CREATE INDEX image_action_intent ON creative_image_actions(account_id,document_id,agent_intent)
    WHERE agent_intent IS NOT NULL;
ALTER TABLE creative_image_collaboration_events ADD COLUMN decision_actor_run_id text;
CREATE INDEX image_recent_decisions ON creative_image_collaboration_events(account_id,document_id,seq DESC)
    WHERE decision_run_id IS NOT NULL OR resolution_id IS NOT NULL;
