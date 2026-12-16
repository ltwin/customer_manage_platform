-- A source is immutable. Every revision holds its own faces, including
-- copies, so pruning an ancestor cannot break a later parameter edit.
CREATE TABLE creative_image_paint_sources (
    account_id text NOT NULL, id text NOT NULL, document_id text NOT NULL,
    face text NOT NULL CHECK(face IN ('image','mask')),
    code_sha256 text NOT NULL CHECK(code_sha256 ~ '^[0-9a-f]{64}$'),
    definition jsonb NOT NULL,
    base jsonb GENERATED ALWAYS AS (definition->'base') STORED,
    coverage text GENERATED ALWAYS AS (COALESCE(definition->>'coverage_root_id','')) STORED,
    PRIMARY KEY (account_id,id),
    UNIQUE (account_id,document_id,id,face)
);
CREATE TABLE creative_image_document_paint (
    account_id text NOT NULL, document_id text NOT NULL, revision bigint NOT NULL,
    layer_id text NOT NULL, face text NOT NULL, source_id text NOT NULL,
    PRIMARY KEY (account_id,document_id,revision,layer_id,face),
    FOREIGN KEY (account_id,document_id,revision) REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,document_id,source_id,face) REFERENCES creative_image_paint_sources(account_id,document_id,id,face)
);
CREATE INDEX creative_image_paint_reverse ON creative_image_document_paint(account_id,source_id);
CREATE FUNCTION collect_image_paint_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM creative_image_paint_sources s WHERE s.account_id=OLD.account_id AND s.id=OLD.source_id
      AND NOT EXISTS (SELECT 1 FROM creative_image_document_paint h WHERE h.account_id=s.account_id AND h.source_id=s.id);
    RETURN OLD;
END $$;
CREATE TRIGGER collect_image_paint_source AFTER DELETE ON creative_image_document_paint
    FOR EACH ROW EXECUTE FUNCTION collect_image_paint_source();

-- A same-value brush stroke intentionally leaves unit_revs untouched.
-- Include its explicit protection when deciding whether to allow repaint.
CREATE INDEX creative_image_paint_protection ON creative_image_evidence
    (account_id,document_id,layer_id,face,revision DESC) WHERE event_seq IS NOT NULL;
CREATE VIEW creative_image_paint_details AS
SELECT h.account_id,h.document_id,h.revision,h.layer_id,h.face,h.source_id,s.definition,
       s.definition - ARRAY['code','brushes','initial_params','seed','coverage_root_id']::text[] AS parameter_metadata,
       COALESCE((SELECT e.revision FROM creative_image_evidence e
        JOIN creative_image_collaboration_events v
          ON (v.account_id,v.document_id,v.seq)=(e.account_id,e.document_id,e.event_seq)
        WHERE e.account_id=h.account_id AND e.document_id=h.document_id AND e.layer_id=h.layer_id
          AND e.face=h.face AND e.event_seq IS NOT NULL AND v.kind='protection' AND e.revision<=h.revision
        ORDER BY e.revision DESC LIMIT 1),0) AS protected_at
FROM creative_image_document_paint h JOIN creative_image_paint_sources s
  ON (s.account_id,s.document_id,s.id,s.face)=(h.account_id,h.document_id,h.source_id,h.face);
