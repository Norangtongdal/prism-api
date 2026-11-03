-- Resumable issue-archive backfill state plus the issue_id probes the pool
-- reads need. 0016 keeps historical schema; this migration only adds indexes
-- and the backfill cursor, both local-apply pending user approval.
CREATE TABLE backfill_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  cursor_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Per-row "is this archived issue live?" probes scan by issue_id; without
-- this index each probe walks the whole generation.
CREATE INDEX idx_issue_generation_issues_issue_id ON issue_generation_issues(issue_id);
