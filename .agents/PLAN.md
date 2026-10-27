---
project: prism-api
created: 2026-10-27
updated: 2026-10-27
current_phase: 2
---

# Plan

## Context / Problem / Goal / Non-Goals / Constraints

- Context: 앱 Phase 1은 최종 Figma category 선택을 기존 관심사 API에 저장한다.
- Problem: 기존 앱/API 공통 taxonomy가 최종 Figma의 category 이름과 다르다.
- Goal: 새 8개 contract와 레거시 로컬 migration을 앱과 함께 검증한다.
- Non-Goals: Remote/production D1 apply, secrets 변경, robots-disallowed crawl.
- Constraints: `IT과학`은 `과학·기술`로 전환하고 저장 관심사 `생활`·`스포츠`는 제거한다. `환경`·`교육`은 API 선택 가능하되 Daum source gap으로 남긴다.

## Phases

1. **완료 — category contract**: worker types/validation/API, crawler mapping, migration, fixtures, tests, docs 동기화; local D1만 적용.
2. **완료 — redesign home cursor/count contract**: account-owned last-home-view timestamp, 전체 이슈 서버 count, auth/isolation tests 및 local-only migration; sibling app은 성공한 feed load 뒤 cursor 갱신, guest는 device-local timestamp, recommendation reason은 interest/category 일치 시만 표시.
3. **대기 — 원격 migration/deploy**: 별도 사용자 승인 및 data/foreign-key preflight 뒤에만 적용.

## Milestones

| Milestone | Target Date | Status |
|---|---|---|
| Figma category contract + local migration | 2026-10-27 | complete; local only |
| Remote D1 apply | 미정 | approval required |
