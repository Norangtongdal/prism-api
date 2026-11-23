ALTER TABLE comments ADD COLUMN admin_hidden_at INTEGER;

CREATE INDEX idx_comments_admin_hidden ON comments(admin_hidden_at, created_at DESC);
CREATE INDEX idx_comment_reports_created ON comment_reports(created_at DESC, comment_id);

CREATE TABLE team_issues (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  body TEXT NOT NULL,
  image_url TEXT,
  image_attribution TEXT,
  thought_chips_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE team_issue_sources (
  issue_id INTEGER NOT NULL REFERENCES team_issues(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  article_id INTEGER NOT NULL REFERENCES articles(id),
  provider TEXT NOT NULL,
  title TEXT NOT NULL,
  published_at TEXT NOT NULL,
  url TEXT NOT NULL,
  attribution TEXT NOT NULL,
  PRIMARY KEY(issue_id, position),
  UNIQUE(issue_id, article_id)
);

CREATE INDEX idx_team_issues_updated ON team_issues(updated_at DESC, id DESC);
