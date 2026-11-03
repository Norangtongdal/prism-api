-- Persistent archive for issues outside the current 48h generation.
-- The rebuild retires the previous generation into archived_issues verbatim
-- (summary/summary_model/briefing_data carried unchanged per DEC-004) before
-- the cascade delete, and removes archive rows whose issue returns to the
-- current generation, so an issue_id lives in at most one pool.
CREATE TABLE archived_issues (
  issue_id INTEGER PRIMARY KEY,
  cluster_key TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  summary TEXT,
  summary_model TEXT,
  briefing_data TEXT
);
CREATE TABLE archived_issue_articles (
  issue_id INTEGER NOT NULL REFERENCES archived_issues(issue_id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  PRIMARY KEY(issue_id, article_id)
);
CREATE INDEX idx_archived_issues_updated ON archived_issues(updated_at DESC, issue_id DESC);
CREATE INDEX idx_archived_issue_articles_article ON archived_issue_articles(article_id);
