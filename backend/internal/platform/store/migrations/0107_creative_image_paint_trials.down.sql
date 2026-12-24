LOCK TABLE creative_image_paint_trials IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
 IF EXISTS (SELECT FROM creative_image_paint_trials) THEN
   RAISE EXCEPTION 'Cannot downgrade while image paint trials exist';
 END IF;
END $$;
CREATE OR REPLACE VIEW creative_image_held_manifests AS
 SELECT account_id,manifest_id FROM creative_image_document_manifests UNION ALL
 SELECT account_id,manifest_id FROM creative_layered_asset_manifests;
DROP TABLE creative_image_paint_trial_manifests, creative_image_paint_trials;
