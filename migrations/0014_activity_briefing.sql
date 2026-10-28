ALTER TABLE saved ADD COLUMN issue_id INTEGER;
ALTER TABLE saved ADD COLUMN saved_at INTEGER;
ALTER TABLE thoughts ADD COLUMN issue_id INTEGER;
ALTER TABLE thoughts ADD COLUMN q1_json TEXT;
ALTER TABLE thoughts ADD COLUMN q2_text TEXT;
ALTER TABLE thoughts ADD COLUMN q3_json TEXT;
ALTER TABLE thoughts ADD COLUMN updated_at INTEGER;
ALTER TABLE issues ADD COLUMN briefing_data TEXT;
ALTER TABLE issue_generation_issues ADD COLUMN briefing_data TEXT;

UPDATE saved
SET issue_id = (
  SELECT issue_articles.issue_id
  FROM issue_articles
  WHERE issue_articles.article_id = saved.article_id
)
WHERE issue_id IS NULL
  AND article_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM issue_articles WHERE issue_articles.article_id = saved.article_id);

UPDATE thoughts
SET issue_id = (
  SELECT issue_articles.issue_id
  FROM issue_articles
  WHERE issue_articles.article_id = thoughts.article_id
)
WHERE issue_id IS NULL
  AND article_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM issue_articles WHERE issue_articles.article_id = thoughts.article_id);

UPDATE saved
SET saved_at = (SELECT fetched_at FROM articles WHERE articles.id = saved.article_id)
WHERE saved_at IS NULL;

UPDATE thoughts SET updated_at=created_at WHERE updated_at IS NULL;

CREATE INDEX idx_saved_user_issue ON saved(user_id,issue_id);
CREATE INDEX idx_thoughts_user_issue_id ON thoughts(user_id,issue_id,id DESC);
CREATE INDEX idx_comments_user_created ON comments(user_id,created_at DESC,id DESC);
