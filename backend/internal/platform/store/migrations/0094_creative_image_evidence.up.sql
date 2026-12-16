-- A staged upload becomes a permanent, immutable read/write supplement
-- only in the transaction appending its action or protection event.
CREATE TABLE creative_image_evidence (
    account_id text NOT NULL,
    id text NOT NULL,
    document_id text NOT NULL,
    revision bigint NOT NULL,
    read_revision bigint NOT NULL CHECK (read_revision > 0 AND read_revision <= revision),
    sample_revision bigint CHECK (sample_revision > 0 AND sample_revision <= read_revision),
    session_id text NOT NULL CHECK (char_length(session_id) BETWEEN 1 AND 128),
    operation_id text NOT NULL,
    layer_id text NOT NULL,
    face text NOT NULL CHECK (face IN ('image','mask')),
    coverage bytea NOT NULL CHECK (octet_length(coverage) BETWEEN 1 AND 196608),
    base_seq bigint NOT NULL CHECK (base_seq >= 0),
    event_seq bigint,
    expires_at timestamptz,
    PRIMARY KEY (account_id,id),
    UNIQUE (account_id,document_id,event_seq),
    CHECK ((event_seq IS NULL) <> (expires_at IS NULL)),
    FOREIGN KEY (account_id,document_id,revision)
      REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,read_revision)
      REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,sample_revision)
      REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,event_seq)
      REFERENCES creative_image_collaboration_events(account_id,document_id,seq) ON DELETE CASCADE
);
CREATE INDEX creative_image_evidence_due ON creative_image_evidence(account_id,expires_at)
    WHERE expires_at IS NOT NULL;
