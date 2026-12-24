-- Candidate ownership is separate from the terminal render and its lease.
-- The retained job in turn pins the exact document revision and step.
CREATE TABLE creative_image_paint_trials (
 account_id text NOT NULL, id text NOT NULL CHECK (id LIKE 'trial\_%'),
 job_id text NOT NULL,
 plan jsonb NOT NULL CHECK (jsonb_typeof(plan)='object' AND plan @> '{"version":1}'),
 result jsonb NOT NULL CHECK (jsonb_typeof(result)='object'),
 expires_at timestamptz NOT NULL,
 PRIMARY KEY(account_id,id), UNIQUE(account_id,job_id),
 FOREIGN KEY(account_id,job_id) REFERENCES creative_image_jobs(account_id,id) ON DELETE RESTRICT
);
CREATE INDEX creative_image_trials_due ON creative_image_paint_trials(account_id,expires_at,id);
CREATE TABLE creative_image_paint_trial_manifests (
 account_id text NOT NULL, trial_id text NOT NULL, manifest_id text NOT NULL CHECK (manifest_id<>''),
 PRIMARY KEY(account_id,trial_id,manifest_id),
 FOREIGN KEY(account_id,trial_id) REFERENCES creative_image_paint_trials(account_id,id) ON DELETE CASCADE,
 FOREIGN KEY(account_id,manifest_id) REFERENCES creative_image_manifests(account_id,id) ON DELETE RESTRICT
);
CREATE INDEX creative_image_trial_roots ON creative_image_paint_trial_manifests(account_id,manifest_id);
-- Never test the clock in the view. The transaction that removes a physical
-- edge must serialize with adoption, even if the deadline has just passed.
CREATE OR REPLACE VIEW creative_image_held_manifests AS
 SELECT account_id,manifest_id FROM creative_image_document_manifests UNION ALL
 SELECT account_id,manifest_id FROM creative_layered_asset_manifests UNION ALL
 SELECT account_id,manifest_id FROM creative_image_paint_trial_manifests;
