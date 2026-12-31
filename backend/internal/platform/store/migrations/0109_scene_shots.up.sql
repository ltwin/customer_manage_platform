-- One visible document, many independently advancing scene heads. Directory
-- edits never change the main revision or its unit counters.
ALTER TABLE creative_documents ADD COLUMN shot_catalog_revision BIGINT NOT NULL DEFAULT 1 CHECK (shot_catalog_revision > 0);

CREATE TABLE creative_scene_shots (
 account_id TEXT NOT NULL, document_id TEXT NOT NULL, shot_id TEXT NOT NULL CHECK (shot_id ~ '^cshot_[0-9a-f-]{36}$'),
 title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
 position BIGINT NOT NULL CHECK(position>0),
 generation BIGINT NOT NULL DEFAULT 1 CHECK (generation>0),
 archived BOOLEAN NOT NULL DEFAULT false,
 source_id TEXT NOT NULL, source_revision BIGINT NOT NULL CHECK (source_revision>0),
 marker_id TEXT NOT NULL DEFAULT '',
 revision BIGINT NOT NULL CHECK(revision>0), content_revision_id TEXT NOT NULL,
 unit_revs JSONB NOT NULL CHECK(jsonb_typeof(unit_revs)='object'),
 framing JSONB NOT NULL CHECK(jsonb_typeof(framing)='object'),
 preview_ready BOOLEAN NOT NULL DEFAULT false,
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(account_id,document_id,shot_id)
);
CREATE INDEX creative_scene_shots_order ON creative_scene_shots(account_id,document_id,archived,position);
CREATE UNIQUE INDEX creative_scene_shots_conversion ON creative_scene_shots(account_id,document_id,source_id,source_revision,marker_id) WHERE marker_id<>'';
CREATE TRIGGER creative_scene_shots_notify AFTER INSERT OR UPDATE OR DELETE ON creative_scene_shots
 FOR EACH ROW EXECUTE FUNCTION notify_creative_canvas_changed('account');

CREATE TABLE creative_scene_shot_revisions (
 LIKE creative_document_revisions INCLUDING CONSTRAINTS INCLUDING DEFAULTS,
 shot_id TEXT NOT NULL,
 before_revision BIGINT,
 framing JSONB NOT NULL CHECK(jsonb_typeof(framing)='object'),
 preview TEXT CHECK (octet_length(preview)<=131072),
 CHECK ((revision=1 AND before_revision IS NULL) OR (revision>1 AND before_revision IS NOT NULL AND before_revision=revision-1)),
 PRIMARY KEY(account_id,document_id,shot_id,revision)
);
CREATE INDEX creative_scene_shot_revisions_run ON creative_scene_shot_revisions(account_id,document_id,shot_id,run_id,revision DESC);
CREATE INDEX creative_scene_shot_revisions_root ON creative_scene_shot_revisions(account_id,content_revision_id);

CREATE TABLE creative_scene_shot_refs (
 account_id TEXT NOT NULL, document_id TEXT NOT NULL, shot_id TEXT NOT NULL,
 revision BIGINT NOT NULL CHECK (revision>0), content_revision_id TEXT NOT NULL,
 PRIMARY KEY(account_id,document_id,shot_id,revision,content_revision_id)
);
CREATE INDEX creative_scene_shot_refs_root ON creative_scene_shot_refs(account_id,content_revision_id);

-- Pinned independently of prompt/history retention. A resumed tool must
-- not lose its destination when a prior context item is compacted away.
ALTER TABLE creative_agent_runs ADD COLUMN scene_target JSONB CHECK(scene_target IS NULL OR jsonb_typeof(scene_target)='object');
ALTER TABLE creative_scene_jobs ADD COLUMN shot_ref JSONB CHECK(shot_ref IS NULL OR jsonb_typeof(shot_ref)='object');
CREATE INDEX creative_scene_jobs_shot ON creative_scene_jobs(account_id,document_id,(shot_ref->>'shot_id'),state);
