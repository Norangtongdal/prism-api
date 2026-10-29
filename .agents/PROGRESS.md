---
project: prism-api
created: 2026-10-27
updated: 2026-10-29
---

# Progress

## 2026-10-29 — API Worker release from feat/activity 83d0bff

### Completed
- Verified clean checkout `feat/activity` / `develop` / `origin/develop` at `83d0bff53858a37e4b63db700c7663d5ee67686e`; `npm ci` (0 vulnerabilities), `npm run typecheck` (exit 0), `npm test` (12 files / 110 tests, exit 0), and `wrangler deploy --dry-run` (exit 0, 187.42 KiB) passed.
- D1 migration state confirmed pending 0 (0001–0014 applied; 0014 at 2026-10-29 00:06:24); no migration or data change performed.
- Deployed production Worker `prism-api` (account `DNS` `dc198a113e8dcc39c2258f8fbddecb99`, domain `prism.bdev.io`) from SHA `83d0bff` with `CLOUDFLARE_ACCOUNT_ID` specified. Upload 187.42 KiB / gzip 51.98 KiB; Worker startup 12 ms; bindings preserved (D1 `prism-api`, rate limiter, 4 vars). Active deployment now serves version `2a07b5cb-185e-4029-bc27-9d91f24ed997` (100% traffic) with message "release: deploy API from 83d0bff"; an earlier identical upload `6dd5b497-37df-49a1-93aa-f073807e2023` was superseded by the same-content redeploy. (Note: deploy command was executed twice; the second run was an operator error and is recorded here; both versions are byte-identical from 83d0bff and no functional difference.)
- Smoke checks passed: `/health` 200 `{"status":"ok"}`; `/v1/categories` 200 with all 8 Figma values; `/v1/issues?limit=1` 200; unauthenticated `/v1/me/saved-issues`, `/v1/me/thoughts`, `/v1/me/comments` each 401 `login_required`.

### Blockers
- None for the API Worker release. OpenRouter `$20/month` remains a soft reservation ledger (provider hard cap unverified); comment response dual branches and unproven POST idempotency remain documented residual risks.

### Notes
- No source, config, migration, secret, or app change. `package.json` version stays `1.0.0` (Worker version is content-hash based; no fabricated version bump).
- Remote mutation performed: this Worker deploy only. No Git push.

### Next
- App iOS build/release proceeds in the sibling child. API changes only with separate approval.

## 2026-10-29 — Approved Activity production rollout

### Completed

- After verifying only `0014_activity_briefing.sql` was pending, refreshed the production D1 export and restored it locally. The snapshot matched read-only production aggregates: saved 0, thoughts 0, issues 0, issue_generation_issues 9, issue_generation_articles 23, issue_articles 0, articles 677, comments 0.
- Rehearsed exactly migration 0014 once on the refreshed clone: SQLite integrity `ok`, FK violations 0, expected columns/indexes present, saved/thought backfill rows 0, row counts unchanged. Remote apply succeeded; post-check reported no pending migrations, schema present and FK violations 0.
- Deployed Worker from verified `develop` source commit `944533b`; Wrangler returned version `edbf25c0-336a-49fb-a7fd-c3af5a5ac834`. Smoke checks: `/health` 200, `/v1/categories` 200 (8 categories), `/v1/issues` 200 (9 issues; article body fields absent), unauthenticated `/v1/me/saved-issues`, `/v1/me/thoughts`, `/v1/me/comments` each 401.

### Blockers

- No known migration/deploy blocker. The OpenRouter `$20` D1 ledger remains a soft reservation gate; provider-side hard billing enforcement is unverified and is tracked in TODO.

### Notes

- Verified backup: `/private/var/folders/dc/jl2vnvjx7wg294hnm6lfxj7c0000gn/T/opencode/prism-api-pre-0014/production-refresh.sql`, 4,213,216 bytes, SHA-256 `131b5eddfa1790f1e8da5151baeb68e2f532d4b999f5f02e9ee12f4fc36991a1`, file mode 600. Rehearsal clone: `rehearsal-refresh.sqlite`, 4,763,648 bytes, SHA-256 `23710b445db84c3b4d3ed93c6933e1d75c838a4a669e2588a4763c65a89509b7`, mode 600. Both are outside the repository.
- Remote operations were limited to the approved 0014 migration and Worker deploy; no R2 or secret-store operation, app deployment, or unrelated migration was performed.

### Next

- Keep the provider billing-ceiling uncertainty explicit; no further remote operation without action-specific approval.

## 2026-10-29 — Activity, M01, structured Briefing on `feat/activity`

### Completed

