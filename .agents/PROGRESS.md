---
project: prism-api
created: 2026-10-27
updated: 2026-10-27
---

# Progress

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
## Phase 5 Comments

- 5a/5b/5c 구현 완료. issue-level comments, reactions, report, block, AI fallback.
