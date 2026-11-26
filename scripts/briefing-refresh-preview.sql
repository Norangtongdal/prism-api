-- Deterministic selection of the twenty most recent published briefings.
--
-- The rule is the one frozen in src/adapters/briefing-refresh.ts: a briefing is
-- public when its cached `briefing_data` is non-null on the singleton live
-- generation, on an archived issue that no live row shadows, or on a published
-- team issue. Public briefings are ordered by the newest member/source article
-- `articles.fetched_at` DESC, then issue id DESC; the first 20 ids are frozen.
-- `updated_at` is not the key because every hourly rebuild rewrites it.
--
-- Read-only. Preview locally or remotely with:
--   npx wrangler d1 execute prism-api --remote --json \
--     --command "$(cat scripts/briefing-refresh-preview.sql)"
-- Run it before reusing the frozen list for a different date.
WITH pool AS (
  SELECT 'live' AS pool, i.issue_id AS id, i.title AS title, i.category AS category, i.updated_at AS updated_at,
    (SELECT MAX(a.fetched_at) FROM issue_generation_articles ia JOIN articles a ON a.id=ia.article_id
      WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key) AS recency,
    LENGTH(i.briefing_data) AS bytes
  FROM issue_generation_issues i JOIN issue_generation_state s ON s.generation_id=i.generation_id
  WHERE s.singleton=1 AND i.briefing_data IS NOT NULL
  UNION ALL
  SELECT 'archived', z.issue_id, z.title, z.category, z.updated_at,
    (SELECT MAX(a.fetched_at) FROM archived_issue_articles za JOIN articles a ON a.id=za.article_id WHERE za.issue_id=z.issue_id),
    LENGTH(z.briefing_data)
  FROM archived_issues z
  WHERE z.briefing_data IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN issue_generation_state s2 ON s2.generation_id=c.generation_id
      WHERE s2.singleton=1 AND c.issue_id=z.issue_id)
  UNION ALL
  SELECT 'team', t.id, t.title, t.category, t.updated_at,
    (SELECT MAX(a.fetched_at) FROM team_issue_sources ts JOIN articles a ON a.id=ts.article_id WHERE ts.issue_id=t.id),
    LENGTH(t.briefing_data)
  FROM team_issues t WHERE t.status='published' AND t.briefing_data IS NOT NULL
)
SELECT pool,id,category,recency,updated_at,bytes,title FROM pool ORDER BY recency DESC,id DESC LIMIT 20;
