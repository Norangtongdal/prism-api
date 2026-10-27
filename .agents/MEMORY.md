---
project: prism-api
created: 2026-10-27
updated: 2026-10-27
---

# Memory

## Patterns

- `src/types.ts:CATEGORIES` is the shared source for category response and `validCategory`; crawler `SECTIONS` maps only verified Daum routes.
- Database migrations are versioned under `migrations/` and local-only validation uses Wrangler D1 local state.

## Heuristics

- Keep category options selectable even when no source currently maps to them; represent source gaps in `UNMAPPED_CATEGORIES` rather than guessing.

## Anti-patterns

- Do not apply a local migration to remote D1 without separate user approval.
- Do not call robots-disallowed/internal API paths to source categories.

## Lessons Learned

- The new Figma category taxonomy is separate from what can currently be crawled from Daum; do not equate selectable categories with mapped ingestion.

## Gotchas

- Unsupported legacy article rows may have foreign-key dependents; migration must not silently delete user-owned records.

## Environment Notes

- Run `npm run typecheck`, `npm test`; local D1 uses `npx wrangler d1 migrations apply prism-api --local`.
