-- Anonymous device identity (DEC-261116-anonymous-device-identity-7c1d).
-- Applied to local and remote D1 (prism-api) after the user-approved migration round.
--
-- Email and password_hash keep their NOT NULL contract: an anonymous account
-- stores a synthetic non-routable address (`anon+<uuid>@local.invalid`) and an
-- unusable random hash, so every existing account query and the owner()/Bearer
-- session contract keep working unchanged.
--
-- SQLite cannot add a UNIQUE column to an existing table, so `device_key` gets a
-- partial unique index instead. The partial predicate keeps legacy rows (NULL)
-- out of the uniqueness constraint.
ALTER TABLE users ADD COLUMN is_anonymous INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN device_key TEXT;
CREATE UNIQUE INDEX users_device_key ON users(device_key) WHERE device_key IS NOT NULL;
