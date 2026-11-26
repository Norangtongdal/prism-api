-- Deterministic candidate list for the one-time editorial briefing patch.
--
-- Read-only. Ordered by the newest member/source article `articles.fetched_at`
-- DESC, then issue id DESC, over the public read pool: live generation wins,
-- archived rows shadowed by a live row and hidden rows are excluded, and
-- published team issues are included with the newest fetched_at of their
-- `team_issue_sources` articles (the same combined ranking the public list
-- builds). A row here can still fail to render: the response serializer
-- re-validates the cached briefing against the issue's current source and
-- related-candidate ids. Confirm rendering with
-- `GET https://prism.bdev.io/v1/issues/{id}` and keep the latest twenty that
-- return a non-empty `briefing`. Snapshot 2026-11-26T14:40Z: 60 candidates, 30
-- rendered. The cutoff is the twentieth rendering row (7417, fetched_at
-- 1795399225 = 2026-11-23T02:00:25Z). The only published team issue with a cached
-- briefing (8187) has admin-created sources whose fetched_at is 0, so 416
-- combined rows rank above it and 0 team rows sit at or above the cutoff: the
-- frozen twenty are unchanged and the patch tool keeps handling only crawler
-- rows. Probe that count with:
--   WITH ... same pool ... SELECT pool,id,recency,
--     (SELECT COUNT(*) FROM pool p2 WHERE p2.recency>pool.recency
--       OR (p2.recency=pool.recency AND p2.id>pool.id)) AS rows_above
--   FROM pool WHERE pool='team';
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
  UNION ALL
  SELECT 'team', t.id, t.title, t.category,
    (SELECT MAX(a.fetched_at) FROM team_issue_sources ts JOIN articles a ON a.id=ts.article_id WHERE ts.issue_id=t.id)
  FROM team_issues t WHERE t.status='published' AND t.briefing_data IS NOT NULL
)
SELECT pool, id, category, recency, title FROM pool ORDER BY recency DESC, id DESC LIMIT 60;
