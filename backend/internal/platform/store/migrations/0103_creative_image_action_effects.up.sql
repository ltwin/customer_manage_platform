-- A veto applies to an effective field change even in a different batch.
-- Legacy actions retain their exact intent, without inferred effects.
ALTER TABLE creative_image_actions ADD COLUMN agent_effects text[];
CREATE INDEX image_action_effects ON creative_image_actions USING gin(agent_effects) WHERE agent_effects IS NOT NULL;
