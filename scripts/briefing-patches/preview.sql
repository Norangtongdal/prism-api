-- Deterministic candidate list for the one-time editorial briefing patch.
--
-- Read-only. Ordered by the newest member/source article `articles.fetched_at`
-- DESC, then issue id DESC, over the public read pool (live generation wins;
-- archived rows shadowed by a live row and hidden rows are excluded). This is
-- the same pool the public detail route reads, so a row here can still fail to
-- render: the response serializer re-validates the cached briefing against the
-- issue's current source and related-candidate ids. Confirm rendering with
-- `GET https://prism.bdev.io/v1/issues/{id}` and keep the latest twenty that
-- return a non-empty `briefing` — the first 60 candidates contained 30 such rows
-- on 2026-11-26.
--
--   npx wrangler d1 execute prism-api --remote --json \
--     --command "$(cat scripts/briefing-patches/preview.sql)"
WITH active AS (SELECT generation_id FROM issue_generation_state WHERE singleton=1),
pool AS (
  SELECT 'live' AS pool, i.issue_id AS id, i.title, i.category,
    (SELECT MAX(a.fetched_at) FROM issue_generation_articles ia JOIN articles a ON a.id=ia.article_id
      WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key) AS recency
  FROM issue_generation_issues i JOIN active ON i.generation_id=active.generation_id
  LEFT JOIN issue_admin_state adm ON adm.issue_id=i.issue_id
  WHERE adm.hidden_at IS NULL AND i.briefing_data IS NOT NULL
  UNION ALL
  SELECT 'archived', a.issue_id, a.title, a.category,
    (SELECT MAX(x.fetched_at) FROM archived_issue_articles za JOIN articles x ON x.id=za.article_id WHERE za.issue_id=a.issue_id)
  FROM archived_issues a
  LEFT JOIN issue_admin_state adm ON adm.issue_id=a.issue_id
  WHERE adm.hidden_at IS NULL AND a.briefing_data IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN active ON c.generation_id=active.generation_id WHERE c.issue_id=a.issue_id)
)
SELECT pool, id, category, recency, title FROM pool ORDER BY recency DESC, id DESC LIMIT 60;
