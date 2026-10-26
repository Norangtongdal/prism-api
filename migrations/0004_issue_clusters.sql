CREATE TABLE issues (
  id INTEGER PRIMARY KEY,
  cluster_key TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE issue_articles (
  issue_id INTEGER NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  article_id INTEGER NOT NULL UNIQUE REFERENCES articles(id) ON DELETE CASCADE,
  PRIMARY KEY(issue_id, article_id)
);