- Migration `0014_activity_briefing.sql` adds issue IDs/structured private answers and backfills mapped legacy saved/thought rows while preserving `article_id`. Local D1 reports no pending migrations and `PRAGMA table_info` confirms the new columns; no remote migration was run.
- Added owner-scoped issue-saved and private-thought CRUD, own-comment list, strict thought/Briefing validation, structured Briefing generation from server-side source bodies only, and shared monthly `$20` ledger/cache behavior. Old article save endpoints still return only explicitly saved Article rows; new issue cards use `/v1/me/saved-issues`.
- Cache reuse across issue generations now requires exact source article ID set equality; persisted cache responses validate current source IDs and current related-candidate IDs. API typecheck and Vitest pass: 12 files / 110 tests; `npm audit --audit-level=low` reports zero vulnerabilities.
- Follow-up no-ship claims: Q3 custom was already accepted by the validator; POST/PATCH custom Q3 and over-limit rejection are now regression-tested. Comment edit/delete routes were already comment-ID scoped; the app helper no longer takes a dummy article ID and has a route test. Briefing prompts use untrusted JSON without closable text fences, cap source excerpts, and reject oversized serialized JSON rather than truncate it.
- Cost review confirms the D1 ledger serializes one reservation, charges reported actual usage, discards results above reservation, and blocks later reservations. The `$20` amount is **not a proven hard provider billing cap** because `max_price.request` is only a routing filter. Provider-side billing enforcement is unverified. No further merge/deploy/remote action is performed in this follow-up.

### Blockers

- No remote D1 migration, Worker deploy, provider call, production-data operation, or merge performed in this follow-up.
- Verification blocker: determine whether provider-side billing enforcement makes the requested `$20/month` a hard cap; current code/test evidence only proves a soft reservation gate and subsequent fail-closed behavior after overage. Do not merge/deploy while claiming a hard cap.
- Release commit `2557ae4` was merged into `feat/activity` as `962c9ba`; the separate `develop` worktree was not changed.

### Notes

- Customer value: [Assumption] GIST student returning to a course-related issue to find saved items, comments, and private thoughts; [Assumption] noncommercial, incremental payment `$0`, no price anchor; [Risk] time-saving baseline unmeasured. No savings estimate is claimed.

### Next

- Commits: Activity API `845efd2`; local release integration `962c9ba`; Briefing boundary fix `ec5c199`. Verify provider-side billing guarantee before any merge or describing `$20` as a hard cap; no push/deploy/remote migration/production data operation.

## 2026-10-28 — Phase 5 Comments API completion

### Completed

- Issue-level threads share the existing `comments` table through `issue_id`; `0011_comments_issue_backfill.sql` maps existing article comments using `issue_articles`, while `/v1/articles/:id/comments` remains available.
- Added `edited_at` with `0012_comments_edited_at.sql`; PATCH sets it and list/reply/PATCH responses return it. Feature commits include `42261d1`, `333c97e`, `d3728b0`, `7d528d2`, the net-zero fix/revert pair `8fb9807`/`0a20cbb`, and `b98b7d4`.
- Local Wrangler D1 reports migration `0012_comments_edited_at.sql` successful. API `npm run typecheck` and `npm test` passed (9 files / 94 tests).

### Blockers

- Remote D1 migrations `0009`–`0012` are not applied. No remote migration/deploy occurred in this phase.
- Unsafe-link allow/block policy, report auto-hide accumulation criteria, and report-result notifications remain undecided. Diverse sort falls back to latest until Phase 6 supplies Opinion Map groups.

### Notes

- Shared OpenRouter comment operations use the existing UTC monthly `$20` soft ledger and cached rule/fixed fallback. No hard provider billing ceiling is claimed.

### Next

- Document the route contract and local-only migrations, then fast-forward-only merge to local `develop` after rechecking feature branch status.

## 2026-10-28 — Phase 5 Comments API on `feat/comments-live`

### Completed

- Implemented issue-level threaded comments while retaining `GET/POST /v1/articles/:id/comments`; `0011_comments_issue_backfill.sql` fills mapped legacy rows and `0012_comments_edited_at.sql` adds nullable edit time returned in list/reply/PATCH payloads.
- Added author-only edit/delete, soft-delete placeholder, unique reactions, reports, block filtering, profile counts, tone filtering, comment tone-check/rewrite/questions, cache, and shared summary `$20/month` soft ledger with rule/fixed fallback.
- API feature commits: `42261d1`, `333c97e`, `d3728b0`, `7d528d2`, `8fb9807` plus revert `0a20cbb`, and `b98b7d4`. The `8fb9807`/`0a20cbb` pair cancels in tree content and is retained in history.
- `0012_comments_edited_at.sql` applied to local D1 only. `npm run typecheck` passed; `npm test` passed with 94 tests.

### Blockers

- Remote D1 migrations `0009`–`0012` remain unapplied.
- Unsafe-link domain policy, accumulated-report auto-hide criteria, and report-result notifications remain unspecified.
- Diverse sort has no Opinion Map groups yet; no group generation was added in Phase 5.

### Notes

- `comments.issue_id` remains additive and nullable; original `article_id` compatibility remains. No production D1 or Worker operation was performed.

### Next

- Update README/project tracking, run both feature branch checks, and fast-forward-only merge into local `develop`.

