ALTER TABLE comment_reports ADD COLUMN resolution TEXT CHECK(resolution IN ('processed','rejected'));
ALTER TABLE comment_reports ADD COLUMN resolved_at INTEGER;
ALTER TABLE comment_reports ADD COLUMN resolved_by TEXT;
CREATE INDEX idx_comment_reports_resolution ON comment_reports(resolution,created_at DESC);

ALTER TABLE users ADD COLUMN suspended_at INTEGER;
ALTER TABLE users ADD COLUMN suspension_reason TEXT;
ALTER TABLE users ADD COLUMN suspended_until INTEGER;

ALTER TABLE team_issues ADD COLUMN status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('draft','published'));

CREATE TABLE issue_admin_state (
  issue_id INTEGER PRIMARY KEY,
  hidden_at INTEGER,
  pinned_position INTEGER UNIQUE,
  updated_at INTEGER NOT NULL
);

CREATE TABLE notices (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_notices_public ON notices(published,pinned DESC,created_at DESC,id DESC);

CREATE TABLE admin_audit_log (
  id INTEGER PRIMARY KEY,
  actor TEXT NOT NULL DEFAULT 'ADMIN' CHECK(actor='ADMIN'),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_admin_audit_created ON admin_audit_log(created_at DESC,id DESC);

CREATE TABLE scheduled_run_summaries (
  id INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('ok','failed')),
  summary_json TEXT NOT NULL
);
CREATE INDEX idx_scheduled_run_finished ON scheduled_run_summaries(finished_at DESC,id DESC);
