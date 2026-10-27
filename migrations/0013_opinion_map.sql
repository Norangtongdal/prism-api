CREATE TABLE opinion_map_analyses (
  issue_id INTEGER PRIMARY KEY,
  analyzed_at INTEGER NOT NULL,
  public_comment_count INTEGER NOT NULL CHECK(public_comment_count >= 0),
  result TEXT NOT NULL
);
