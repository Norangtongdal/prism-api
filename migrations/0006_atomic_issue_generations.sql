CREATE TABLE issue_generations (
  generation_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
CREATE TABLE issue_generation_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation_id TEXT NOT NULL REFERENCES issue_generations(generation_id)
);
CREATE TABLE issue_generation_issues (
  generation_id TEXT NOT NULL REFERENCES issue_generations(generation_id) ON DELETE CASCADE,
  issue_id INTEGER NOT NULL,
  cluster_key TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  summary TEXT,
  summary_model TEXT,
  PRIMARY KEY(generation_id,cluster_key),
  UNIQUE(generation_id,issue_id)
);
CREATE TABLE issue_generation_articles (
  generation_id TEXT NOT NULL,
  cluster_key TEXT NOT NULL,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  PRIMARY KEY(generation_id,cluster_key,article_id),
  UNIQUE(generation_id,article_id),
  FOREIGN KEY(generation_id,cluster_key) REFERENCES issue_generation_issues(generation_id,cluster_key) ON DELETE CASCADE
);
INSERT INTO issue_generations(generation_id,created_at) VALUES('legacy',0);
INSERT INTO issue_generation_state(singleton,generation_id) VALUES(1,'legacy');
INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model)
  SELECT 'legacy',id,cluster_key,title,category,created_at,updated_at,summary,summary_model FROM issues;
INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id)
  SELECT 'legacy',i.cluster_key,ia.article_id FROM issue_articles ia JOIN issues i ON i.id=ia.issue_id;
