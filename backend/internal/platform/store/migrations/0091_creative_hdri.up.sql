-- scene-material-lookdev L1 (data: HDRI 环境配置与内置库): account HDRI
-- environment maps are their own content and asset kind, uploaded straight
-- to the library (target asset). An upload may carry the colour space the
-- photographer declares; the worker settles it into the revision.
ALTER TABLE creative_contents DROP CONSTRAINT creative_contents_kind_check;
ALTER TABLE creative_contents ADD CONSTRAINT creative_contents_kind_check
    CHECK (kind IN ('text','link','image','video','audio','scene','model','material','character','pose','layered_image','hdri'));
ALTER TABLE creative_assets DROP CONSTRAINT creative_assets_kind_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_kind_check
    CHECK (kind IN ('text','link','image','video','audio','model','material','character','pose','hdri'));
ALTER TABLE creative_uploads DROP CONSTRAINT creative_uploads_declared_kind_check;
ALTER TABLE creative_uploads ADD CONSTRAINT creative_uploads_declared_kind_check
    CHECK (declared_kind IN ('image','video','audio','model','hdri'));
ALTER TABLE creative_upload_candidates DROP CONSTRAINT creative_upload_candidates_declared_kind_check;
ALTER TABLE creative_upload_candidates ADD CONSTRAINT creative_upload_candidates_declared_kind_check
    CHECK (declared_kind IN ('image','video','audio','model','hdri'));
ALTER TABLE creative_uploads ADD COLUMN declared_input_space text
    CONSTRAINT creative_uploads_declared_input_space_check
    CHECK (declared_input_space IS NULL OR (declared_kind = 'hdri' AND declared_input_space IN ('linear_srgb')));
