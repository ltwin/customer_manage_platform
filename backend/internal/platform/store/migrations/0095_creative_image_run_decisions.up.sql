-- One row per decision, including ones without a visible change. A decision
-- that writes shares the revision's event instead of allocating a second seq.
ALTER TABLE creative_image_collaboration_events
    ADD COLUMN decision_run_id text,
    ADD COLUMN decision_scope text CHECK (decision_scope IN ('run','entries')),
    ADD COLUMN target_action_ids text[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT image_decision_pair CHECK ((decision_run_id IS NULL) = (decision_scope IS NULL));
CREATE INDEX image_decisions_run ON creative_image_collaboration_events(account_id,document_id,decision_run_id,seq)
    WHERE decision_run_id IS NOT NULL;

-- A document-owned adoption right, separate from job scheduling and leases.
-- Revocation under the head lock never takes a job or run row lock.
CREATE TABLE creative_image_run_steps (
    account_id text NOT NULL,
    document_id text NOT NULL,
    revision bigint NOT NULL,
    run_id text NOT NULL,
    step_id text NOT NULL,
    dependencies text[] NOT NULL CHECK (cardinality(dependencies)>0),
    state text NOT NULL CHECK (state IN ('pending','revoked','finished')),
    PRIMARY KEY (account_id,document_id,run_id,step_id),
    FOREIGN KEY (account_id,document_id,revision)
      REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE
);
CREATE INDEX image_run_pending ON creative_image_run_steps(account_id,document_id,run_id)
    WHERE state='pending';
