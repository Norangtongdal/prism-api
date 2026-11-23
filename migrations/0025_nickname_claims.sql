-- Existing nicknames (including duplicates) are deliberately not backfilled.
-- Only new/changed nickname claims participate in this uniqueness table.
CREATE TABLE nickname_claims (
  normalized_nickname TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id)
);
ALTER TABLE comments ADD COLUMN nickname_snapshot TEXT;
UPDATE comments SET nickname_snapshot=(SELECT nickname FROM users WHERE users.id=comments.user_id);
