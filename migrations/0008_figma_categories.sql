-- Replace legacy IT category values and remove categories retired by the final Figma contract.
INSERT OR IGNORE INTO interests(user_id, category)
  SELECT user_id, '과학·기술' FROM interests WHERE category='IT과학';
DELETE FROM interests WHERE category='IT과학';
DELETE FROM interests WHERE category IN ('생활', '스포츠');

UPDATE articles SET category='과학·기술' WHERE category='IT과학';
UPDATE issues SET category='과학·기술' WHERE category='IT과학';
DELETE FROM issues WHERE category IN ('생활', '스포츠');
DELETE FROM articles WHERE category IN ('생활', '스포츠');
