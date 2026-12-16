ALTER TABLE creative_contents DROP CONSTRAINT creative_contents_kind_check;
ALTER TABLE creative_contents ADD CONSTRAINT creative_contents_kind_check
    CHECK (kind IN ('text','link','image','video','audio','scene','model','material','character','pose','layered_image'));

CREATE TABLE creative_image_tiles (
    account_id text NOT NULL, id text NOT NULL, blob_id text NOT NULL,
    tile_hash text NOT NULL CHECK (tile_hash ~ '^[0-9a-f]{64}$'),
    pixel_format text NOT NULL CHECK (pixel_format IN ('rgba8','r8')),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 512),
    height integer NOT NULL CHECK (height BETWEEN 1 AND 512),
    state text NOT NULL CHECK (state IN ('verifying','ready','deleting','deleted')),
    staged_expires_at timestamptz NOT NULL,
    PRIMARY KEY (account_id,id), UNIQUE (account_id,blob_id),
    FOREIGN KEY (account_id,blob_id) REFERENCES creative_blobs(account_id,id)
);
CREATE UNIQUE INDEX creative_image_tiles_active ON creative_image_tiles
    (account_id,tile_hash,pixel_format,width,height) WHERE state IN ('verifying','ready');

CREATE TABLE creative_image_tile_uploads (
    account_id text NOT NULL, id text NOT NULL, document_id text NOT NULL,
    operation_id uuid NOT NULL, item_index integer NOT NULL CHECK (item_index BETWEEN 0 AND 63),
    tile_hash text NOT NULL CHECK (tile_hash ~ '^[0-9a-f]{64}$'),
    pixel_format text NOT NULL CHECK (pixel_format IN ('rgba8','r8')),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 512),
    height integer NOT NULL CHECK (height BETWEEN 1 AND 512),
    declared_size integer NOT NULL CHECK (declared_size BETWEEN 25 AND 2097152),
    reserved_bytes integer NOT NULL CHECK (reserved_bytes BETWEEN 0 AND declared_size),
    state text NOT NULL CHECK (state IN ('created','uploading','verifying','completed','failed','expired')),
    execution_epoch bigint NOT NULL DEFAULT 1 CHECK (execution_epoch > 0),
    staging_key text NOT NULL UNIQUE, staging_version text, multipart_id text,
    blob_id text, tile_id text, expires_at timestamptz NOT NULL,
    staging_cleaned_at timestamptz,
    PRIMARY KEY (account_id,id), UNIQUE (account_id,operation_id,item_index),
    FOREIGN KEY (account_id,blob_id) REFERENCES creative_blobs(account_id,id),
    FOREIGN KEY (account_id,tile_id) REFERENCES creative_image_tiles(account_id,id),
    CHECK (state <> 'completed' OR tile_id IS NOT NULL),
    CHECK (state NOT IN ('completed','failed','expired') OR reserved_bytes = 0)
);
CREATE INDEX creative_image_tile_uploads_due ON creative_image_tile_uploads(expires_at,account_id)
    WHERE state IN ('created','uploading','verifying');
CREATE INDEX creative_image_tile_uploads_lookup ON creative_image_tile_uploads(account_id,tile_hash,pixel_format,width,height)
    WHERE state IN ('created','uploading','verifying');
CREATE INDEX creative_image_tile_uploads_blob ON creative_image_tile_uploads(account_id,blob_id) WHERE blob_id IS NOT NULL;

CREATE TABLE creative_image_manifests (
    account_id text NOT NULL, id text NOT NULL CHECK (id ~ '^m2_[a-f0-9]{64}$'),
    tile_edge integer NOT NULL DEFAULT 512 CHECK (tile_edge IN (256,512)),
    pixel_format text NOT NULL CHECK (pixel_format IN ('rgba8','r8')),
    x integer NOT NULL, y integer NOT NULL,
    width integer NOT NULL CHECK (width > 0), height integer NOT NULL CHECK (height > 0),
    tile_count integer NOT NULL CHECK (tile_count BETWEEN 0 AND 4096),
    PRIMARY KEY (account_id,id)
);
CREATE TABLE creative_image_manifest_tiles (
    account_id text NOT NULL, manifest_id text NOT NULL, tx integer NOT NULL, ty integer NOT NULL,
    tile_id text NOT NULL,
    PRIMARY KEY (account_id,manifest_id,ty,tx),
    FOREIGN KEY (account_id,manifest_id) REFERENCES creative_image_manifests(account_id,id) ON DELETE CASCADE,
    FOREIGN KEY (account_id,tile_id) REFERENCES creative_image_tiles(account_id,id)
);
CREATE INDEX creative_image_manifest_tiles_reverse ON creative_image_manifest_tiles(account_id,tile_id,manifest_id);

CREATE TABLE creative_image_document_manifests (
    account_id text NOT NULL, document_id text NOT NULL, revision bigint NOT NULL,
    face text NOT NULL, manifest_id text NOT NULL,
    PRIMARY KEY (account_id,document_id,revision,face),
    FOREIGN KEY (account_id,document_id,revision) REFERENCES creative_document_revisions(account_id,document_id,revision) ON DELETE CASCADE,
    FOREIGN KEY (account_id,manifest_id) REFERENCES creative_image_manifests(account_id,id)
);
CREATE INDEX creative_image_document_manifests_root ON creative_image_document_manifests(account_id,manifest_id);

CREATE TABLE creative_image_document_previews (
    account_id text NOT NULL, document_id text NOT NULL,
    rendered_revision bigint NOT NULL CHECK (rendered_revision > 0), preview_content_revision_id text NOT NULL,
    PRIMARY KEY (account_id,document_id),
    FOREIGN KEY (account_id,document_id) REFERENCES creative_documents(account_id,id) ON DELETE CASCADE
);
CREATE INDEX creative_image_document_previews_root ON creative_image_document_previews(account_id,preview_content_revision_id);
