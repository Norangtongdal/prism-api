-- Derived AI rewrite pipeline (DEC-261116-article-rewrite-pipeline-4a7e).
-- `body` stays private and unchanged; the crawl never writes these columns, so
-- a refreshed body keeps its existing rewrite. `rewrite_report` stores the
-- validated report JSON, `rewrite_body` the "\n\n"-joined rewritten
-- paragraphs, and `rewrite_eligible_sentences`/`rewrite_removed_sentences` the
-- 10% removal accounting. A row with `rewrite_eligible_sentences` set and no
-- report was excluded as too short and is never retried.
ALTER TABLE articles ADD COLUMN rewrite_report TEXT;
ALTER TABLE articles ADD COLUMN rewrite_body TEXT;
ALTER TABLE articles ADD COLUMN rewrite_model TEXT;
ALTER TABLE articles ADD COLUMN rewrite_created_at INTEGER;
ALTER TABLE articles ADD COLUMN rewrite_seed INTEGER;
ALTER TABLE articles ADD COLUMN rewrite_removed_sentences INTEGER;
ALTER TABLE articles ADD COLUMN rewrite_eligible_sentences INTEGER;
CREATE INDEX idx_articles_rewrite_pending ON articles(body_fetched_at DESC,id DESC) WHERE body IS NOT NULL AND rewrite_body IS NULL;
