DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM creative_revision_holds WHERE reason = 'undo') THEN
        RAISE EXCEPTION 'character undo revision holds exist; use a forward migration';
    END IF;
END $$;

ALTER TABLE creative_revision_holds DROP CONSTRAINT creative_revision_holds_reason_check;
ALTER TABLE creative_revision_holds ADD CONSTRAINT creative_revision_holds_reason_check
    CHECK (reason IN ('migration','backup','recovery'));
