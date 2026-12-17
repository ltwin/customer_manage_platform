-- A missing entry means the full unit. Pre-migration rows cannot certify
-- independent fields and must never be inferred from the last snapshot.
ALTER TABLE creative_image_actions
    ADD COLUMN field_writes jsonb CHECK (jsonb_typeof(field_writes) = 'object'),
    ADD COLUMN hard_reads text[];
