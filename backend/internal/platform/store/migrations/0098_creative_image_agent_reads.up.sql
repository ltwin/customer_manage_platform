-- A draft may be attached once, including on a retried send.
ALTER TABLE creative_image_edit_inputs ADD COLUMN run_id text,
    ADD UNIQUE (account_id,run_id),
    ADD FOREIGN KEY (account_id,run_id) REFERENCES creative_agent_runs(account_id,id) ON DELETE CASCADE;

-- Evidence comes from the published tool projection, never model arguments.
CREATE TABLE creative_image_agent_reads (
    account_id text NOT NULL,
    run_id text NOT NULL,
    step_id text NOT NULL,
    document_id text NOT NULL,
    revision bigint NOT NULL,
    event_seq bigint NOT NULL CHECK (event_seq >= 0),
    layer_ids text[] NOT NULL,
    preview_content_revision_id text,
    PRIMARY KEY (account_id,step_id),
    FOREIGN KEY (account_id,step_id) REFERENCES creative_agent_steps(account_id,id) ON DELETE CASCADE,
    FOREIGN KEY (account_id,run_id) REFERENCES creative_agent_runs(account_id,id) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,revision)
        REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE
);
CREATE INDEX image_agent_read_run ON creative_image_agent_reads(account_id,run_id,document_id,revision);

-- Bind a destructive plan to an immutable tool call, never a boolean supplied
-- by the model. The human grant can be revoked until the atomic adoption.
CREATE TABLE creative_image_edit_plans (
    account_id text NOT NULL,
    id text NOT NULL,
    document_id text NOT NULL,
    revision bigint NOT NULL,
    event_seq bigint NOT NULL CHECK (event_seq >= 0),
    run_id text NOT NULL,
    step_id text NOT NULL,
    digest text NOT NULL,
    targets text[] NOT NULL,
    summary jsonb NOT NULL,
    expires_at timestamptz NOT NULL,
    state text NOT NULL CHECK (state IN ('open','delegated','applied','revoked')),
    PRIMARY KEY (account_id,id),
    UNIQUE (account_id,step_id),
    FOREIGN KEY (account_id,run_id) REFERENCES creative_agent_runs(account_id,id) ON DELETE CASCADE,
    FOREIGN KEY (account_id,step_id) REFERENCES creative_agent_steps(account_id,id) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,revision)
        REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE
);
CREATE INDEX image_edit_plans_expiry ON creative_image_edit_plans(account_id,expires_at);
