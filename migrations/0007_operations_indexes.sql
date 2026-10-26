CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_auth_attempts_window_start ON auth_attempts(window_start);
CREATE INDEX idx_articles_category_fetched_id ON articles(category,fetched_at DESC,id DESC);
CREATE INDEX idx_articles_fetched_id ON articles(fetched_at DESC,id DESC);
CREATE INDEX idx_articles_body_summary ON articles(body_fetched_at DESC,id DESC) WHERE body IS NOT NULL AND summary IS NULL;
CREATE INDEX idx_comments_article_id_id ON comments(article_id,id DESC);
CREATE INDEX idx_thoughts_user_id_id ON thoughts(user_id,id DESC);
CREATE INDEX idx_issue_generation_issues_generation_updated ON issue_generation_issues(generation_id,updated_at DESC,issue_id DESC);
