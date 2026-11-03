-- Per-target provider-failure accounting for the summary backoff. A target
-- that failed SUMMARY_BACKOFF_MAX_ATTEMPTS consecutive provider attempts is
-- skipped until its last attempt is older than the cooldown, then retried.
CREATE TABLE summary_backoff (
  kind TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  last_attempt INTEGER NOT NULL,
  PRIMARY KEY(kind, target_id)
);
