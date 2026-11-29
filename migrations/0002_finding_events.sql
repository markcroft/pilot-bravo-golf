-- Append-only history of everything that happens to a finding, so a report can show
-- how it reached its current status (who changed what, and when).
CREATE TABLE finding_events (
  id TEXT PRIMARY KEY,
  finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  type TEXT NOT NULL,          -- created | status | severity | category | title | description
                               -- | photo_added | photo_removed | note_added | note_removed
  from_value TEXT,
  to_value TEXT,
  actor TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_events_finding ON finding_events(finding_id, created_at);

-- Backfill from what was recorded before this table existed. Intermediate status and
-- severity changes weren't stored, so only these can be reconstructed (and the original
-- severity is unknown, so the 'created' event leaves it out).
INSERT INTO finding_events (id, finding_id, type, actor, created_at)
SELECT lower(hex(randomblob(16))), f.id, 'created', COALESCE(i.inspector, ''), f.created_at
FROM findings f LEFT JOIN inspections i ON i.id = f.inspection_id;

INSERT INTO finding_events (id, finding_id, type, to_value, created_at)
SELECT lower(hex(randomblob(16))), id, 'status', 'repaired', resolved_at
FROM findings WHERE resolved_at IS NOT NULL;

INSERT INTO finding_events (id, finding_id, type, to_value, created_at)
SELECT lower(hex(randomblob(16))), finding_id, 'photo_added', id, created_at FROM photos;

INSERT INTO finding_events (id, finding_id, type, to_value, actor, created_at)
SELECT lower(hex(randomblob(16))), finding_id, 'note_added', body, author, created_at FROM finding_notes;
