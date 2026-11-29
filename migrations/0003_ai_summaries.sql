-- AI-generated summaries of a finding (from its details and notes) and of a whole inspection
-- (from its notes and every finding logged during it). ai_summary_hash is a hash of the input
-- the summary was built from: when anything in that input changes, the hash no longer matches
-- and the summary is regenerated the next time it's requested.
ALTER TABLE findings ADD COLUMN ai_summary TEXT;
ALTER TABLE findings ADD COLUMN ai_summary_hash TEXT;
ALTER TABLE findings ADD COLUMN ai_summary_at TEXT;

ALTER TABLE inspections ADD COLUMN ai_summary TEXT;
ALTER TABLE inspections ADD COLUMN ai_summary_hash TEXT;
ALTER TABLE inspections ADD COLUMN ai_summary_at TEXT;
