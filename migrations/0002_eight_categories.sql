UPDATE articles SET category='IT과학' WHERE category='기술';
INSERT OR IGNORE INTO interests(user_id, category)
  SELECT user_id, 'IT과학' FROM interests WHERE category='기술';
DELETE FROM interests WHERE category='기술';
