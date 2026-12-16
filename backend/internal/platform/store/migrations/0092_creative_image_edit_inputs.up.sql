-- Explicit, short-lived pre-send selections. Their absence never grants
-- permission to edit the full image. No rows are created during ordinary edits.
CREATE TABLE creative_image_edit_inputs (
    account_id text NOT NULL,
    id text NOT NULL,
    project_id text NOT NULL,
    canvas_id text NOT NULL,
    node_id text NOT NULL,
    document_id text NOT NULL,
    session_id text NOT NULL CHECK (char_length(session_id) BETWEEN 1 AND 128),
    kind text NOT NULL CHECK (kind = 'selection'),
    usage text NOT NULL CHECK (usage IN ('limited','reference')),
    revision bigint NOT NULL CHECK (revision > 0),
    layer_id text NOT NULL,
    face text NOT NULL CHECK (face IN ('image','mask')),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 20000),
    height integer NOT NULL CHECK (height BETWEEN 1 AND 20000),
    manifest_id text NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (account_id,id),
    FOREIGN KEY (account_id,document_id,revision)
        REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,manifest_id) REFERENCES creative_image_manifests(account_id,id)
);
CREATE INDEX creative_image_edit_inputs_doc ON creative_image_edit_inputs(account_id,document_id,revision);
CREATE INDEX creative_image_edit_inputs_due ON creative_image_edit_inputs(account_id,expires_at);
