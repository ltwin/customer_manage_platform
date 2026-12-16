-- Derived canvas work. Never reference a run, tool step, or tool task:
-- finishing or expiring a preview must not resume the assistant.
CREATE TABLE creative_image_preview_requests (
 account_id text NOT NULL, document_id text NOT NULL, canvas_id text NOT NULL, id text NOT NULL,
 target_revision bigint NOT NULL CHECK(target_revision>0),
 claimed_revision bigint CHECK(claimed_revision>0 AND claimed_revision<=target_revision),
 session_id text, lease_hash bytea, lease_until timestamptz, deadline_at timestamptz,
 lease_generation bigint NOT NULL DEFAULT 0 CHECK(lease_generation>=0),
 retry_at timestamptz NOT NULL DEFAULT clock_timestamp(), failures integer NOT NULL DEFAULT 0 CHECK(failures>=0),
 wake_pending boolean NOT NULL DEFAULT false,
 PRIMARY KEY(account_id,document_id), UNIQUE(account_id,id),
 FOREIGN KEY(account_id,document_id) REFERENCES creative_documents(account_id,id) ON DELETE CASCADE,
 CHECK(num_nonnulls(claimed_revision,session_id,lease_hash,lease_until,deadline_at) IN (0,5)),
 CHECK(lease_until<=deadline_at AND (claimed_revision IS NULL OR lease_generation>0))
);
CREATE INDEX image_preview_claim ON creative_image_preview_requests(account_id,canvas_id,retry_at,id);
CREATE INDEX image_preview_lease ON creative_image_preview_requests(account_id,lease_until) WHERE lease_until IS NOT NULL;
CREATE INDEX image_preview_retry ON creative_image_preview_requests(account_id,retry_at) WHERE wake_pending;

-- The same request ID may cover several successive claimed revisions.
CREATE TABLE creative_image_preview_receipts (
 account_id text NOT NULL, id text NOT NULL, generation bigint NOT NULL,
 document_id text NOT NULL, fingerprint bytea NOT NULL, receipt jsonb NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes',
 PRIMARY KEY(account_id,id,generation),
 FOREIGN KEY(account_id,document_id) REFERENCES creative_documents(account_id,id) ON DELETE CASCADE
);
CREATE INDEX image_preview_receipt_expiry ON creative_image_preview_receipts(account_id,expires_at);
CREATE INDEX image_preview_receipt_doc ON creative_image_preview_receipts(account_id,document_id);

CREATE FUNCTION cancel_covered_image_preview() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM creative_image_preview_requests
    WHERE account_id=NEW.account_id AND document_id=NEW.document_id AND target_revision<=NEW.rendered_revision;
    RETURN NEW;
END $$;
CREATE TRIGGER cancel_covered_image_preview AFTER INSERT OR UPDATE OF rendered_revision
 ON creative_image_document_previews FOR EACH ROW EXECUTE FUNCTION cancel_covered_image_preview();

CREATE FUNCTION cancel_trashed_image_preview() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM creative_image_preview_requests WHERE account_id=NEW.account_id AND document_id=NEW.id;
    DELETE FROM creative_image_preview_receipts WHERE account_id=NEW.account_id AND document_id=NEW.id;
    RETURN NEW;
END $$;
CREATE TRIGGER cancel_trashed_image_preview AFTER UPDATE OF trashed_at ON creative_documents
 FOR EACH ROW WHEN (NEW.trashed_at IS NOT NULL AND NEW.type_key='layered_image')
 EXECUTE FUNCTION cancel_trashed_image_preview();

CREATE VIEW creative_image_preview_status AS
SELECT d.account_id,d.id AS document_id,p.preview_content_revision_id,p.rendered_revision,r.target_revision,r.failures
FROM creative_documents d
LEFT JOIN creative_image_document_previews p ON (p.account_id,p.document_id)=(d.account_id,d.id)
LEFT JOIN creative_image_preview_requests r ON (r.account_id,r.document_id)=(d.account_id,d.id);
