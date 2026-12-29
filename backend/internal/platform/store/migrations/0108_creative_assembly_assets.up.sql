ALTER TABLE creative_contents DROP CONSTRAINT creative_contents_kind_check;
ALTER TABLE creative_contents ADD CONSTRAINT creative_contents_kind_check
    CHECK (kind IN ('text','link','image','video','audio','scene','model','material','character','pose','hdri','layered_image','assembly'));
ALTER TABLE creative_assets DROP CONSTRAINT creative_assets_kind_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_kind_check
    CHECK (kind IN ('text','link','image','video','audio','model','material','character','pose','hdri','layered_image','assembly'));
ALTER TABLE creative_content_revision_refs DROP CONSTRAINT creative_content_revision_refs_role_check;
ALTER TABLE creative_content_revision_refs ADD CONSTRAINT creative_content_revision_refs_role_check
    CHECK (role IN ('texture','character','assembly_model'));
