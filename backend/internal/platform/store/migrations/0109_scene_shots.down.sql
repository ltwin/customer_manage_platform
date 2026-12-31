-- Rolling back a populated catalog would silently release assets. The
-- application switch keeps old worlds readable without dropping ownership.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM creative_scene_shots)
 OR EXISTS (SELECT 1 FROM creative_scene_jobs WHERE shot_ref IS NOT NULL AND state IN ('claimed','queued'))
 OR EXISTS (SELECT 1 FROM creative_agent_runs WHERE scene_target IS NOT NULL AND finished_at IS NULL) THEN
  RAISE EXCEPTION 'Cannot drop retained scene shots';
 END IF;
END $$;
DROP TABLE creative_scene_shot_refs, creative_scene_shot_revisions, creative_scene_shots;
ALTER TABLE creative_documents DROP COLUMN shot_catalog_revision;

ALTER TABLE creative_scene_jobs DROP COLUMN shot_ref;
ALTER TABLE creative_agent_runs DROP COLUMN scene_target;
