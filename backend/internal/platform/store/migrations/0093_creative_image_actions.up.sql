-- Existing history has no reliable attribution at action granularity. Record
-- future writes only and keep the revision reference as the purge boundary.
CREATE TABLE creative_image_actions (
    account_id text NOT NULL,
    document_id text NOT NULL,
    revision bigint NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    action_id text NOT NULL,
    before_revision bigint NOT NULL CHECK (before_revision = revision - 1),
    operation_id text,
    actor_kind text NOT NULL CHECK (actor_kind IN ('photographer','agent','system')),
    run_id text,
    kind text NOT NULL,
    operations text[] NOT NULL,
    checked_units text[] NOT NULL,
    changed_units text[] NOT NULL,
    annotated_units text[] NOT NULL,
    removed_units text[] NOT NULL,
    restored_from bigint,
    PRIMARY KEY (account_id,document_id,revision,ordinal),
    UNIQUE (account_id,document_id,action_id),
    FOREIGN KEY (account_id,document_id,revision)
      REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    CHECK (actor_kind <> 'agent' OR run_id IS NOT NULL)
);
CREATE INDEX creative_image_actions_run ON creative_image_actions(account_id,document_id,run_id,revision,ordinal)
    WHERE run_id IS NOT NULL;

-- Decisions and protection events may advance seq without a new revision.
CREATE TABLE creative_image_collaboration_events (
    account_id text NOT NULL,
    document_id text NOT NULL,
    seq bigint NOT NULL CHECK (seq > 0),
    revision bigint NOT NULL,
    kind text NOT NULL,
    action_id text,
    operation_id text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (account_id,document_id,seq),
    UNIQUE (account_id,document_id,operation_id),
    FOREIGN KEY (account_id,document_id,revision)
      REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,action_id)
      REFERENCES creative_image_actions(account_id,document_id,action_id) ON DELETE CASCADE
);
