-- Record when a comment body was edited so clients can show an honest edit time.
ALTER TABLE comments ADD COLUMN edited_at INTEGER;
