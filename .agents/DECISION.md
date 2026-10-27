---
project: prism-api
created: 2026-10-27
updated: 2026-10-27
decision_count: 1
decisions: [DEC-001]
---

# Decisions

## DEC-001 — 앱과 공유하는 최종 Figma 8개 category contract

- **Date**: 2026-10-27
- **Status**: Active

### Context

사용자가 승인한 교차 프로젝트 DEC-009 및 앱 DEC-010은 최종 Figma의 정치, 사회, 경제, 국제, 환경, 과학·기술, 교육, 문화를 앱/API 전체 contract로 지정한다. 기존 `IT과학`, `생활`, `스포츠` 저장값과 Daum crawler mapping은 새 contract에 맞지 않는다.

### Decision

API category validation, `/v1/categories`, article/issues classification, and interest persistence use the same 8 values. Migration maps `IT과학` to `과학·기술` and removes legacy `생활`/`스포츠` values. Confirmed Daum mappings use politics, society, economy, world, tech, and culture routes; `환경` and `교육` remain selectable but unmapped until a reliable allowed section is verified.

### Consequences

Migration `0008_figma_categories.sql` is local-testable but may be blocked when unsupported article rows have dependent saved/comment/thought records; no dependent user records are automatically deleted. Remote/production apply requires separate explicit approval and preflight. No Daum section semantics are guessed.

### Alternatives

- Retain legacy unified taxonomy: conflicts with user-approved final Figma contract.
- Map `환경` or `교육` to unrelated Daum routes: unsupported by observed source semantics and excluded.
