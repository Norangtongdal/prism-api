---
project: prism-api
created: 2026-10-27
updated: 2026-10-29
---

# TODO

## High Priority

- [ ] Confirm OpenRouter provides an enforceable per-request billing ceiling compatible with the `$20` monthly budget; until verified, treat D1 accounting as a soft reservation ledger and do not claim a hard billing cap.
- [ ] Decide unsafe-link allowed domains, accumulated-report auto-hide thresholds, and report-result notifications; no Figma policy is specified.
- [ ] Implement Settings block-list route after the Settings phase; Phase 5 currently exposes only the authenticated block count and server filtering.
- [ ] Generate Opinion Map groups in Phase 6; until groups exist, diverse comment sort falls back to latest.

- [x] 2026-10-27 — Phase 2 Home account cursor API, all-issues server count, local-only migration, auth/isolation/full-count tests completed and merged to develop / DEC-002.
- [x] 2026-10-27 — 0008 category migration을 local D1에 적용하고 `articles`, `issues`, `interests`의 legacy category 제거/변환을 확인했다 / DEC-001.
- [ ] Remote/production migration은 별도 사용자 승인, backup, foreign-key/data preflight 전 적용하지 않는다 / DEC-001.

## Medium Priority

- [ ] Daum `환경` 또는 `교육`에 허용된 신뢰성 있는 server-rendered section source가 있는지 추후 재확인한다 — 확인 전 unmapped 유지 / DEC-001.

## Low Priority

- 해당 없음.

## Completed

- [x] 2026-10-29 — 승인된 production rollout에서 remote migration `0014_activity_briefing.sql`을 적용했다. 이전 migration과 새 migration 모두 `wrangler d1 migrations list --remote`에서 pending 없음; backup/restore rehearsal, schema/FK/count 검증 완료. Worker version 기록은 `.agents/PROGRESS.md` 참조.
- [x] 2026-10-29 — issue-level saved/thought APIs, migration 0014 backfill, owner-scoped M01 edit/delete, Activity comments, structured Briefing generation/cache, and legacy article-save response compatibility 구현 및 테스트 완료. Migration은 local D1에서만 확인.
