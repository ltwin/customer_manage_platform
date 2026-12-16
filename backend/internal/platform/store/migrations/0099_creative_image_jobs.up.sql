ALTER TABLE creative_agent_tool_tasks DROP CONSTRAINT creative_agent_tool_tasks_tool_key_check;
ALTER TABLE creative_agent_tool_tasks ADD CONSTRAINT creative_agent_tool_tasks_tool_key_check
 CHECK(tool_key IN ('generate_node','compress_image','write_model','render_view','export_shots','pose_character',
 'edit_image_doc','paint_image','transform_image_layer','inspect_image','export_image'));

CREATE TABLE creative_image_jobs (
 account_id text NOT NULL, id text NOT NULL, project_id text NOT NULL, canvas_id text NOT NULL,
 document_id text NOT NULL, node_id text NOT NULL, run_id text NOT NULL, tool_step_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('edit_image_doc','transform_image_layer','inspect_image','export_image','paint_image')),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','failed','expired','cancelled')),
 revision bigint NOT NULL CHECK(revision>0),
 expected jsonb NOT NULL CHECK(jsonb_typeof(expected)='object'),
 input jsonb NOT NULL CHECK(jsonb_typeof(input)='object'),
 lease_generation bigint NOT NULL DEFAULT 0 CHECK(lease_generation>=0),
 session_id text, lease_hash bytea, lease_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 deadline_at timestamptz NOT NULL,
 finished_at timestamptz, result jsonb CHECK(jsonb_typeof(result)='object'), completion_hash bytea,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,tool_step_id),
 FOREIGN KEY(account_id,run_id) REFERENCES creative_agent_runs(account_id,id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,tool_step_id) REFERENCES creative_agent_steps(account_id,id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,document_id,revision) REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
 CHECK(deadline_at<=created_at+interval '10 minutes' AND lease_until<=deadline_at),
 CHECK((state='running' AND num_nonnulls(session_id,lease_hash,lease_until)=3 AND lease_generation>0)
    OR (state<>'running' AND num_nonnulls(session_id,lease_hash,lease_until)=0)),
 CHECK((state IN ('queued','running') AND num_nonnulls(finished_at,result,completion_hash)=0)
    OR (state NOT IN ('queued','running') AND finished_at IS NOT NULL AND result IS NOT NULL))
);
CREATE INDEX image_jobs_claim ON creative_image_jobs(account_id,canvas_id,state,created_at,id);
CREATE INDEX image_jobs_doc ON creative_image_jobs(account_id,document_id,run_id,finished_at);
CREATE INDEX image_jobs_deadline ON creative_image_jobs(deadline_at,id) WHERE state IN ('queued','running');
CREATE INDEX image_jobs_lease ON creative_image_jobs(lease_until,id) WHERE state='running';
CREATE TRIGGER creative_image_jobs_tool_task AFTER UPDATE ON creative_image_jobs
 FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('succeeded','failed','cancelled','expired'))
 EXECUTE FUNCTION mark_creative_agent_tool_task('edit_image_doc','paint_image','transform_image_layer','inspect_image','export_image');
