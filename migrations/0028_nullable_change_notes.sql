-- Empty generation is a settled marker with no public note.
CREATE TABLE issue_change_notes_nullable (
  issue_id INTEGER PRIMARY KEY,
  change_note TEXT,
  change_note_model TEXT,
  marker INTEGER NOT NULL,
  generated_at INTEGER NOT NULL
);
INSERT INTO issue_change_notes_nullable(issue_id,change_note,change_note_model,marker,generated_at)
  SELECT issue_id,NULLIF(change_note,''),CASE WHEN change_note='' THEN NULL ELSE change_note_model END,marker,generated_at
  FROM issue_change_notes;
DROP TABLE issue_change_notes;
ALTER TABLE issue_change_notes_nullable RENAME TO issue_change_notes;