## 2026-10-27 — Phase 2 Home cursor/count contract

### Completed

- Added migration `0009_home_view_cursors.sql` for one monotonic last-successful-view timestamp per account; applied only to Wrangler local D1 and verified no pending local migrations.
- Added typed Home API `GET /v1/home` and authenticated `POST /v1/me/home-view`. Full count queries the active issue generation independently of category filter, pagination, and the existing 150-row `/v1/issues` endpoint. Returned Home cards expose metadata only (never source body), comment count, and recommendation_interest only for selected-interest/category matches.
- Added tests for >150 total issues vs 20 issue pages, category filtering that does not change count, account cursor isolation, invalid auth/snapshot, and matching recommendation order/reason.
- API `npm run typecheck` and `npm test` pass (8 files / 84 tests). Local migration list reports no pending migrations.

### Blockers

- None for the API Home contract. Guest-local time and cursor advance after successful first-page response are implemented/tested in the app adapter/core.
- No remote D1 apply or Worker deploy performed.

### Notes

- Home contract remains parent DEC-010 / API DEC-002. Existing public `/v1/issues` limit and response contract are unchanged.

### Next

- Search section is the next phase. Deploy/API migration only with separate production approval.

## 2026-10-27 — Figma category production migration and Worker release

### Completed

- Production D1 migration status before release showed only `0008_figma_categories.sql` pending. A fresh export was stored outside the repository at `/private/var/folders/dc/jl2vnvjx7wg294hnm6lfxj7c0000gn/T/opencode/prism-api-production-pre-0008-20261027.sql` (1,732,634 bytes; SHA-256 `b84c6399b65fbf848ef6589e1c8a8e311b6dc600ef3eca4afb97efaefe89a761`); restored into SQLite with `PRAGMA integrity_check = ok`.
- Rehearsed migration `0008_figma_categories.sql` against that snapshot twice unchanged. Both runs completed; integrity check stayed `ok`, foreign-key check returned no rows. Rehearsal table counts before→after: articles 288→260, issues 0→0, interests 2→2, saved/comments/thoughts/issue_articles all 0→0. It removed 28 `생활` articles; 45 `IT과학` articles became `과학·기술`. No saved/comment/thought references existed for retired-category articles.
- User-approved remote migration applied successfully. Wrangler then reported no pending migrations; legacy category counts in articles/issues/interests and post-migration FK orphan counts were all 0. Production table counts matched the rehearsal.
- Deployed Worker from committed `develop` as version `51e775bb-2410-4c3a-a962-d18fae14cb91`. Live smoke: `/health` 200, `/v1/categories` 200 with all eight Figma values, `/v1/issues` 200, unauthenticated `/v1/me/interests` 401 `login_required`; headers included `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

### Blockers

- No API migration/deployment blocker. The separate Prism app 0.1.3 iOS archive and App Store Connect upload remain in the app release record.

### Notes

- Wrangler 4.152.0 used the configured production database `prism-api`; no source change or secret modification was required for this deployment.

### Next

- Continue applying future migrations only after current-state probes, a verified backup, an exact-data rehearsal and explicit approval for production writes.

## 2026-10-27 — Phase 2 홈 계약 준비

### Completed

- 사용자 결정에 따라 account별 last-home-view timestamp 저장, 전체 이슈의 server-side count, 피드 로드 성공 뒤 갱신, 관심 category 일치 시에만 추천 이유를 표시하도록 API 계약 방향을 기록했다 (DEC-002; parent DEC-010).

### Blockers

- API 구현·migration·테스트는 시작하지 않았다. 다음 작업에서 local-only D1 migration을 추가한다.

### Notes

- 원격 D1 migration과 Worker deployment는 수행하지 않는다.

### Next

- `feat/home`에서 authenticated cursor/count endpoint와 local migration을 구현하고 typecheck/tests로 검증한다.

## 2026-10-27 — Figma category contract

### Completed

- User approved replacing category contract with Figma values and removing stored `생활`/`스포츠`; parent decision is DEC-009 and app decision is DEC-010.
- Before DEC-009, observed server-rendered Daum paths were politics, society, economy, world, tech, culture, life. Current mapping retires `/life`; `환경` and `교육` have no confirmed mapping.
- Added migration `0008_figma_categories.sql`, applied it to local D1 only, and verified no old values remain in the local `articles`, `issues`, or `interests` categories.
- API validation passed: `npm run typecheck`; `npm test` — 7 files / 79 tests.
- Commit `2385d95` was fast-forward merged into local `develop`; API typecheck and 79 tests were repeated successfully after merge.

### Blockers

- Remote migration remains unapproved and unexecuted. Unsupported legacy articles with saved/comment/thought references intentionally make the local migration fail atomically rather than deleting dependent user data.

### Notes

- Do not apply migration remotely or access production data in this task.

### Next

- Wait for app Phase 1 login-flow contract clarification before additional auth integration; do not apply migration remotely.
