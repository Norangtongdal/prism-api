-- AI briefing cache for admin-registered team issues. A published team issue
-- without a cached briefing is picked up by the existing scheduled AI stage;
-- a PUT that replaces the content clears both columns so the next run
-- regenerates it. The deterministic fallback stays in the public projection.
ALTER TABLE team_issues ADD COLUMN briefing_data TEXT;
ALTER TABLE team_issues ADD COLUMN briefing_model TEXT;
