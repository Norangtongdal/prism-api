---
project: prism-api
created: 2026-10-27
updated: 2026-10-27
---

# Progress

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
