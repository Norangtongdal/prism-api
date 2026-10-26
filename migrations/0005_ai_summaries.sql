ALTER TABLE articles ADD COLUMN summary TEXT;
ALTER TABLE articles ADD COLUMN summary_model TEXT;
ALTER TABLE issues ADD COLUMN summary TEXT;
ALTER TABLE issues ADD COLUMN summary_model TEXT;
CREATE TABLE summary_budget (
  month TEXT PRIMARY KEY,
  spent_micros INTEGER NOT NULL DEFAULT 0 CHECK(spent_micros >= 0),
  reserved_micros INTEGER NOT NULL DEFAULT 0 CHECK(reserved_micros >= 0),
  reserved_at INTEGER,
  reservation_id TEXT
);
