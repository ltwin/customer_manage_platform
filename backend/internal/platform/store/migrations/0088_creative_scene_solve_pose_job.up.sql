ALTER TABLE creative_scene_jobs DROP CONSTRAINT creative_scene_jobs_kind_check;
ALTER TABLE creative_scene_jobs ADD CONSTRAINT creative_scene_jobs_kind_check
    CHECK (kind IN ('bake_model','render_view','export_shots','solve_pose'));

ALTER TABLE creative_agent_tool_tasks DROP CONSTRAINT creative_agent_tool_tasks_tool_key_check;
ALTER TABLE creative_agent_tool_tasks ADD CONSTRAINT creative_agent_tool_tasks_tool_key_check
    CHECK (tool_key IN ('generate_node','compress_image','write_model','render_view','export_shots','pose_character'));

DROP TRIGGER creative_scene_jobs_tool_task ON creative_scene_jobs;
CREATE TRIGGER creative_scene_jobs_tool_task AFTER UPDATE ON creative_scene_jobs
    FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state)
    EXECUTE FUNCTION mark_creative_agent_tool_task('write_model','render_view','export_shots','pose_character');
