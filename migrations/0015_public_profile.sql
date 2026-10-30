-- Public nickname decoupled from the account email, plus the recommendation
-- personalization preference. LOCAL/TEST ONLY: not applied remotely.
ALTER TABLE users ADD COLUMN nickname TEXT;
UPDATE users SET nickname = '프리즘 사용자' WHERE nickname IS NULL OR trim(nickname) = '';
CREATE TABLE user_recommendation_settings (user_id INTEGER PRIMARY KEY REFERENCES users(id), personalization INTEGER NOT NULL DEFAULT 1);
