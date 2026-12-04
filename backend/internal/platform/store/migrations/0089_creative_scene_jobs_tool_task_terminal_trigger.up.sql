DROP TRIGGER creative_scene_jobs_tool_task ON creative_scene_jobs;
CREATE TRIGGER creative_scene_jobs_tool_task AFTER UPDATE ON creative_scene_jobs
    FOR EACH ROW
    WHEN (
        OLD.state IS DISTINCT FROM NEW.state
        AND NEW.state IN ('succeeded', 'failed', 'cancelled', 'expired')
    )
    EXECUTE FUNCTION mark_creative_agent_tool_task('write_model', 'render_view', 'export_shots', 'pose_character');
