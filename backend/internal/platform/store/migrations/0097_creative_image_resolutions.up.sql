-- Freeze references to immutable revisions. No second copy of the image,
-- and no user supplied payload can change the plan after it was reviewed.
CREATE TABLE creative_image_resolutions (
    account_id text NOT NULL,
    id text NOT NULL,
    document_id text NOT NULL,
    revision bigint NOT NULL,
    source_action_id text NOT NULL,
    plan jsonb NOT NULL CHECK (jsonb_typeof(plan) = 'object'),
    state text NOT NULL CHECK (state IN ('open','proposed','delegated','revoked','kept','applied','copied')),
    grantee text,
    region_id text,
    strategy text,
    expires_at timestamptz NOT NULL,
    operation_id text NOT NULL,
    PRIMARY KEY (account_id,id),
    FOREIGN KEY (account_id,document_id,revision)
        REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,source_action_id)
        REFERENCES creative_image_actions(account_id,document_id,action_id) ON DELETE CASCADE,
    CHECK ((state='delegated') = (grantee IS NOT NULL AND region_id IS NOT NULL AND strategy IS NOT NULL))
);
CREATE INDEX creative_image_resolutions_doc ON creative_image_resolutions(account_id,document_id,state);
CREATE INDEX creative_image_resolutions_due ON creative_image_resolutions(account_id,expires_at);
ALTER TABLE creative_image_collaboration_events ADD COLUMN resolution_id text;
CREATE INDEX creative_image_resolution_events ON creative_image_collaboration_events(account_id,document_id,resolution_id)
    WHERE resolution_id IS NOT NULL;
