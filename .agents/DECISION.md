---
project: prism-api
created: 2026-10-27
updated: 2026-10-29
decision_count: 4
decisions: [DEC-004, DEC-003, DEC-002, DEC-001]
---

# Decisions

## DEC-004 — Add issue-level saved API without changing article contract

- **Date**: 2026-10-29
- **Status**: Active

### Context

Activity needs issue-level saved cards and M01 records keyed to issue IDs. Existing `/v1/me/saved` and article mutation routes are consumed under an article contract; returning issue-shaped rows there would silently break existing clients. Issue-generation cache data also references concrete article sources.

### Decision

Keep `/v1/me/saved` and `/v1/me/saved/:article_id` as `{items: Article[]}` with only explicitly saved article rows. Add authenticated `/v1/me/saved-issues` for issue cards and keep `/v1/issues/:id/saved` issue-scoped. Reuse prior issue summary/Briefing cache only when old and new source article ID sets match exactly; otherwise leave new-generation cache fields null.

### Consequences

Activity clients use the additive issue-level endpoint; legacy article API semantics remain stable. Changed issue source sets regenerate under the existing monthly shared budget. Migration 0014 remains local/test-only until separate approval.

### Alternatives

- Replace the old saved response with issue cards: rejected because it breaks the existing article API contract.
- Reuse cache by `cluster_key` alone: rejected because source references may be stale after source membership changes.

## DEC-002 — Phase 2 홈 account cursor 및 전체 이슈 집계

- **Date**: 2026-10-27
- **Status**: Active

### Context

Prism redesign Phase 2는 마지막 홈 조회 이후 업데이트된 이슈 수를 회원 계정 간 공유하고 게스트에겐 기기별 기준을 제공해야 한다. 기존 `/v1/issues`는 metadata 목록이지만 계정별 last-home-view 저장/집계 계약은 없다.

### Decision

사용자 결정 원문: “계정별 마지막 홈 조회 이후 (권장)”; “전체 이슈, 서버 집계 (권장)”; “피드 로드 성공 후 (권장)”; “관심 분야 일치 시만 (권장)”. API/D1은 계정별 last-home-view timestamp를 저장하고 전체 이슈에서 그 이후 갱신된 개수를 서버 집계할 계약을 제공한다. 앱은 피드 로드 성공 후 timestamp를 갱신한다. 게스트 시간은 device-local이며 API 계약 범위 밖이다. 추천 이유는 관심 분야와 issue category가 일치할 때만 제공한다. Migration은 local D1에서만 검증하며 원격 적용/배포는 별도 승인 전 금지한다.

### Consequences

API route는 인증 사용자의 ownership을 강제하고 total count 집계는 현재 목록 page cap에 종속되지 않아야 한다. Migration과 route tests는 cursor 최초 생성, 재방문, 다른 사용자 격리, 미인증 거부, 전체 집계를 다뤄야 한다.

### Alternatives

- 클라이언트가 최대 150개 issue 목록으로 count: 전체 이슈 서버 집계 요구를 만족하지 못하므로 제외.
- GET 요청만으로 cursor를 즉시 갱신: 피드 로드 실패 전에 기준시각을 이동할 수 있어 앱의 성공 후 갱신 순서를 따른다.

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

## DEC-003 — Phase 5 댓글 issue_id 추가 (article comments 보존)

- **Date**: 2026-10-27
- **Status**: Active

### Context

기존 comments 테이블은 article_id 기준. Figma 댓글은 이슈 탭과 공유되는 issue_id 기준. 기존 `/v1/articles/:id/comments` 호환을 유지하면서 issue-level 스레드를 지원해야 한다.

### Decision

`comments`에 `issue_id` 컬럼을 nullable로 추가하고 `/v1/issues/:id/comments` 엔드포인트를 추가한다. 신규 migration `0011_comments_issue_backfill.sql`은 `issue_articles` 소유 관계가 있는 기존 article comments의 issue_id를 채운다. `0012_comments_edited_at.sql`은 nullable `edited_at`을 추가해 PATCH 수정 시각을 저장하고 list/thread/PATCH 응답에 반환한다. 소유 이슈가 없는 article comment는 기존 article 경로에서 계속 읽고 쓸 수 있게 보존한다. 스레드는 parent_id(depth 1), 반응/신고/차단 테이블은 신규.

### Consequences

- 매핑된 과거 댓글은 issue-level 목록으로 이동하며 원래 article_id와 URL contract는 보존한다.
- 미매핑 article comments는 `issue_id`가 NULL로 남고 기존 article endpoint가 legacy 저장 경로를 유지한다.
- 수정 이력은 `edited_at`으로 보존하며 원문 생성 시각을 편집 시각으로 덮어쓰지 않는다.
- Migration은 로컬 D1 및 테스트에서만 적용한다. 원격 적용과 배포는 이 결정으로 승인되지 않는다.

### Alternatives

- 별도 issue_comments 테이블: 기존 데이터 단절, 선택하지 않음.
