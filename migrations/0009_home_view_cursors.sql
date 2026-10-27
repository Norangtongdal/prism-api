CREATE TABLE home_view_cursors (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_viewed_at INTEGER NOT NULL CHECK(last_viewed_at >= 0)
);
