DO $$
BEGIN
 IF EXISTS(SELECT FROM creative_image_jobs) OR EXISTS(SELECT FROM creative_agent_tool_tasks
   WHERE tool_key IN ('edit_image_doc','paint_image','transform_image_layer','inspect_image','export_image')) THEN
   RAISE EXCEPTION 'cannot discard image jobs or tasks';
 END IF;
END $$;
DROP TABLE creative_image_jobs;
ALTER TABLE creative_agent_tool_tasks DROP CONSTRAINT creative_agent_tool_tasks_tool_key_check;
ALTER TABLE creative_agent_tool_tasks ADD CONSTRAINT creative_agent_tool_tasks_tool_key_check
 CHECK(tool_key IN ('generate_node','compress_image','write_model','render_view','export_shots','pose_character'));
