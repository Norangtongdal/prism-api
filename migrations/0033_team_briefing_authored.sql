-- Team-issue briefing overrides and regeneration marker (DEC-261209-team-briefing-authored-5d1e).
-- `briefing_authored_json`: admin-written question/impacts/facts/fact_titles/related.
-- NULL means every briefing field comes from the AI cache. The generator never writes it.
-- `briefing_stale_token`: set by a summary/body/source edit or the regenerate route.
-- The previous `briefing_data` stays public until a generation for this token succeeds.
ALTER TABLE team_issues ADD COLUMN briefing_authored_json TEXT;
ALTER TABLE team_issues ADD COLUMN briefing_stale_token TEXT;
