ALTER TABLE creative_assets DROP CONSTRAINT creative_assets_kind_check;
ALTER TABLE creative_assets ADD CONSTRAINT creative_assets_kind_check
 CHECK(kind IN ('text','link','image','video','audio','model','material','character','pose','hdri','layered_image'));

-- The asset already retains the immutable document payload. Only the dependencies
-- whose lifetime normally ends with the source document need independent owners.
CREATE TABLE creative_layered_assets (
 account_id text NOT NULL, asset_id text NOT NULL,
 width integer NOT NULL, height integer NOT NULL, layer_count integer NOT NULL,
 preview_id text, materials jsonb,
 source_document_id text NOT NULL, picture_revision bigint NOT NULL, source_revision bigint NOT NULL,
 PRIMARY KEY(account_id,asset_id),
 FOREIGN KEY(account_id,asset_id) REFERENCES creative_assets(account_id,id) ON DELETE CASCADE
);
CREATE INDEX creative_layered_pending_preview ON creative_layered_assets(account_id,source_document_id,picture_revision)
 WHERE preview_id IS NULL;
CREATE TABLE creative_layered_asset_manifests (
 account_id text NOT NULL, asset_id text NOT NULL, manifest_id text NOT NULL,
 PRIMARY KEY(account_id,asset_id,manifest_id),
 FOREIGN KEY(account_id,asset_id) REFERENCES creative_layered_assets ON DELETE CASCADE,
 FOREIGN KEY(account_id,manifest_id) REFERENCES creative_image_manifests
);
CREATE INDEX creative_layered_manifest_root ON creative_layered_asset_manifests(account_id,manifest_id);
CREATE VIEW creative_image_held_manifests AS
 SELECT account_id,manifest_id FROM creative_image_document_manifests UNION ALL
 SELECT account_id,manifest_id FROM creative_layered_asset_manifests;

CREATE TABLE creative_layered_asset_refs (
 account_id text NOT NULL, asset_id text NOT NULL, content_revision_id text NOT NULL,
 PRIMARY KEY(account_id,asset_id,content_revision_id),
 FOREIGN KEY(account_id,asset_id) REFERENCES creative_layered_assets ON DELETE CASCADE
);
CREATE INDEX creative_layered_ref_root ON creative_layered_asset_refs(account_id,content_revision_id);
CREATE TABLE creative_layered_asset_paint (
 account_id text NOT NULL, asset_id text NOT NULL, source_id text NOT NULL, definition jsonb NOT NULL,
 PRIMARY KEY(account_id,asset_id,source_id),
 FOREIGN KEY(account_id,asset_id) REFERENCES creative_layered_assets ON DELETE CASCADE
);
