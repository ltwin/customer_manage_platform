DO $$ BEGIN
    LOCK TABLE creative_contents, creative_assets IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM creative_contents WHERE kind = 'pose')
        OR EXISTS (SELECT 1 FROM creative_assets WHERE kind = 'pose') THEN
        RAISE EXCEPTION 'pose content or assets exist; use a forward migration';
    END IF;
END $$;

ALTER TABLE creative_assets DROP CONSTRAINT creative_assets_kind_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_kind_check
    CHECK (kind IN ('text','link','image','video','audio','model','material','character'));
ALTER TABLE creative_contents DROP CONSTRAINT creative_contents_kind_check;
ALTER TABLE creative_contents ADD CONSTRAINT creative_contents_kind_check
    CHECK (kind IN ('text','link','image','video','audio','scene','model','material','character'));
