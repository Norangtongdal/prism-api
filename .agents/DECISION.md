---
project: prism-api
created: 2026-10-27
updated: 2026-11-03
decision_count: 8
decisions: [DEC-014, DEC-013, DEC-012, DEC-011, DEC-004, DEC-002, DEC-001, DEC-003]
---

## DEC-014 — 요약 예산 정산을 실패 클래스별로 구분하고 월 상한을 설정값으로 전환한다

- **Date**: 2026-11-03
- **Status**: Active

### Context

운영에서 provider 호출이 100% 실패(generic `http_error`)했음에도 실패 1건마다 예약 전압($0.04)이 지출로 확정되어 2026-10 원장이 상한(20,000,000µs)에 도달했고 2026-11도 상한에 도달해 모든 AI 기능이 산출물 0건으로 조용히 차단됐다. 원인 2건: (1) provider 호출 100% 실패(외부 상태 — 재개 실패 원인은 관측 후 별도 라운드), (2) settle(null)이 예약 전액을 청구하는 회계(summaries.ts settle), 그리고 월 상한이 하드코딩되어 있었다.

### Decision

(1) provider 실패 결과에 `billing`("unbilled"|"uncertain") 판별자를 타입으로 강제(openrouter.ts `providerFailure` 헬퍼)한다. 확실한 미청구 실패(`missing_key`, HTTP 400/401/402/404)는 charge 0으로 예약을 해제하고, 청구 가능성이 있는 실패(`timeout`, HTTP 408/429/502/503, 200 수신 후 `invalid_response`, 미확인 상태 `http_error`)는 기존 보수적 전액을 유지한다. (2) 월 상한을 비밀 아닌 설정값 `SUMMARY_MONTHLY_CAP_MICROS`(USD µs)로 전환한다. 미설정·0·잘못된 값은 무제한이며 wrangler.jsonc에는 값을 넣지 않는다. (3) `summary_budget_cap`과 모든 skip 사유를 구조화 로그로 남긴다. (4) `summary_backoff` 테이블로 대상별 실패 백오프를 도입한다(5회 연속 실패 후 마지막 시도가 24시간을 넘길 때까지 스킵, 이후 1회/쿨다운 재시도; 성공 시 행 삭제). (5) 카탈로그에서 삭제된 폴백 슬랙 `google/gemini-2.0-flash-lite-001`을 실측 존재·structured outputs 지원 모델 `google/gemini-2.5-flash`로 교체한다.

### Consequences

provider 거부가 예산을 소진하지 않는다 — 원장은 실제 청구만 반영한다. 상한 미설정 시 무제한 사용 가능성은 운영자가 `SUMMARY_MONTHLY_CAP_MICROS`로 관리한다(현재 무제한 배포). 실패 대상은 쿨다운 단위로 재시도되어 기아와 무한 재시도가 모두 차단된다. 요약 산출은 provider 실패 원인 수정 후에만 생성된다(다음 라운드: 요청 형식/모델/키/크레딧 원인 관측).

### Alternatives

원장 정정 SQL — 사용자 결정 보류(별도 단계). 상한 유지 — 성공 0건 상태에서 원장만 소진하는 관측된 결함을 유지하므로 기각. 실패 시 무조건 전액 유지 — 거부된 요청에 청구가 없음이 확실한 클래스까지 과금하는 결함이므로 기각.

# Decisions

<!-- NOTE: DEC-005–DEC-010은 이 파일 이전 기록 또는 교차 프로젝트/README 참조로 쓰였다. 새 항목 번호는 DEC-011부터 이어간다. -->

## DEC-013 — 48h 밖 이슈 D1 아카이브 영속화, 기사 기반 백필과 이슈 상세 계약

