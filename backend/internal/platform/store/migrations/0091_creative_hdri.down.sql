-- HDRI content, assets and uploads have no representation without these
-- values; refuse instead of dropping them.
DO $$ BEGIN
    LOCK TABLE creative_contents, creative_assets, creative_uploads, creative_upload_candidates IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM creative_contents WHERE kind = 'hdri')
        OR EXISTS (SELECT 1 FROM creative_assets WHERE kind = 'hdri')
        OR EXISTS (SELECT 1 FROM creative_uploads WHERE declared_kind = 'hdri')
        OR EXISTS (SELECT 1 FROM creative_upload_candidates WHERE declared_kind = 'hdri') THEN
        RAISE EXCEPTION 'hdri content, assets or uploads exist; use a forward migration';
    END IF;
END $$;

ALTER TABLE creative_uploads DROP COLUMN declared_input_space;
ALTER TABLE creative_upload_candidates DROP CONSTRAINT creative_upload_candidates_declared_kind_check;
ALTER TABLE creative_upload_candidates ADD CONSTRAINT creative_upload_candidates_declared_kind_check
    CHECK (declared_kind IN ('image','video','audio','model'));
ALTER TABLE creative_uploads DROP CONSTRAINT creative_uploads_declared_kind_check;
ALTER TABLE creative_uploads ADD CONSTRAINT creative_uploads_declared_kind_check
    CHECK (declared_kind IN ('image','video','audio','model'));
ALTER TABLE creative_assets DROP CONSTRAINT creative_assets_kind_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_kind_check
    CHECK (kind IN ('text','link','image','video','audio','model','material','character','pose'));
ALTER TABLE creative_contents DROP CONSTRAINT creative_contents_kind_check;
ALTER TABLE creative_contents ADD CONSTRAINT creative_contents_kind_check
    CHECK (kind IN ('text','link','image','video','audio','scene','model','material','character','pose','layered_image'));
