-- Video items in the related-articles list (2026-12-08 user feedback). `video_url` marks an
-- article as a video and stores the video page URL; the existing `image_url` (0021) doubles as
-- its thumbnail. Only curated rows (team sources, editorial patches) ever set it: the Daum
-- crawl boundary writes news articles, not videos, so crawled rows keep `video_url` NULL.
ALTER TABLE articles ADD COLUMN video_url TEXT;
