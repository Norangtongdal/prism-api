-- Backfill issue_id for existing article-based comments.
-- The 0010 migration added the column as nullable; this populates it for
-- comments whose article has a stable issue_articles mapping.
UPDATE comments
SET issue_id = (
  SELECT issue_articles.issue_id
  FROM issue_articles
  WHERE issue_articles.article_id = comments.article_id
)
WHERE issue_id IS NULL
  AND article_id IS NOT NULL
  AND EXISTS (SELECT 1 FROM issue_articles WHERE issue_articles.article_id = comments.article_id);