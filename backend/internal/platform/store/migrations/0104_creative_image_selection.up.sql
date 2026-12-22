ALTER TABLE creative_agent_tool_tasks DROP CONSTRAINT creative_agent_tool_tasks_tool_key_check;
ALTER TABLE creative_agent_tool_tasks ADD CONSTRAINT creative_agent_tool_tasks_tool_key_check
 CHECK(tool_key IN ('generate_node','compress_image','write_model','render_view','export_shots','pose_character',
 'edit_image_doc','paint_image','transform_image_layer','inspect_image','export_image','get_image_selection'));
ALTER TABLE creative_image_jobs DROP CONSTRAINT creative_image_jobs_kind_check;
ALTER TABLE creative_image_jobs ADD CONSTRAINT creative_image_jobs_kind_check CHECK(kind IN ('edit_image_doc','paint_image','transform_image_layer','inspect_image','export_image','get_image_selection'));

DROP TRIGGER creative_image_jobs_tool_task ON creative_image_jobs;
CREATE TRIGGER creative_image_jobs_tool_task AFTER UPDATE ON creative_image_jobs
 FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('succeeded','failed','cancelled','expired'))
 EXECUTE FUNCTION mark_creative_agent_tool_task('edit_image_doc','paint_image','transform_image_layer','inspect_image','export_image','get_image_selection');
