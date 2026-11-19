-- Representative article photo (MVP 8010:156). The og:image URL is stored only when it passes
-- the https + observed-Daum-host check at the crawl boundary. Existing rows stay NULL until the
-- normal crawl refreshes them; there is no backfill write.
ALTER TABLE articles ADD COLUMN image_url TEXT;
