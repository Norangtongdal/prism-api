---
project: prism-api
created: 2026-10-27
updated: 2026-10-27
---

# Goals

## Vision

Prism API의 D1 저장값, 응답, Daum ingestion이 Prism 앱의 승인된 category 계약과 일치하게 유지한다.

## Objectives

- 앱과 동일한 Figma 8개 category를 검증하고 반환한다.
- 허용된 server-rendered Daum section만 새 category로 수집한다.
- 레거시 category 저장값은 명시적 migration으로 로컬에서 변환한다.

## Success Criteria

- 앱/API의 category 값과 순서, 테스트, 로컬 migration 결과가 일치한다.
- 원격 D1 변경은 별도 명시 승인이 있기 전 수행하지 않는다.

## Non-Goals

- robots가 금지한 endpoint를 호출하거나 확인되지 않은 category 의미를 추측하지 않는다.
- 로컬 category contract 작업을 production migration 승인으로 간주하지 않는다.
