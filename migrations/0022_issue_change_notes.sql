-- 4-6 변경 내용 (MVP 8010:5292): one AI sentence per issue for its latest update.
-- Kept in its own table keyed by the stable issue_id instead of columns on the generation
-- rows: the hourly generation swap rebuilds those rows, and this note must survive it.
-- `marker` = floor(latest source fetched_at / 3600). The note is regenerated only when a
-- newer hour with new sources appears (marker grows), never on every crawl.
CREATE TABLE issue_change_notes (
  issue_id INTEGER PRIMARY KEY,
  change_note TEXT NOT NULL,
  change_note_model TEXT NOT NULL,
  marker INTEGER NOT NULL,
  generated_at INTEGER NOT NULL
);
