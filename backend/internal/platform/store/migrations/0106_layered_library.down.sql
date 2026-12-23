DO $$ BEGIN
 LOCK TABLE creative_assets IN ACCESS EXCLUSIVE MODE;
 IF EXISTS (SELECT FROM creative_assets WHERE kind='layered_image') THEN
  RAISE EXCEPTION 'Cannot downgrade while layered image assets exist';
 END IF;
END $$;
DROP VIEW creative_image_held_manifests;
DROP TABLE creative_layered_asset_paint, creative_layered_asset_refs, creative_layered_asset_manifests, creative_layered_assets;
ALTER TABLE creative_assets DROP CONSTRAINT creative_assets_kind_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_kind_check
 CHECK(kind IN ('text','link','image','video','audio','model','material','character','pose','hdri'));
