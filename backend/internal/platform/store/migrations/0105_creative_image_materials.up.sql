-- D1. The document lock protects the root and revision holders (ADR-008).
-- Only the manifest is shared between versions. The actual images remain
-- independently held by creative_document_content_refs at each revision.
CREATE TABLE creative_image_material_sets (
 account_id TEXT NOT NULL,
 document_id TEXT NOT NULL,
 root_id UUID NOT NULL,
 version INTEGER NOT NULL CHECK(version = 1),
 body JSONB NOT NULL CHECK(jsonb_typeof(body) = 'object'),
 byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 2 AND 786432),
 PRIMARY KEY(account_id, document_id, root_id)
);

CREATE TABLE creative_image_document_materials (
 account_id TEXT NOT NULL,
 document_id TEXT NOT NULL,
 revision BIGINT NOT NULL CHECK(revision > 0),
 root_id UUID NOT NULL,
 PRIMARY KEY(account_id, document_id, revision)
);
CREATE INDEX creative_image_material_holders
 ON creative_image_document_materials(account_id, document_id, root_id);

CREATE INDEX creative_image_material_revisions
 ON creative_document_revisions(account_id, document_id, revision)
 WHERE unit_revs ? 'cg:materials';

-- Bounded proof for this particular projection. A reference is usable by
-- subsequent tool calls only after the existing delivered_by check.
ALTER TABLE creative_image_agent_reads ADD COLUMN material_read JSONB
 CHECK (jsonb_typeof(material_read)='object');
