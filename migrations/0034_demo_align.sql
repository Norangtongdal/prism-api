-- Demo-web alignment (2026-12-10 showcase): consent record, demo thought
-- record fields, comment draft provenance, bounded app events and the
-- opinion-map regeneration lock.
ALTER TABLE users ADD COLUMN consents_json TEXT;
ALTER TABLE users ADD COLUMN consent_version TEXT;

ALTER TABLE comments ADD COLUMN from_draft INTEGER NOT NULL DEFAULT 0;
ALTER TABLE comments ADD COLUMN draft_edited INTEGER NOT NULL DEFAULT 0;

ALTER TABLE thoughts ADD COLUMN mode TEXT;
ALTER TABLE thoughts ADD COLUMN answers_json TEXT;
ALTER TABLE thoughts ADD COLUMN draft_initial TEXT;
ALTER TABLE thoughts ADD COLUMN draft_final TEXT;
ALTER TABLE thoughts ADD COLUMN draft_source TEXT;
ALTER TABLE thoughts ADD COLUMN draft_form INTEGER;

CREATE INDEX idx_comments_user_rate ON comments(user_id, created_at DESC);

ALTER TABLE opinion_map_analyses ADD COLUMN signature TEXT;

-- Behaviour events from the normal app (booth events stay in booth_events).
CREATE TABLE app_events (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  issue_id INTEGER,
  article TEXT,
  step TEXT NOT NULL,
  action TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_app_events_issue_created ON app_events(issue_id, created_at DESC);
CREATE INDEX idx_app_events_created ON app_events(created_at DESC);

-- A regeneration started within this window suppresses duplicate runs.
CREATE TABLE opinion_map_locks (
  issue_id INTEGER PRIMARY KEY,
  locked_at INTEGER NOT NULL
);