- **Date**: 2026-11-03
- **Status**: Active
- **Context**: 매시 세대 교체(`rebuildIssueClusters`)가 구 세대를 cascade 삭제하고, `clusterArticles`가 최근 48h(`ISSUE_WINDOW_SECONDS`)만 입력으로 받기 때문에 48h 밖 이슈는 피드에서 즉시 소멸한다. 사용자 요구("로그인 이후 처음 이슈 피드 화면에서 예전 이슈들도 볼수있게 해야함")에 따라 과거 이슈를 열람 가능하게 해야 한다. 기사는 이미 전체 노출되므로 저장된 기사(body)가 있으면 이슈 계층을 재구성할 수 있다.
- **Decision**:
  - 신규 테이블 `archived_issues`/`archived_issue_articles`(migration `0016_issue_archive.sql`, `(updated_at DESC,issue_id DESC)` 인덱스)로 48h 밖 이슈를 영속화한다. 세대 교체 시 직전 세대 이슈를 retire해 summary·summary_model·briefing_data를 그대로 이월한다(DEC-004 동일 소스셋 캐시 원칙의 아카이브 확장). 이슈가 현재 세대로 복귀하면(cluster_key 재형성 → 동일 issue_id 회수) 아카이브 행은 삭제되어 이슈 id는 최대 한 pool에만 존재한다. 복귀 시 소스셋이 동일하면 아카이브의 캐시 요약을 그대로 재사용하고, 달라지면 NULL로 두어 cron 재요약 대상이 된다.
  - 읽기 pool = 현재 세대 ∪ 아카이브(현재 세대 id 제외, 최신순). `GET /v1/issues`는 `offset` 파라미터(상한 10,000)로 페이지를 걷고, 이슈 단위 페이징으로 한 이슈가 페이지 경계에서 쪼개지지 않는다. 페이지 상한은 기존 행 기준 150을 이슈 상한 `ISSUES_PAGE_LIMIT=150`으로 전환한다. 신설 `GET /v1/issues/{id}`는 pool(라이브 우선)에서 단일 이슈와 캐시된 briefing을 반환한다(공개 범위는 기존 목록과 동일 — 본문 미노출).
  - `backfillIssueArchive`(`src/adapters/backfill.ts`)은 저장된 body 기사 기반으로 과거를 슬라이스 재클러스터링한다: 오래된 슬라이스 → 최신 순, 각 슬라이스 로컬 시계로 `created_at`/`updated_at` 기록(기존 세대 의미론과 동일한 "이슈 시각 = 형성 시각"), identity 체인은 current∪archive에서 시드, cluster_key 기준 upsert로 멱등. 입력은 슬라이스 시점 기준 최신 150개(`MAX_CLUSTER_INPUTS` 유지)라는 점을 문서화한다(재구성 근사). 요약 재생성은 기존 cron(`summaries.ts` `issueTargets` pool 확장)이 아카이브 대상을 기존 원장·시간당 4건·예산·재시도 의미론 그대로 처리한다.
  - `/v1/home`·`/v1/articles`·`/v1/issues` 오프셋 상한을 10,000으로 상향한다(사용자 결정: "10,000건으로 상향 (Recommended)"). 백필 과거 시각은 `updated_at`이 마지막 조회 이전이라 새 이슈 배지에 집계되지 않는다.
  - 로컬 트리거 전용 cron `"7 7 7 7 *"`(`src/index.ts`)으로 `wrangler dev --test-scheduled` + `/__scheduled?cron=7+7+7+7+*`에서 백필을 실행한다. 이 cron은 wrangler triggers에 등록하지 않아 운영에서 자동 실행될 수 없다.
- **Consequences**: 이슈 id가 아카이브에서 영속되므로 `assignIssueIds`는 current∪archive identity를 모두 받아야 하며, 새 클러스터의 anchor id가 다른 key의 기존 id와 충돌하지 않도록 used 집합을 기존 id 전체로 시드한다(시그니처 유지, 잠재 중복 버그 동시 제거). 읽기 경로(pool CTE)와 요약 대상 쿼리가 복잡해진다. 백필은 재구성 근사(시점 최신 150 입력, published_at 기준 시점 근사)라 운영 백필 결과는 실측 후 확정해야 한다. 0016과 백필은 이번 작업에서 로컬 D1에만 적용했다.
- **Alternatives**: 타이틀 단독 클러스터링으로 재구성 — 기존 본문+제목 판정(부모 DEC-006)과 달라 재구성 이슈가 원래 이슈와 어긋나 기각. 커서 페이징 전환 — 기존 오프셋 계약·앱 파싱 유지가 우선이어서 유보. 이슈 삭제 대신 소프트 플래그 — 세대 테이블 구조상 cascade 삭제 의미를 유지하는 편이 안전하며 아카이브 테이블 분리가 읽기 풀을 단순하게 한다. 이슈 시각을 기사 최신 시각으로 재정의 — 기존 세대 의미론(형성 시각)을 유지해 기존 클라이언트 표기가 변하지 않도록 함.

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
