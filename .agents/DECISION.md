---
project: prism-api
created: 2026-10-27
updated: 2026-10-30
decision_count: 6
decisions: [DEC-012, DEC-011, DEC-004, DEC-003, DEC-002, DEC-001]
---

# Decisions

<!-- NOTE: DEC-005–DEC-010은 이 파일 이전 기록 또는 교차 프로젝트/README 참조로 쓰였다. 새 항목 번호는 DEC-011부터 이어간다. -->

## DEC-012 — 추천 개인화 preference를 API에 영속화하고 홈 피드에 반영한다

- **Date**: 2026-10-30
- **Status**: Active

### Context

사용자 결정은 "추천 설정 전체"; "기존 기준 전체"; "개인화만 끄기"다. 설정 화면이 개인화 on/off를 제공하려면 계정별로 값을 저장할 계약이 필요하고, off일 때 추천 정렬·추천 이유가 실제 홈 피드 응답에서 달라져야 한다.

### Decision

`user_recommendation_settings(user_id, personalization)`를 추가하고 authenticated `GET/PUT /v1/me/recommendation`으로 `{personalization: boolean}`(기본 on)을 제공한다. `homeFeed`는 personalization이 off면 관심 분야 기반 정렬(`interest_match` 우선)과 `recommendation_interest`를 비활성하고 `추천순`은 일반 최신순과 동일하게 동작한다. `추천순`/`최신순` 정렬 자체와 응답의 `interests` 목록은 유지한다. 값은 boolean만 허용하며 그 외는 400이다.

### Consequences

계정별 opt-out이 서버 권위로 저장돼 클라이언트가 정렬 규칙을 재현할 필요가 없다. 저장된 설정이 없으면 기본 on이라 기존 계정 동작이 바뀌지 않는다. 추천 기준(관심 분야) 자체의 편집은 기존 `/v1/me/interests`가 계속 담당한다. Migration 0015는 로컬·테스트 전용이다.

### Alternatives

- 추천순 정렬 자체를 끄게 함: "개인화만 끄기" 결정과 달라 기각.
- 클라이언트 로컬 저장: 서버 응답·정렬이 계정 간 일관되지 않아 기각.
- 별도 `recommendation` 테이블 신설: 단일 boolean에 과하고 마이그레이션 비용만 늘어 기각.

## DEC-011 — 공개 닉네임을 계정 이메일과 분리한다

- **Date**: 2026-10-30
- **Status**: Active

### Context

댓글·답글·프로필 통계 표시명이 `nicknameFromEmail`(이메일 local part)로 파생되는 개인정보 노출 경로였고, 차단 목록만 비식별 중립 라벨로 임시 수정돼 있었다. 사용자 결정은 "별도 공개 닉네임"; "중립 기본값 + 변경"; "중복 허용"이다. 표시 정체성을 이메일에서 분리하려면 저장 컬럼과 응답 계약을 함께 바꿔야 한다.

### Decision

`users.nickname`(nullable)을 추가하고(`0015_public_profile.sql`) 기존 행은 중립 기본값 `프리즘 사용자`로 백필한다. authenticated `GET/PUT /v1/me/profile`로 조회·수정하며, `validNickname`이 trim 후 1–20 code point이고 Unicode `\p{Cc}`/`\p{Cf}`를 거부하되 국제 문자·이모지에 필요한 ZWJ/ZWNJ는 허용한다. 중복은 허용한다(유일성 없음). 댓글·답글·프로필 통계·차단 목록은 `users.nickname`(미설정 시 중립 기본값)을 직렬화하고 `nicknameFromEmail`은 제거한다.

### Consequences

이메일 local part가 어떤 공개 응답에도 나오지 않는다. 닉네임 미설정 계정은 중립 기본값으로 표시된다. 사용자가 이메일을 닉네임으로 입력할 수 있으므로 "계정 이메일은 자동으로 공개되지 않는다"는 의미만 문서·앱 문구로 안내한다. Migration 0015는 로컬·테스트 전용이며 원격 미적용 상태에서 이 엔드포인트와 `users.nickname` 조회 경로는 실패한다.

### Alternatives

- 이메일 local part 유지 + 중립 라벨: 사용자가 분리를 선택해 기각.
- `users.nickname`을 NOT NULL + 즉시 유일: 중복 허용 결정과 다르고 백필 충돌 위험이 있어 기각.
- 전체 `\p{Cf}` 허용: bidi/zero-width로 표시명 위조가 가능해 기각(ZWJ/ZWNJ만 예외).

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
