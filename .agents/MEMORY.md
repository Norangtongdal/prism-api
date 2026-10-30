---
project: prism-api
created: 2026-10-27
updated: 2026-10-30
---

# Memory

## Patterns

- `src/types.ts:CATEGORIES` is the shared source for category response and `validCategory`; crawler `SECTIONS` maps only verified Daum routes.
- Database migrations are versioned under `migrations/` and local-only validation uses Wrangler D1 local state.
- Account display identity is `users.nickname` (public, non-unique, neutral default `프리즘 사용자`); comment, reply, profile-stats and block-list responses serialize it and never derive a name from `users.email` (DEC-011).
- Recommendation personalization is a persisted account flag (`user_recommendation_settings.personalization`, default on); only the recommended interest ordering and `recommendation_interest` depend on it (DEC-012).

## Heuristics

- Keep category options selectable even when no source currently maps to them; represent source gaps in `UNMAPPED_CATEGORIES` rather than guessing.

## Anti-patterns

- Do not apply a local migration to remote D1 without separate user approval.
- Do not call robots-disallowed/internal API paths to source categories.

## Lessons Learned

- The new Figma category taxonomy is separate from what can currently be crawled from Daum; do not equate selectable categories with mapped ingestion.

## Gotchas

- Unsupported legacy article rows may have foreign-key dependents; migration must not silently delete user-owned records.
- `users.nickname` exists only after `0015_public_profile.sql`: on a database without it, every path that selects `users.nickname` (comments, replies, profile-stats, block list) fails. Apply the migration locally before exercising those routes.
- `validNickname` rejects Unicode `Cc`/`Cf` but must keep ZWJ/ZWNJ (U+200C/U+200D) allowed — rejecting them breaks legitimate Indic/Arabic and emoji names.

## Environment Notes

- Run `npm run typecheck`, `npm test`; local D1 uses `npx wrangler d1 migrations apply prism-api --local`.
- If `node_modules` is damaged by a foreign package manager (a `pnpm` run left `vitest` missing and `@cloudflare/vitest-plugin` unmet), restore with the documented `npm ci` from `package-lock.json`; never edit `package.json`/`package-lock.json` to work around it.
