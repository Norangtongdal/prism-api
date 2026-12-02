CREATE TABLE booth_surveys (user_id INTEGER NOT NULL REFERENCES users(id), issue_id INTEGER NOT NULL, answers_json TEXT NOT NULL, submitted_at INTEGER NOT NULL, PRIMARY KEY(user_id, issue_id));
CREATE TABLE booth_events (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), issue_id INTEGER NOT NULL, step TEXT NOT NULL, action TEXT NOT NULL, value TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX booth_events_issue_created ON booth_events(issue_id, created_at);
