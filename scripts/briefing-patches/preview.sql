-- Deterministic candidate list for the one-time editorial briefing patch.
--
-- Read-only. Ranked by the issue's public `updated_at` DESC, then issue id DESC —
-- the ordering the public issue list itself uses (src/adapters/issues.ts:356-375
-- sorts by `issue_updated_at` DESC, id DESC; editorial pins are a separate
-- priority, not part of this ranking). The pool is the public read pool: live
-- generation wins, archived rows shadowed by a live row and hidden rows are
-- excluded, and published team issues participate with their own `updated_at`.
-- A row here can still fail to render: the response serializer re-validates the
-- cached briefing against the issue's current source and related-candidate ids.
-- Confirm rendering with `GET https://prism.bdev.io/v1/issues/{id}` and keep the
-- latest twenty that return a non-empty `briefing`.
--
-- Snapshot 2026-11-26T14:40Z: 61 of the top 120 candidates render. The twentieth
-- rendering row is 7492 (updated_at 1795464024 = 2026-11-23T20:00:24Z) and the
-- next rendering row is 7437, so the frozen twenty are exactly
-- 8377 8314 8270 8262 8248 8114 8187 8082 8018 7972 7968 7952 7877 7835 7810
-- 7798 7623 7589 7558 7492 (8187 is the published team issue; 7417 drops out).
--
--   npx wrangler d1 execute prism-api --remote --json \
--     --command "$(grep -v '^--' scripts/briefing-patches/preview.sql)"
WITH active AS (SELECT generation_id FROM issue_generation_state WHERE singleton=1),
pool AS (
  SELECT 'live' AS pool, i.issue_id AS id, i.title, i.category, i.updated_at
  FROM issue_generation_issues i JOIN active ON i.generation_id=active.generation_id
  LEFT JOIN issue_admin_state adm ON adm.issue_id=i.issue_id
  WHERE adm.hidden_at IS NULL AND i.briefing_data IS NOT NULL
  UNION ALL
  SELECT 'archived', a.issue_id, a.title, a.category, a.updated_at
  FROM archived_issues a
  LEFT JOIN issue_admin_state adm ON adm.issue_id=a.issue_id
  WHERE adm.hidden_at IS NULL AND a.briefing_data IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN active ON c.generation_id=active.generation_id WHERE c.issue_id=a.issue_id)
  UNION ALL
  SELECT 'team', t.id, t.title, t.category, t.updated_at
  FROM team_issues t WHERE t.status='published' AND t.briefing_data IS NOT NULL
)
SELECT pool, id, category, updated_at, title FROM pool ORDER BY updated_at DESC, id DESC LIMIT 120;
