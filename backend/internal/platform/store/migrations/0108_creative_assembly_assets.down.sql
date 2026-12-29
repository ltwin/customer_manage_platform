DO $$ BEGIN
    LOCK TABLE creative_contents, creative_assets, creative_content_revision_refs IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM creative_contents WHERE kind = 'assembly')
        OR EXISTS (SELECT 1 FROM creative_assets WHERE kind = 'assembly')
        OR EXISTS (SELECT 1 FROM creative_content_revision_refs WHERE role = 'assembly_model') THEN
        RAISE EXCEPTION 'assembly content, assets or references exist; use a forward migration';
    END IF;
END $$;

ALTER TABLE creative_content_revision_refs DROP CONSTRAINT creative_content_revision_refs_role_check;
ALTER TABLE creative_content_revision_refs ADD CONSTRAINT creative_content_revision_refs_role_check
    CHECK (role IN ('texture','character'));
ALTER TABLE creative_assets DROP CONSTRAINT creative_assets_kind_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_kind_check
    CHECK (kind IN ('text','link','image','video','audio','model','material','character','pose','hdri','layered_image'));
ALTER TABLE creative_contents DROP CONSTRAINT creative_contents_kind_check;
ALTER TABLE creative_contents ADD CONSTRAINT creative_contents_kind_check
    CHECK (kind IN ('text','link','image','video','audio','scene','model','material','character','pose','hdri','layered_image'));
