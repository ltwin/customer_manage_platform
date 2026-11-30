ALTER TABLE creative_revision_holds DROP CONSTRAINT creative_revision_holds_reason_check;
ALTER TABLE creative_revision_holds ADD CONSTRAINT creative_revision_holds_reason_check
    CHECK (reason IN ('migration','backup','recovery','undo'));
