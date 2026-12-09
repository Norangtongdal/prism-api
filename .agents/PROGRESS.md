---
project: prism-api
created: 2026-10-27
updated: 2026-12-09
---

# Progress

## 2026-12-09 — 팀 이슈 브리핑 유지와 직접 편집 (DEC-261209-team-briefing-authored-5d1e)

### Completed

- `updateTeamIssue`와 재생성 경로가 `briefing_data`를 비우지 않는다. 요약·본문·출처가 바뀔 때만 `briefing_stale_token`을 넣는다(`src/adapters/admin.ts`).
- AI 단계가 NULL 또는 표시된 행을 고르고, 읽은 토큰으로 쓰기를 막는다(`src/adapters/summaries.ts`).
- `authored_briefing` 검증·저장과 공개 응답 덮어쓰기(`src/core/team-authored-briefing.ts`, `src/adapters/issues.ts`, `src/entry/router.ts`).
- `test/team-briefing.test.ts`에 회귀 테스트 7개(HEAD에서 7개 모두 실패, 수정 뒤 통과).

### Blockers

- 0033 원격 적용과 두 Worker 배포는 사용자 승인 대기.

### Next

- 배포 뒤 운영 세 팀 이슈 응답 확인, 사람이 넣은 브리핑 값을 직접 편집 값으로 옮길지 결정.

## 2026-12-06 — 연 1회 크롤링과 시연용 팀 전용 피드 (DEC-261206-yearly-crawl-team-only-426d)

### Completed

- `wrangler.jsonc` 수집 cron을 `0 0 6 12 *`로 바꿨다. AI 전용 cron `10-50/10 * * * *`은 그대로다.
- `PUBLIC_TEAM_ONLY=1`일 때 `/v1/home`, `/v1/issues`, `/v1/articles` 목록, `/v1/articles/{id}/perspectives`가 게시 팀 이슈와 그 출처 기사만 반환한다. 상세, `/v1/me/*` 기록, `/admin/api/*`는 그대로다.
- `test/team-only-feed.test.ts`에 모드 on/off, 상세 접근, offset 페이지를 확인하는 테스트를 넣었다.
- `LATEST_APP_VERSION` 0.4.0 변경은 별도 `chore` 커밋으로 먼저 넣었다.
- `npm run typecheck`, `npm test`(31 files / 273 tests), `git diff --check develop...HEAD` 통과.

### Blockers

- 원격 반영(push, develop 통합, `wrangler deploy`)은 사용자 승인 대기다.

### Notes

- `vitest.config.ts`가 테스트 런타임의 `PUBLIC_TEAM_ONLY`를 빈 값으로 덮어 기존 테스트의 크롤 포함 계약을 유지한다.
- `.agents` TODO/PROGRESS/DECISION 보존 정리는 기존 TODO 항목대로 별도 작업으로 남긴다.

### Next

- 승인 뒤 feature branch push, develop ff 통합, 배포, 스모크.

## 2026-11-28 — 0.3.11 패치 릴리스

### Completed

- `fix/remove-applies-to-briefing`을 `develop`에 fast-forward 통합하고 원격에 반영했다.
- 0.3.11 앱 버전과 `LATEST_APP_VERSION`을 배포했다. Worker 배포 성공: prism-api `427be64f-0628-42a7-9742-87204f67e418`.
- 원격 migration 목록은 pending 없음. `/health` 200, `/v1/app/version`은 0.3.11이며 공개 이슈 상세 응답에서 레거시 키는 노출되지 않는다.

### Blockers

- None

### Notes

- 원격 D1 데이터와 마이그레이션은 변경하지 않았다.

### Next

- None

## 2026-11-28 — 브리핑 적용 대상 문장 제거 (DEC-261128-remove-applies-to-1896)

### Completed

- 생성 프롬프트·스키마·검증·캐시 쓰기·공개 응답에서 `applies_to`를 제거했다.
- 기존 캐시 키는 무시하며 API 테스트와 타입 검사를 통과했다.

### Blockers

- None

### Notes

- 원격 D1 데이터는 변경하지 않았다.

### Next

- 해당 변경은 0.3.11 패치 릴리스에 포함되어 완료했다.

## 2026-11-26 — OpenRouter change-note prompt/validator 불일치 수정

### Completed
- OpenRouter key/model은 운영에서 정상 확인됐다: change note 174건, 최근 summary/report 생성 모델 `openai/gpt-6-luna`; 20:50 KST scheduled run의 `failuresByType`는 `{}`였다. 따라서 이전 TODO의 provider `http_error` 차단 진단은 현재 상황에 해당하지 않는다.
- 지속 실패한 change_note 10개는 5–10회 backoff 후 저장된 note가 없었다. 원인은 프롬프트가 빈 change_note를 허용하지만 validator가 거부하고, JSON schema는 240자까지 허용하는 반면 validator는 120자를 초과하면 거부하는 계약 불일치다.
- `fix/change-note-output-validation`의 코드 커밋 `0179595`에서 빈 note를 성공적으로 settle하고 `(issue_id, marker)`에 note/model `NULL`을 저장해 읽기 응답이 `null`을 유지한다. 실패 backoff는 지우며 후속 실행이 동일 marker를 반복 시도하지 않는다. Schema 상한은 validator와 같은 120자로 설정한다.
- 회귀 검증: `npm run typecheck` 통과; `npm test` 25 files / 232 tests 통과; `git diff --check` 통과.

### Blockers
- None. 사용자 승인 후 `0028_nullable_change_notes.sql`을 Worker 배포보다 먼저 적용했다.

### Notes
- API reader `src/adapters/issues.ts`는 nullable 저장값을 `row.issue_change_note ?? null`로 공개해 빈 문자열을 노출하지 않는다.
- 기존 10개 backoff row에 별도 운영 조치는 필요하지 않다. migration/deploy 뒤 최신 marker와 같거나 낮은 row는 대상에서 제외된다; 최신 marker보다 큰 새 업데이트가 있으면 정상 처리된다.
- AIRequestKind 전체를 비교했고, 실제 prompt/schema/validator 모순은 `issue_change_note`에서만 확인했다.
- 실행 순서 및 결과: feature branch `fix/change-note-output-validation` push → `develop` fast-forward merge, 통합 결과 `npm run typecheck` 통과 및 `npm test` 25 files / 232 tests 통과 → `develop` push → D1 owner account `dc198a113e8dcc39c2258f8fbddecb99` 확인(설정 account). Backup `/private/var/folders/dc/jl2vnvjx7wg294hnm6lfxj7c0000gn/T/opencode/prism-api-production-pre-0028-20261126.sql` 생성.
- Backup 복원본에서 0028 rehearsal: issue_change_notes 174→174행, `PRAGMA integrity_check` = `ok` (전/후), `PRAGMA foreign_key_check` 결과 없음, `change_note`/`change_note_model` nullable 확인. 원격 적용 후 migrations list `No migrations to apply!`, row count 174(사전 count 174), 두 컬럼 nullable 확인.
- Worker deploy 성공, version `631cc88f-07ff-428f-852d-2e10b35b5aed`. Smoke: `GET /health` 200, `GET /v1/app/version` 200 (`{"latest":"0.3.7"}`), `GET /v1/home` 200.

### Next
- 다음 scheduled AI 실행에서 change-note 생성과 기존 backoff 해소를 관측한다.

## 2026-11-26 — 팀 이슈 AI 브리핑과 댓글

### Completed
- 게시된 팀 이슈가 기존 스케줄 AI 단계(시간당·10-50/10 AI 전용)에서 크롤러 이슈와 같은 프롬프트/스키마·원장·백오프로 AI 브리핑을 생성하도록 `src/adapters/summaries.ts`에 `teamIssueTargets`/`generateTeamIssueBriefing`을 추가했다. 실행당 최대 2건, 게시된 이슈만 대상이다.
- `migrations/0027_team_issue_briefing.sql`이 `team_issues.briefing_data`/`briefing_model`을 추가한다. 적용 전에는 대상 select가 예외를 잡아 `team_briefing_unavailable` 로그 후 0건으로 동작한다.
- `PUT /admin/api/issues/{id}`가 두 컬럼을 NULL로 초기화하고, `POST /admin/api/issues/{id}/regenerate-briefing`이 캐시와 `team_issue` 백오프를 지운다(`src/adapters/admin.ts`, `src/entry/router.ts`).
- 공개 투영(`src/adapters/issues.ts`)은 현재 출처 ID·빈 related 집합에 대해 캐시를 검증할 때만 AI 브리핑을 쓰고, 아니면 기존 결정적 브리핑으로 폴백한다. `summary`/`body`/`thought_chips`/`kind:"team"`/`ai_generated:false`는 유지한다.
- 회귀 테스트 `test/team-briefing.test.ts` 6건: 생성·저장·공개 투영, 무효 캐시 폴백, regenerate 라우트, PUT 무효화, 게시 팀 이슈 댓글 작성/목록(이슈·기사 두 경로), 초안 팀 이슈 댓글 404.
- 검증: `npm run typecheck`, `npm test` 25 files / 227 tests, `git diff --check` 통과.

### Blockers
- None.

### Notes
- 실행당 외부 fetch: AI 전용 20, 시간당 수집 46(50 한도 여유 4). 팀 브리핑은 6시간 신규 창에서 예외다.
- README 계약과 DECISION(DEC-261126-team-issue-briefing-comments-8f2c, DEC-261123 개정, DEC-261119-no-monthly-cap-7d3b 재확인)을 갱신했다.
- 댓글 실패 원인: API 라우트는 게시 팀 이슈를 정상 해석한다(운영 8187 `GET /v1/issues/8187/comments` 200). 앱은 팀 이슈를 별도 kind로 구분하지 않고 기사 경로로 댓글을 쓰므로, 같은 기사를 공유하는 크롤 이슈가 있으면 `issueIdForArticle` 첫 매칭으로 귀속될 수 있다. 앱 수정은 이 저장소 범위 밖이다.

### Next
- 0027 원격 적용 후 Worker 배포, 다음 AI 실행에서 팀 브리핑 생성·원장 증가를 관측한다(별도 승인 필요).

## 2026-11-26 — AI 전용 cron과 신규 기사 6시간 창 (적용 범위 확대)

### Completed
- `wrangler.jsonc` triggers에 AI 전용 cron `10-50/10 * * * *`를 추가하고 `src/index.ts` scheduled handler에서 `AI_CRON` 분기를 만들어 `generatePendingSummaries`·`generatePendingRewrites`·`generatePendingChangeNotes`만 실행한다(크롤·클러스터링·prune 없음).
- 두 scheduled 종류가 같은 metric shape를 쓰도록 `scheduledMetrics(kind)`와 `persistScheduledRun`을 분리했다. AI 실행은 `kind:"ai"`, 시간당 실행은 `kind:"ingest"`로 `scheduled_run_summaries`에 남는다.
- 관리자 대시보드 `last_scheduled_run`은 `kind`가 ingest인 최신 행만 읽도록 `src/adapters/admin-extended.ts`를 조정해 기존 계약을 유지했다.
- 기사 단위 AI 대상(기사 요약·재작성 보고서·재작성)을 `body_fetched_at` 6시간 창(`ARTICLE_AI_RECENCY_WINDOW_SECONDS`)으로 제한해 추가 실행이 기존 백로그를 건드리지 않게 했다. 백오프·상한·원장 의미는 그대로다.
- 후속(사용자 결정): 재작성·보고서 상한을 실행당 4로 올려 시간당 재작성 24건으로 유입 15건을 따라잡았다. 이슈 브리핑·변경 내용에도 `ISSUE_AI_RECENCY_WINDOW_SECONDS`(6시간, 최신 구성 기사 `body_fetched_at` 기준)를 적용해 아카이브 이슈 백로그 소진을 막았다.
- 회귀 테스트: `test/scheduled-ai.test.ts` 3건(AI cron이 크롤·클러스터링·prune 없이 AI 단계만 실행, 기사 6시간 창 밖 제외, 이슈 창 밖 브리핑·변경 내용 제외). `test/summaries.test.ts`의 overage fixture는 실행 시각 기준으로 `body_fetched_at`을 맞췄다.
- 검증: `npm run typecheck`, `npm test` 24 files / 221 tests, `git diff --check` 통과.

### Blockers
- None.

### Notes
- 실행당 외부 fetch: AI 전용 18건(요약·브리핑 8 + 재작성 8 + 변경 내용 2), 시간당 수집 44건(크롤 26 포함). 50 한도 안에서 여유는 수집 실행 기준 6건이다.
- `.agents` DECISION/PROGRESS 보존 규칙(최신 10개, 오래된 항목 `archive/` 이동)은 이번 갱신에도 적용하지 않았다. 별도 정리 작업이 필요하다.

### Next
- 배포 후 다음 정각·10분 실행에서 `scheduled_run_summaries`의 `kind`와 요약/재작성 증가를 관측한다.

## 2026-11-24 — v2 생각 기록 전용 수정 경로

### Completed
- v2 기록은 전체 `thought_v2` payload로 검증 후 수정하고, legacy payload는 400으로 거부해 v2 답변 JSON을 보존하도록 했다.
- README 계약과 `activity.test.ts`에 v2 재수정, 잘못된 v2 payload 거부, legacy payload에 의한 데이터 유실 방지를 기록했다.

### Blockers
- None.

### Notes
- `npm run typecheck` 통과; `npx vitest run test/activity.test.ts` 1 file / 6 tests 통과; `git diff --check` 통과.
- 원격 통합·migration·배포·briefing 재생성은 승인된 요청의 나머지 단계로 진행 전이다.

### Next
- 전체 테스트를 실행하고 fix-up을 Conventional Commit한 뒤 승인된 원격 단계로 이어간다.

## 2026-11-24 — 내 생각 정리 adaptive v2 API

### Completed
- 브리핑 캐시에 `thought_start` 쟁점 질문과 4개 선택지를 추가하고, 이전 캐시는 `null`로 파싱한다.
- 인증된 다음 질문·답변 초안 endpoint와 검증/fallback, 기존 월 예산 정산, E2E loopback mock을 추가했다.
- migration `0026_thought_flow_v2.sql`과 호환 가능한 private thought payload 저장/조회 지원을 추가하고 README 계약을 작성했다.
- prism-api `feat/thought-flow-v2`에 로컬 Conventional Commit을 만들었다. push, 배포, 원격 migration은 하지 않았다.

### Blockers
- None.

### Notes
- 최종 초안 프롬프트에는 사용자 답변만 전달하며 해요체 1–5문장·500자 제한을 검증한다. fallback은 답변 문자열을 이어 붙인다.
- 확인: `npm run typecheck` 통과; `npm test` 23 files / 218 tests 통과; mock script syntax checks와 `git diff --check` 통과.
- 계약 상세는 README의 `Private thought flow v2` 항목에 기록했다.

### Next
- 앱 팀은 README `Private thought flow v2` 계약을 구현에 사용한다. migration 적용과 Worker 배포는 별도 승인 후 수행한다.

## 2026-11-24 — Briefing 화면용 AI 필드 추가

### Completed
- AI briefing draft/strict schema에 `question`, `facts`, `impacts`, `applies_to`를 추가했다. 기존 필드 생성·비용 정산·stage_reason 기록은 그대로 유지한다.
- cache serialization과 validator를 확장하고 과거 cache에는 신규 필드를 null로 반환하도록 했다.
- E2E mock과 photo fixture briefing cache에 신규 contract sample을 넣고 README에 public object shape/bounds/fallback을 문서화했다.
- `npm run typecheck` 통과; `npm test` 21 files / 209 tests 통과; `node --check scripts/mock-openrouter.mjs`, `git diff --check` 통과.

### Blockers
- None.

### Notes
- 배포 및 기존 briefing 재생성은 수행하지 않는다. 비용 변화는 신규 completion output tokens에 비례한다.
- 작업 시작 시 기존 `wrangler.jsonc`의 `PRISM_CORS_ORIGIN`에 `https://wprism.bdev.io`가 추가된 미커밋 변경이 있어 그대로 보존한다.
- 기존 앱 `BriefingData` 타입은 새 필드 없이 serde `Deserialize`를 사용하며 `deny_unknown_fields`를 선언하지 않아 추가 JSON 필드가 이전 앱을 막지 않는다.

### Next
- 결과를 Conventional Commit으로 기록한다. 원격 push, Worker 배포, 기존 briefings 재생성은 별도 승인을 기다린다.

## 2026-11-24 — E2E 이미지·질문·톤 필터 fixture 보정

### Completed
- C-08 image fixture URL을 허용목록 `img1.daumcdn.net`의 관측된 Daum 이미지로 변경했다.
- K-02 질문 mock을 API validator가 받아들이는 열린 질문 형식으로 수정했다. N-01에서는 입력에 `E2E_TONE_FLAG`가 있을 때 mock이 flagged/rewrite를 반환한다.
- README에 이미지 출처와 marker 입력 계약을 기록했다.
- `npm run e2e:serve` smoke에서 `/v1/issues` 91201 `image_url` 호스트, `/v1/ai/suggestions` HTTP 200 + `fallback:false`, `/v1/ai/tone-check` HTTP 200 + `flagged:true`를 확인했다.
- `npm run typecheck`와 `npm test`(21 files / 206 tests) 통과.

### Blockers
- None.

### Notes
- Production source, allowlist, wrangler.jsonc 및 Worker 배포는 변경하지 않는다.

### Next
- Conventional Commit을 만들고 승인된 feature/develop push를 진행한다.

## 2026-11-24 — 로컬 E2E fixture 초기화 및 홈 노출 보정

### Completed
- 홈 피드에서 issue 91204가 빠진 원인은 `home.ts`의 article `JOIN`과 기존 `issue_articles.article_id UNIQUE` 계약인데 fixture가 issue 91202와 91204에 같은 article 91102를 연결해 91204 링크가 무시된 것이었다. zero-comment 이슈에 전용 article 91105를 연결했다.
- `npm run e2e:serve`는 전용 `.wrangler/e2e-state`만 지우고 다시 migration/seed하도록 변경했다. 일반 Wrangler 개발 DB 경로는 건드리지 않는다.
- `npm run e2e:serve`를 연속 2회 실행했다. 두 번 모두 `/v1/home`에 fixture ID 91201–91205가 나타났고 댓글 수는 91201=0, 91202=0, 91203=0, 91204=0, 91205=15로 동일했다. 실행 중인 기본 8787/8788 E2E 서버는 건드리지 않고 별도 포트를 썼다.
- `npm run typecheck` 및 `npm test`(21 files / 206 tests) 통과.

### Blockers
- None.

### Notes
- prism-app, production config, Worker 배포는 변경하지 않는다.

### Next
- 새 로컬 Conventional Commit을 만들고 승인된 feature/develop push를 진행한다.

## 2026-11-24 — MVP 닉네임 중복 방지 및 로컬 E2E

### Completed
- `feat/spec-nickname-e2e`를 `develop`에서 생성했다. 닉네임 정규화/중복 claim, 댓글 작성 시점 닉네임 snapshot 및 legacy comment backfill을 추가했다.
- E2E 모드에서 loopback mock OpenRouter endpoint만 선택할 수 있게 했고, production override 무시 테스트를 추가했다.
- 별도 local Wrangler config, mock server, QA seed SQL, `npm run e2e:serve`를 추가했다.
- `npm run typecheck`, `npm test`: 21 files / 206 tests 통과. `npm run e2e:serve` 시작, `/health` 및 mock 기반 `/v1/ai/comment-draft` 200을 확인했다.

### Blockers
- None.

### Notes
- 닉네임 비교는 `trim + NFC`, case-sensitive다. 기존 중복은 claim table로 backfill하지 않으며 동일 소유자의 현재 이름 재제출은 허용한다.
- 이 변경은 로컬 브랜치만 대상으로 하며 push/deploy/remote migration은 하지 않는다.

### Next
- 최종 로컬 Conventional Commit 생성.

## 2026-11-23 — 관리자 기능 운영 반영

### Completed
- `feat/admin-extended`를 `develop`에 fast-forward 통합하고 `npm run typecheck`, `npm test` 통과(21 files, 202 tests) 후 `origin/develop`에 push했다.
- 원격 migration 사전 목록에 `0024_admin_extended.sql`만 pending이었고, 승인된 0024 적용 후 목록에서 pending migration이 없음을 확인했다.
- `prism-api` Worker version `a7838857-9478-4b5e-96fa-f7490216a9e7` 배포 및 공개 smoke 완료.

### Blockers
- 인증된 dashboard smoke는 보호된 로컬 token file을 찾지 못해 생략했다. secret 값은 읽거나 출력하지 않았다.

### Notes
- `/health` 200, `/v1/notices` 200과 `{"items":[]}`, 토큰 없는 `/admin/api/dashboard` 401, `/v1/home` 20 items를 확인했다.
- `LATEST_APP_VERSION`는 `0.3.0` 유지. 0024 migration 이외의 D1 데이터 변경은 없으며 prism-app/prism-admin은 수정하지 않았다.

### Next
- prism-admin과 prism-app의 API·공지 연동은 별도 세션에서 진행한다.

## 2026-11-23 — 관리자 기능 확장

### Completed
- `feat/admin-extended`를 `develop` `e755173`에서 생성하고 관리자 확장 설계 및 `0024_admin_extended.sql`을 구현했다.
- dashboard, 신고 종결, 사용자 검색·정지, 크롤 이슈 숨김/pin/briefing 재생성, 팀 이슈 draft/publish/delete, 공지 API, append-only audit log를 구현했다. README에 전체 계약과 prism-admin 연동 표를 작성했다.
- prism-app 0.3.0의 알 수 없는 403 코드는 일반 오류로 처리되며 새 JSON 필드를 거부하지 않는다. prism-app은 변경하지 않는다.
- `npm run typecheck`, `npm test`(21 files, 202 tests), `git diff --check` 통과.
- 로컬 커밋 `10e1a439e1e4623e776d6d7affee0d74c46b6fff`, `b0085e387dfb8b5b06758d2fb3fa2462dcd1caed` 완료.

### Blockers
- None for local implementation.

### Notes
- hidden/pin state는 stable `issue_id`를 사용하며 pin 최대 3개를 position 순으로 정렬한다.
- 스케줄 결과 요약은 최근 100건으로 제한하고 기록 실패는 크론 실행을 막지 않도록 best-effort 처리한다.
- API 공지사항 전환은 기존 앱 정적 공지를 대체하는 결정이며 앱 연동은 별도 세션 scope다.

### Next
- 후속 별도 승인 전까지 원격 migration·배포를 하지 않는다. prism-admin 및 prism-app은 별도 세션에서 README 계약으로 연동한다.

## 2026-11-23 — 관리자 API 및 팀 이슈 등록

### Completed
- `feat/admin-tools`에서 Worker secret `ADMIN_TOKEN`으로 보호하는 관리자 JSON API, 댓글 운영 기능, 영구 팀 이슈 CRUD 및 공개 feed/detail 투영을 구현했다.
- `0023_admin_tools.sql`과 회귀 테스트를 추가했다. 관리자 HTML은 별도 `prism-admin` Worker 소유이며 prism-api CORS는 변경하지 않았다.
- `fix/change-note-haeyo`와 develop에 통합하고 `npm run typecheck`, `npm test` 통과(21 files, 196 tests). 승인된 develop push, D1 0023 적용, `ADMIN_TOKEN` secret 등록, Worker 배포 및 smoke를 완료했다.

### Blockers
- None

### Notes
- 팀 이슈는 크롤 generation/archive와 분리하고 크롤러 ID 할당에서 ID를 예약한다.
- 사용자는 이미지 attribution을 API에만 두기로 결정했다("API에만 두기"). prism-app은 변경하지 않는다.

### Next
- prism-admin Worker가 문서화된 API와 공유 token file을 사용해 연동한다. API-only 이미지 attribution 결정에 따라 prism-app은 변경하지 않는다.

## 2026-11-23 — `invalid_response` 단계 진단 로그

### Completed
- OpenRouter의 `invalid_response` 결과에 고정된 `stage_reason`을 추가하고, payload 파싱·JSON 파싱·모델/비용 누락·입력 크기 초과·검증 실패 원인을 민감 정보 없이 구조화 로그로 남긴다.
- Briefing validator는 기존 검증 결과를 바꾸지 않고 실패 검사명을 선택적 진단 callback으로 제공한다. 요약/브리핑/변경 내용 및 보고서·재작성의 skip 로그에는 정수형 대상 ID와 stage reason을 포함한다.
- `npm run typecheck`, `npm test` 통과. 로컬 feature branch 커밋 완료; push·develop 통합·배포는 수행하지 않았다.

### Blockers
- None

### Notes
- 원인 수정은 별도 라운드다. Billing 분류, backoff, 검증 규칙 및 저장 계약은 변경하지 않는다.

### Next
- root 리뷰를 기다린다.

## 2026-11-23 — 연구 허가 기간 Daum 기사 수집 재개

### Completed
- `v.daum.net/robots.txt`의 `Disallow: /`로 모든 기사 후보가 거부되던 동작을 수정했다. 사용자 보고 연구 허가를 문서 미검증 `[Assumption]`으로 기록하고, 기존 `/v/\d+` 경로에 한해 2026-12-31 23:59:59 KST 직전까지 예외를 적용한다(DEC-261123-daum-research-window-a695).
- 예외 사용 시 구조화 경고를 남기며 UA, 요청/바이트/시간 예산과 목록 robots·robots 조회 실패 처리는 유지한다.

### Blockers
- None

### Notes
- `news.daum.net` 목록 robots의 404 허용 정책 및 `v.daum.net` robots 404 동작은 변경하지 않았다.

### Next
- 검증 통과, feature branch에 로컬 커밋 완료. 배포·push는 하지 않았다.

## 2026-11-19 — 변경 내용·이미지 수집 실시간 검증과 문서 정리 (Round 12, docs only)

### Verified (read-only, 사용자 확인)
- B `change_note` 실시간 동작: cron `0 * * * *`(`wrangler.jsonc:12`). B Worker 배포(약 13:43 UTC) 후 첫 실행은 14:00 UTC다. Round 11의 "행 없음"은 실패가 아니라 타이밍이었다. 14:00 실행 후 `issue_change_notes` 2행(6530, 6606, `openai/gpt-6-luna`, marker 498638), `summary_budget` 2026-11 spent 118589014 → 118597440.
- 기사 대표 이미지 실시간 동작: `articles.image_url` non-null 15건. `/v1/issues?offset=0` 150건 중 2건이 `image_url`(img1.daumcdn.net), 2건이 `change_note`를 가진다.

### Open
- 변경 내용 문체 불일치(6530 "말했다.", 6606 "추가했습니다.", 샘플 해요체). 프롬프트에 해요체를 고정해야 한다. TODO 완료 기준 참조.
- 월 예산 상한 미설정 유지(DEC-261119-no-monthly-cap-7d3b [Risk]).
- 저장 이슈의 `image_url`·`change_note`는 `null`(빼기 목록).

### Deploy state (unchanged this round)
- prism-api develop `c302954`, Worker `351428b8-56c3-404f-a28b-595e654e26af`, `LATEST_APP_VERSION` 0.2.15. 스키마 변경 없음.
## 2026-11-19 — 0.2.14 배포와 원격 마이그레이션 0021·0022 (develop, 사용자 확인)

### Completed
- 원격 D1 `prism-api`: migration 0021_article_image.sql, 0022_issue_change_notes.sql 적용(`migrations list`: ✅ 두 개, 이후 `No migrations to apply!`). 적용 전 백업: `/private/var/folders/dc/jl2vnvjx7wg294hnm6lfxj7c0000gn/T/opencode/prism-api-pre-0021-0022-20261119.sql`(43,218,331 bytes, `CREATE TABLE` 27개). 롤백 기준은 이 백업이다. 0021·0022는 추가형이므로 목표 역전 migration은 없다.
- Worker 배포: `dc1cd7ba-f993-4377-9b5e-95a89f454cad`(이미지·변경 내용 코드), `7acff453-7081-45d4-b02a-0cbb91464c5e`(`LATEST_APP_VERSION` 0.2.14). 스모크: `/v1/app/version` 200 `{"latest":"0.2.14"}`, `/v1/issues` 200 150건, `image_url`·`change_note` 필드 존재, 두 값 모두 non-null 0건(다음 크롤·생성 주기 전이므로 정상).
- 사용자 확인: 원격 develop `bf5c210`, live `{"latest":"0.2.14"}`.
- 운영 예산: 월 상한 미설정(무제한) 유지. DEC-261119-no-monthly-cap-7d3b.

### Notes
- PR: prism-api #12(B 기능), #13(LATEST 0.2.14). prism-app #16(B 앱), #17(버전 0.2.14 (15)).

## 2026-11-19 — `LATEST_APP_VERSION` 0.2.10·0.2.11 갱신과 재배포 (develop)

### Completed
- 0.2.10(11) 업로드에 맞춘 재배포: Current Version ID `40b41245-2f91-4c6d-87c2-c5856e9ba262`. 스모크: `/v1/app/version` 200 `{"latest":"0.2.10"}`, `/health` 200, `/v1/issues` 200(150건, `updates` 포함). PR `chore/latest-app-0.2.10`(#7).
- 0.2.11(12) 업로드에 맞춘 재배포: Current Version ID `e2fb5b3e-987c-49a4-8dd1-f387422a1a94`. 스모크: `/v1/app/version` 200 `{"latest":"0.2.11"}`, `/health` 200, `/v1/issues` 200(150건, `updates` 포함). PR `chore/latest-app-0.2.11`(#8).
- 원격 D1: 두 배포 전 `wrangler d1 migrations list prism-api --remote`가 `No migrations to apply!`였다. 스키마 변경 없음.

## 2026-11-19 — `LATEST_APP_VERSION` 0.2.7·0.2.8·0.2.9 갱신과 재배포 (develop)

### Completed
- 앱 TestFlight 업로드에 맞춰 `wrangler.jsonc`의 `LATEST_APP_VERSION`을 올리고 Worker를 재배포했다. 각 PR은 `chore/latest-app-0.2.7`(#3), `chore/latest-app-0.2.8`(#4), `chore/latest-app-0.2.9`(#5)다.
- 배포 Current Version ID: 0.2.7 `c03b7bab-7d51-4485-b38e-cc7eaee98d9e`, 0.2.8 `d5cf7e0c-18d4-4310-9d12-e02fb19ff129`, 0.2.9 `ff0ad9b4-6c8b-4ea2-9b8f-91a2a7bc1a26`(smoke: `/v1/app/version` 200 `{"latest":"0.2.9"}`).
- 스모크: `GET /health` 200, `GET /v1/app/version` 200 `{"latest":"…"}`, `GET /v1/issues` 200(150건, `updates` 포함).
- 원격 D1: 배포 전 `wrangler d1 migrations list prism-api --remote`는 대기 migration이 없다고 답했고, 이 기간 스키마 변경은 없다.

### Notes
- 0.2.8 PR은 `ef5f5716`(updates 응답) 이후의 `c297d63` 배포 기준이다. 0.2.9 배포 ID는 smoke 후 다음 기록에 남긴다.

## 2026-11-19 — MVP 2~4순위·8-14 최신 버전·4-6 업데이트 이력 배포 (develop)

### Completed
- 답글 `created_at ASC, id ASC` 정렬(인라인 2개는 가장 오래된 두 개). 테스트 `test/comments.test.ts`.
- `GET /v1/app/version` 추가(`LATEST_APP_VERSION` vars = `0.2.6`). 테스트 `test/api.test.ts`.
- 이슈 `updates: [{at, source_count}]`(출처 `fetched_at` 시각별, 최신순 10개) 추가 — DEC-261119-issue-update-history-5e1a, 순수 함수 테스트 `test/issue-updates.test.ts`.
- README: 0009–0012·0015 remote 상태를 2026-11-19 probe 기준으로 정정, 배포 명령(`npx wrangler deploy`)과 `LATEST_APP_VERSION` 갱신 절차 추가.
- 검증: `npm run typecheck` clean, `vitest run` 175+ pass.
- 원격: D1 `prism-api`(계정 `카라멜라`)는 `d1_migrations` 0001–0020 전부 적용 상태를 probe로 확인했고, 이번 변경은 migration이 없어 적용하지 않았다.

### Notes
- 배포 명령은 README 이전에 문서화되지 않았다(이전 배포 기록만 존재). 이번 배포는 `wrangler deploy`로 수행했다.

### Next
- `LATEST_APP_VERSION`은 앱 릴리스마다 갱신하고 재배포한다.

## 2026-11-16 — OpenRouter 요청 실패 근본 원인(`redirect: "error"`) 수정·배포 (develop)

### Completed
- 근본 원인: `src/adapters/openrouter.ts`의 `redirect: "error"`를 workerd가 요청 전에 `TypeError: Invalid redirect value`로 거부했다(허용값 `follow`·`manual`). 9778b05부터 있던 옵션이라 OpenRouter 요청은 한 번도 나가지 않았다. 말단 `TypeError`(transport, status null)의 실체다.
- 수정: `redirect: "manual"`로 바꾸고 3xx는 본문을 버린 뒤 기존 status 경로(`http_error`, `provider_request_failed`에 status 기록)로 실패 처리한다. 리디렉션은 따르지 않는다.
- 회귀 테스트: 목 안에서 실제 `new Request(url, init)`을 만들어 workerd 검증을 통과시킨다. `redirect: "error"`로 되돌리면 실패함을 확인했다. 3xx 응답은 본문에 유효한 초안이 있어도 `draft: null`이며 `provider_request_failed`(phase status, status 307)를 기록한다. 기존 `openrouter.test.ts`의 `redirect` 기대값 `"error"`는 `"manual"`로 갱신했다(옛 계약 자체가 버그).
- 테스트 171 passed, `npm run typecheck` clean.
- 배포: 롤백 기준 `127b23ac-5e45-4769-9fd3-a872d8934819` → 신규 version `c6a0a10d-cdc5-4325-b533-2aedf1002c57`.
- 라이브(`wrangler tail`, 익명 가입 200 → 댓글 초안 200, `draft=null`): `{"event":"provider_request_failed","kind":"comment_draft","reason":"http_401","phase":"status","status":401,"error_code":401,"error_type":null}`, `{"event":"comment_draft_skipped","reason":"http_401","billing":"unbilled"}`. 요청이 이제 OpenRouter에 도달하며, OpenRouter가 저장된 키를 401로 거부한다. 키 교체는 사용자 결정 사항이라 수행하지 않았다.

### Blockers
- 저장된 OpenRouter 키가 401로 거부된다(사용자 조치 필요: 키 재발급·재설정). 이 상태에서는 초안·요약·리라이트 생성이 계속 실패한다.

### Notes
- 이전 가설(키 헤더 문자 오류)은 기각되었다. 키 헤더 검사는 계속 유지한다.
- 과거 `uncertain` 청구 기록은 그대로 둔다(원장 정정은 범위 밖).

### Next
- 라이브 댓글 초안 결과를 기록하고, 비-null 초안이 나오면 cron의 요약·리라이트 생성 성공률을 관찰한다.

## 2026-11-16 — 키 헤더 안전성 검사 배포·말단 TypeError 가설 기각 (develop)

### Completed
- `fix<api>` `c800664`(develop push): `providerKey(env)`가 모든 제공자 호출 전에 키를 `Authorization: Bearer` 규칙으로 검사한다. 양끝 HTTP 공백을 제거한 뒤 가시 ASCII(0x21–0x7E)만 허용한다. 불가하면 키를 보내지 않고 `provider_key_invalid`(length·trimmed_length·has_inner_whitespace·has_control·has_non_ascii 플래그만)를 기록하고 unbilled `missing_key`로 실패한다. `send`는 검사된 키만 받는다.
- 테스트 169 passed(신규 2건: 내부 개행·비ASCII 키는 fetch 미호출·로그에 키 미노출, 끝 개행 키는 trim 후 전송), `npm run typecheck` clean.
- 배포: 롤백 기준 `52b39f93-497f-4317-b71b-65891a884dfe` → 신규 version `127b23ac-5e45-4769-9fd3-a872d8934819`.
- 라이브 로그(`wrangler tail`, 익명 가입 200 → 댓글 초안 호출 200, `draft=null`): `provider_key_invalid` 없음(키는 헤더 검사를 통과). 대신 `{"event":"provider_request_failed","kind":"comment_draft","reason":"http_error","phase":"transport","status":null,"error_code":null,"error_type":"TypeError"}`와 `{"event":"comment_draft_skipped","reason":"http_error","billing":"uncertain"}`.

### Blockers
- 말단 `TypeError`(응답 전 transport 실패)의 원인은 미확인. 헤더 문자 오류 가설은 기각되었다(키가 가시 ASCII 검사를 통과했고 Workers 헤더 규칙상 값 오류라면 검사에서 걸렸어야 한다). 다음 후보는 `redirect: "error"`에 의한 리다이렉트 거부나 네트워크 수준 `fetch failed`이며, 미확인이다.

### Notes
- 이 TypeError는 요청이 전송되지 않았다고 증명할 수 없으므로 `uncertain` 청구를 유지했다. 미전송 증명이 없는 한 unbilled로 낮추지 않는다.
- 사용자 예정 키 재설정은 헤더 검사를 통과한 현재 키에 대해 이 실패를 해결한다는 근거가 없다.

### Next
- 말단 TypeError의 원인(`fetch failed` 메시지 분류 또는 redirect/network)을 구분하는 진단을 별도 승인 후 추가하고, 그 근거로 근본 수정 여부를 결정한다.

## 2026-11-16 — 제공자 실패 진단 로그(status·OpenRouter error code·예외명) 배포 (develop)

### Completed
- `fix<api>` 커밋 `0fcd6fd`(develop push): 모든 제공자 실패 경로에서 `provider_request_failed`(kind·reason·phase·status·error_code·error_type)를 기록한다. phase는 `ceiling`·`transport`·`status`·`body`. 댓글 초안 실패는 `comment_draft_skipped`(reason·billing)를 기록한다. 실패 분류·청구 동작은 변하지 않는다.
- 실패 응답은 error code 추출을 위해서만 읽는다(`failureText`, 읽기 실패·초과 시 빈 문자열). 본문·메시지·헤더·키는 로그하지 않는다.
- 테스트 167 passed(`test/anonymous.test.ts` 신규 1건: 429 시 status·code 기록과 제공자 자유 텍스트 미노출 검증), `npm run typecheck` clean.
- 배포: 롤백 기준 `015c06ab-6350-4e3f-9c2a-c67d24f55ac3` → 신규 version `52b39f93-497f-4317-b71b-65891a884dfe`. 라이브 확인: GET `/v1/issues` 200, GET `/v1/articles` 200.

### Blockers
- 근본 원인은 미확인. 다음 단계는 03:00 KST cron의 `provider_request_failed` 로그를 tail로 관찰해 status·error code 분포를 확인하는 것이다.

### Notes
- 로그 필드 설계상 `error_type`은 예외 이름 문자열만 허용하고, `error_code`는 정수 또는 `[A-Za-z0-9_.-]{1,40}` 토큰만 허용한다.

### Next
- 03:00 KST cron 로그로 root cause를 식별한 뒤 별도 배포로 근본 수정한다.

## 2026-11-16 — 익명 계정 API 운영 배포(version 015c06ab)·라이브 스모크 (develop)

### Completed
- `develop`을 `feat/anonymous-identity`로 맞춘 뒤 fast-forward push: origin `develop` `d293594` → `ead38ba`. 로컬 `develop`의 중복 docs 커밋 `a99d2a4`(`11cd631`과 diff 0)만 제거했다.
- 배포 전 운영 version `75bf2576-f725-4268-9dd9-8851266a0e41` 확인(롤백 기준). `npx wrangler deploy`를 `develop`(`ead38ba`)에서 실행 → version `015c06ab-6350-4e3f-9c2a-c67d24f55ac3`.
- 라이브 스모크(`https://prism.bdev.io`): GET `/v1/articles` 200, GET `/v1/issues` 200, POST `/v1/auth/anonymous` 200, POST `/v1/issues/5759/comments`(token) 201, DELETE `/v1/comments/7`(본인) 200, POST comment(no token) 401, POST `/v1/ai/comment-draft`(optional) 200 `draft=null`.

### Blockers
- none.

### Notes
- 스모크 1차에서 `/v1/auth/anonymous`가 403(`error code: 1000`)을 냈다. 원인은 수동으로 넣은 `CF-Connecting-IP` 헤더를 Cloudflare 엣지가 차단한 것이며, 헤더 없이는 200이다. Worker 결함이 아니고 앱 클라이언트는 이 헤더를 보내지 않는다.
- 스모크 익명 계정 1개가 운영 D1에 생성되었다. 테스트 댓글은 삭제했다.
- `draft=null` 응답의 원인(키·예산·제공자 응답 중 무엇인지)은 확인하지 않았다. 설계상 정상 폴백 경로다.

### Next
- 운영 익명 계정 smoke 계정 정리 여부를 사용자와 결정한다.

## 2026-11-16 — 기기 익명 계정·닉네임 2~10자·AI 댓글 초안 API (feat/anonymous-identity)

### Completed

- migration `0020_anonymous_identity.sql`: `users`에 `is_anonymous`/`device_key` 추가 + `device_key` 부분 UNIQUE 인덱스(email/password_hash NOT NULL 계약 유지). 로컬 D1에는 아직 적용하지 않았다(원격·로컬 적용 모두 별도 단계).
- `POST /v1/auth/anonymous`: device_key 기반 동일 사용자 재사용 + 새 세션 토큰, `limitAuth`(IP) + `PASSWORD_HASH_LIMITER`(device 키) 이중 제한, `validDeviceKey`/`validNickname` 검증. 기존 `owner()`/Bearer 계약 재사용.
- 닉네임 계약 통일: `NICKNAME_MIN=2`, `NICKNAME_MAX=10`(20→10), `PUT /v1/me/profile`도 동일 함수.
- `POST /v1/ai/comment-draft`: `comment_draft` kind(strict schema `{draft 1..1000}`)를 `OPENROUTER_MODEL`로 호출, 실패/예산 초과는 `{draft: null}`, 성공 초안만 `comment_ai_cache`에 저장.
- 테스트: `test/anonymous.test.ts` 10건 신규(계정 생성·합성 이메일 비노출, 같은 기기 재호출, device/nickname 검증 경계, 익명 토큰으로 댓글 게시·타인 삭제 404·본인 삭제 200, 기기별 분리, 초안 성공/키 없음/인증·404·400). `test/setup-db.ts`에 0020 추가.
- 게이트: `npm run typecheck` clean, `npm test` 166 passed(기존 156 + 신규 10).

### Blockers

- None.

### Notes

- 원격 D1 0020 적용·Worker 배포·push·커밋은 하지 않았다(요청 범위 밖). 마이그레이션 미적용 환경에서는 `device_key` 컬럼이 없어 `/v1/auth/anonymous`가 500이 된다 — 익명 로그인은 0020 적용 후에만 의미가 있다.
- 이 파일과 `MEMORY.md`/`TODO.md`/`DECISION.md`/`README.md`에는 직전 작업(기사 재작성)의 미커밋 편집이 함께 있다.

### Next

- 원격/로컬 D1에 0020 적용 후 `/v1/auth/anonymous` 스모크.
- 앱 E 단계에서 초안을 작성기로 적용.

## 2026-11-16 — 기사 재작성 파이프라인(문장 10% 제거 → 보고서 → 재작성) API·앱 계약과 배포

### Completed

- 3단계 파이프라인 구현: `src/core/article-rewrite.ts`(문장 분리·작성자/라이선스/데이트라인/출처 제외, `max(1, ceil(10%))` 제거, mulberry32 시드 결정성, 보고서·재작성 payload 검증, 5-gram containment 중복 가드), `src/adapters/article-rewrites.ts`(2-pass `generatePendingRewrites`, 보고서 2건 + 재작성 2건/cron), `src/adapters/openrouter.ts`(`article_report`/`article_rewrite` kind, 1024/2048 토큰, 12k/32k 바이트 상한), migration `0019_article_rewrites.sql`(파생 컬럼 7종 + 부분 인덱스).
- 공개 계약: `GET /v1/articles/:id`에 `rewrite` 필드 추가(`articleDetail`, 저장 보고서 재검증 → 손상 시 null). 목록·이슈 응답 스키마와 원문 `body` 비공개 유지. cron metrics에 `rewrites {reports, rewrites, skipped}` 추가, 요약 이후 실행(총 subrequest 38).
- 테스트: `test/rewrite.test.ts` 11건 신규(문장 분리·제외 규칙·10% 표·시드 결정성·입력 문장경계 절단·통합 2단 호출·짧은 기사 제외·중복 가드 거부+백오프·예산 상한 0호출·키 부재 0호출 무청구·verbatimRatio 단위), `test/sample-feed.test.ts` 상세 키 집합에 `rewrite` 추가. 게이트: `npm run typecheck` clean, `npm test` 156 passed.
- 문서: README 계약 문장·파이프라인 절 갱신, DEC-261116-article-rewrite-pipeline-4a7e 신설(원문 공개 노출 권리 `[Risk]` 및 사용자 진행 결정 포함).
- prism-app: `ArticleDetail`/`ArticleRewrite` 타입, `api::fetch_article`, `ArticleSummary`의 지연 로딩 접이식 재작성 섹션 + `AI 보고서 보기` details, CSS 토큰 재사용, UI 회귀 테스트 5건·README 표시 계약(`247d2c0`).
- 커밋·배포(승인 "커밋 + 배포까지"): prism-api `a703b7d`(feat<api>), prism-app `247d2c0`(feat<ui>). 원격 D1 `0019_article_rewrites.sql` 적용 — 적용 전 `migrations list --remote`에서 0019만 pending 확인, 9 commands 실행, 적용 후 pending 없음. 이어 Worker version `75bf2576-f725-4268-9dd9-8851266a0e41`를 `develop`에서 배포했다. 라이브 스모크: `/v1/articles` 200(20건, `rewrite`·`body` 키 없음), `/v1/articles/5740`·`/v1/articles/5739`·`/v1/articles/1` 200(`rewrite` 키 존재, 값 `null`).

### Blockers

- None

### Notes

- `[Risk]` 원문 약관상 공개 노출 권리는 확보되지 않았고, 사용자가 위험을 인지하고 진행을 선택했다(DEC-261116-article-rewrite-pipeline-4a7e). 배포 전 재검토 필요.
- 재작성 산출물은 아직 0건이다: provider `http_error`가 미해결이라 다음 `:00` cron은 `skipped`만 증가할 수 있다. `rewrite_migration_pending` degrade 경로는 이제 향후 마이그레이션 갭에서만 동작한다.

### Next

- 다음 `:00` cron의 `rewrites {reports, rewrites, skipped}` metrics와 재작성 생성 여부 확인.
- provider 실패(`http_error`) 근본 원인 라운드는 계속 별도 진행.
- prism-app 배포(iOS TestFlight)는 `scripts/release_ios.py` 경로로 별도 승인·서명 자격증명이 필요하다.

## 2026-11-04 — 요약 수정 배포(version 24d3a240)·첫 cron 관측·provider 실패 클래스 확정 (develop)

### Completed

- 그레이셜 디그레이데이션 보완 완료(`d293594`): `articleTargets`/`issueTargets`에서 migration 0018의 `summary_backoff` 테이블이 부재하면 선택을 무필터로 디그레이드하고 구조화 로그 `summary_backoff_unavailable`(stage article/issue, reason `migration_0018_pending`)를 남긴다. 게이트: `npm run typecheck` clean, `npm test` 145 passed, `git diff --check` clean.
- 원격 D1 `0018_summary_backoff.sql` 적용(승인 "배포까지 ㄱ"): 적용 후 `migrations list --remote` pending 없음.
- Worker 배포 version `24d3a240-bde2-43e4-8461-f2c9fccac021`(created 2026-11-04T03:00:10Z). 라이브 스모크: `/v1/issues?offset=0` 200, `/v1/home?since=0` 200, `/v1/issues/1972` 200.
- 새 코드 첫 cron을 `wrangler tail`로 관측(커넥션 드롭 5회 후 exit code 1이나 89 이벤트 캡처): `scheduled_run` → `summaries {generated: 0, skipped: 8}`, `budget {spentMicros: 20640000, capMicros: 0}`(상한 해제 운영 확인), `status: ok`. 8건 전부 `summary_generation_skipped` `reason: http_error`, `billing: uncertain`(article 4 + issue 4) — 신설된 `http_401/402/404` 코드는 관찰되지 않음.
- OpenRouter 더미 키 프로브(POST `/api/v1/chat/completions`): `HTTP 401 {"error":{"message":"Missing Authentication header","code":401}}` — 엔드포인트 도달 가능, 요청 형식이 auth 게이트에서 수용됨(malformed body 500 배제).
- 패치 산출물: `summary-budget-cap.patch`(926줄, d990f30→HEAD, 16파일, origin/develop 대비 `git apply --check` clean).

### Blockers

- Provider 근본 원인 미분류: `http_error` = {400,401,402,404,408,429,502,503} 밖 status 또는 fetch throw(`redirect:"error"`로 3xx도 `http_error`로 표출). 500 / 403 / fetch throw 의심. 실제 키의 원본 응답 필요.

### Next

- 정확한 status 확정: (a) `OPENROUTER_API_KEY`로 프로브(secret_exec, 사용자 승인) 또는 (b) 임시 raw status 로그를 추가해 재배포 후 다음 `:00` cron 캡처.
- 관찰된 status에 따라 근본 원인 수정(provider 제약 `zdr`/`data_collection`, 모델, redirect 정책, 자격증명).
- 2026-11 원장 정정(승인 "정정 승인"): `summary_budget` 2026-11 `spent_micros`를 실제 청구액으로 설정 — 수정판 배포로 unbilled 실패가 charge 0이라 현재 시점에 안전(현재값 20,640,000, 약 8×40k/h 증가 중).
- `origin/develop` push 대기(7c27c95, d293594 — develop가 origin 대비 2커밋 ahead).


## 2026-11-03 — 요약 예산 회계 결함 수정·상한 설정화·백오프·폴백 교체·배포 (develop)

### Completed

- 진단 확정 2건을 수정했다: (1) 정산 정책 타입화 — provider 실패에 `billing`("unbilled"|"uncertain") 판별자를 강제(openrouter.ts `providerFailure` 단일 생성점, `http_404` 신설)하고, 확실한 미청구 실패(missing_key·HTTP 400/401/402/404)는 charge 0, 불확실 실패(timeout·408/429/502/503·200 수신 후 invalid_response·미확인 http_error)는 기존 보수적 전액을 유지한다. summaries·comments_ai·opinion-map의 모든 settle 호출부가 이 정책을 통과한다. (2) 월 상한을 `SUMMARY_MONTHLY_CAP_MICROS` 설정값으로 전환(미설정·0=무제한; wrangler.jsonc에는 값을 넣지 않아 이번 배포는 무제한).
- `summary_budget_cap`과 모든 skip 사유의 구조화 로그 추가(기존 budget_cap 침묵 제거), `summary_backoff` 테이블(migration 0018, 로컬 적용)로 대상별 백오프(5회 실패 후 24h 쿨다운 재시도, 성공 시 행 삭제) 도입.
- 카탈로그 실측으로 삭제된 폴백 슬랙 `google/gemini-2.0-flash-lite-001`을 `google/gemini-2.5-flash`(structured outputs 지원, $0.30/$2.50 per 1M)로 교체.
- 테스트: 기존 140 유지·갱신 + 신규 5건(실패 클래스별 정산 0/전액 6케이스, 무제한 예약, budget_cap 로그, 백오프 스킵·쿨다운 복귀, fallbackModels 파싱) = 145 passed. 게이트 `npm run typecheck && npm test && git diff --check` 통과.
- 문서: README 예산 계약 갱신(4문단), DEC-014 신설.

### Blockers

- None

### Next

- 배포 후 정각 cron을 tail로 관측해 provider 실패 클래스(요청 형식/모델/키/크레딧)를 확정한다 — 원인 수정은 다음 라운드. 11월 원장 정정은 별도 사용자 단계.

## 2026-11-03 — 백필 재실행 커서 소진·원복 배포·문서 push (develop)

### Completed

- 승인("배포, 백필 재실행 전부 승인할게")에 따라 임시 크론(홀수 분 목록)으로 백필을 재실행해 잔여 커서를 소진했다. tail 캡처: `{"event":"issue_archive_backfill","status":"ok","slices":67,"formed":0,"updated":265,"skipped_live":7,"resumable":true,"span":{"start_at":1793011834,"end_at":1793683470}}` — 재개 실행이 잔여 67슬라이스 전체를 처리하고 `end_at`에 도달, `backfill_state` 행을 삭제했다. 로직 특성상 커서 없는 발화는 `min_at`부터 120슬라이스를 재처리하며 커서를 재생성하기 때문에 행 수가 0↔1로 플래핑한다(관측: 05:55 소진 → 05:57 재생성 → 05:59 소진 → 06:01 재생성 → 06:03 재생성 → 06:08:09 소진 확인). **06:08 소진 순간 원복 커밋(4a4db52)과 배포(version 020f0406-b7e1-49d2-b1e5-e1577cf4016c)를 즉시 실행해 스케줄을 `0 * * * *`만 남겼다.**
- 최종 실측: `backfill_state` 0행(배포 후 유지), `archived_issues` 102·`archived_issue_articles` 254, 마지막 갱신 1793681434. 스모크: `/v1/issues?offset=0` 200(106건 — 아카이브+라이브), `/v1/home?since=0` 200(20건, has_more true).
- 발화 불안정성의 원인과 권고: 커서 없는 발화가 전체 스팬을 재처리하는 설계는 임시 크론 제거 후에도 커서 재생성 위험을 남긴다 — `backfill.ts`의 무커서 경로가 최종 소진을 영구 판정하도록 하는 후속 개선을 권고한다(별도 과제).

### Blockers

- None

### Next

- origin push: 미push 커밋 5건(b643a94, 71c602d, 9265d9d, fb4bc6d, 9405f6d+원복 4a4db52)과 본 문서 커밋을 승인 범위 내에서 push한다.

## 2026-11-03 — README 운영 상태 동기화와 잔여 백필 커서 기록 (develop)

### Completed

- README의 백필 문단이 "migrations 0016/0017과 백필 실행은 local D1 only"로 남아 운영 실제(원격 적용·승인 백필 완료)와 어긋났다 — 운영 상태 사실대로 갱신했다: 0016·0017 원격 적용 완료, 승인된 운영 백필 1회 완료(archived_issues 102, archived_issue_articles 254), 트리거는 현재도 비활성(크론 미등록·플래그 부재), 추가 실행은 별도 승인 필요.
- 원격 D1 실측(read-only): `backfill_state`에 커서 1행(`cursor_at: 1793440234` — 슬라이스 ~50 지점)이 남아 있다. 임시 크론 구간의 겹침 실행(옛 표현 지연 발화 6건)이 완료 실행 이후 커서를 재기록한 잔여다. 향후 승인 실행은 이 지점(cursor + 1시간)부터 재개하며, 이미 완료된 후미 슬라이스는 멱등 upsert로 재처리 후 커서가 삭제된다.
- 마이그레이션·코드 동작 변경 없음(README·문서만).

### Blockers

- None

### Next

- 커서 소진(재개 완료)은 다음 승인 백필 실행 시점에 확인한다.

## 2026-11-03 — 승인된 운영 백필 실행·원복·최종 배포·스모크 (develop)

### Completed

- 승인된 "임시 크론 + 플래그 (Recommended)" 방식으로 운영 백필을 완료했다. 임시 커밋(b643a94, chore<ops>) 후 임시 배포 2회(버전 b674d0bb-…, a1bb998e-…): 첫 임시 크론 `2-58/2 * * * *`는 등록되었으나 Cloudflare 스케줄러가 발화하지 않아(tail로 05:02·05:04 부재 확인), 실행 보장 형태인 홀수 분 목록 크론(1,3,…,59)으로 교체 재배포했다. 이후 발화가 실제 백필을 실행했다(옛 표현이 늦게 발화하며 수집 로직을 실행한 이벤트 6건도 관찰 — 데이터 영향 없음, 크롤 dedupe·원자적 rebuild).
- 백필 결과: 실행 2회(1차 ≈49 슬라이스 진행 후 CPU 상한 종료 추정, 2차 완주) — 총 117 슬라이스, `backfill_state` 커서 행 소멸(완료 신호), `archived_issues` 102행·`archived_issue_articles` 254행. per-run formed/updated 메트릭은 tail 창이 완료 전에 끝나 미캡처(진행은 커서·행 수로 실측).
- 원복 커밋 71c602d(revert) 후 최종 배포: version `8e24e9e1-b1fd-44fd-a415-74dd4a96a21d`, triggers `["0 * * * *"]`만, `PRISM_BACKFILL_LOCAL` 부재 — 원복 설정 확인.
- 스모크(https://prism.bdev.io): `GET /v1/issues?offset=0` 200(106건 pool, 아카이브 이슈 포함, body 필드 없음), `GET /v1/issues/1972` 200(아카이브 이슈 상세), `GET /v1/home?since=0` 200(20건 페이지, has_more true, body 필드 없음).
- 게이트: `npm run typecheck` clean, `npm test` 140 passed, `git diff --check` clean.

### Blockers

- None

### Next

- 백필된 아카이브 이슈의 요약은 기존 시간당 4건 cron이 시간에 걸쳐 채운다(변경 없음). 이 문서의 docs 커밋은 로컬에만 있어 origin/develop이 1커밋 뒤쳐진다 — 다음 승인 push에서 동기화.
- README의 백필 "local D1 only" 문구가 이제 과거형이 된다 — 별도 문서 정리 필요(이번 touch 범위 밖).

## 2026-11-03 — develop fast-forward 통합과 원격 D1 0016·0017 (feat/issue-archive → develop)

### Completed

- `feat/issue-archive`(799ffda)를 `develop`으로 fast-forward 통합했다: develop@83d0bff → 799ffda(본 브랜치는 feat/activity 18f4353 위 재구성 — activity·리뷰 수정 전부 포함, ff-only 성공). 통합 결과 게이트 재실행: `npm run typecheck` clean, `npm test` 140 passed, `git diff --check` clean. 소멸된 prism-release/api worktree 등록은 `git worktree prune`으로 정리 후 develop을 본 저장소에서 checkout했다.
- 원격: 승인된 `origin develop` push와 원격 D1 0016·0017 apply를 이 커밋 직후 승인된 단계로 실행한다(운영 백필·Worker 배포는 별도 승인 대기로 제외).

### Blockers

- None

### Next

- 운영 백필 실행 방식과 Worker 배포는 사용자 승인 대기다. 실행 시 순서: 운영 body 가용성 프로브 → `PRISM_BACKFILL_LOCAL=1` 백필(원격 트리거 방식 확정 후) → 배포 → 스모크.

## 2026-11-03 — 리뷰 결함 수정: 백필 안전 계약, pool 라우팅, activity 통합 (feat/issue-archive)

### Completed

- 로컬 통합을 저장소 정책대로 정리했다: `feat/issue-archive`를 `feat/activity`(18f4353) 위로 rebase해 activity 작업(개인화 preference, 공개 닉네임, comments 변경 포함)과 아카이브 기능을 한 브랜치에 모았다. 이제 develop이 feat/activity를 fast-forward하면 본 브랜치도 fast-forward로 통합된다(원격 작업 없음).
- 백필 안전 계약(`backfill.ts`) 재작성: 기존 아카이브 행의 cached summary/summary_model/briefing_data는 절대 덮어쓰지 않는다(중간 슬라이스의 소스셋 변화가 retire 이월 캐시를 NULL로 regression시키던 결함 제거 — 회귀 테스트). 라이브 이슈는 아카이브에 복제하지 않고 건너뛴다(`skipped_live`). 시작/끝/슬라이스/예산 경계를 검증하고, 실행당 최대 120 슬라이스로 `backfill_state` 커서(0017)에 진행을 저장해 재개 실행으로 전체 범위를 완수한다(요청된 과거 복구 범위 축소 없음). 이슈별 쓰기 그룹이 배치 경계에서 다른 이슈와 섞이지 않는다.
- 생산 안전장치: 백필 cron은 `wrangler.jsonc` triggers에 없고 `PRISM_BACKFILL_LOCAL` 플래그도 기본 부재라, 플래그 없이는 실행이 `issue_archive_backfill_skipped`로 무시된다. 로컬 검증은 `--var PRISM_BACKFILL_LOCAL:1`로 수행.
- 기사↔이슈 라우팅을 pool 인식으로 교체: legacy `issue_articles`는 0006 이전 행만 가져 어디에도 쓰이지 않던 dead-table 조회를 `issueIdForArticle`/`anchorArticleForIssue`(legacy ∪ archive ∪ live)로 통일 — 코멘트(기사·이슈), opinion map, 생각, 저장, AI suggestions가 아카이브 이슈에서도 동작. `savedIssues`도 pool을 읽어 저장 후 retire된 이슈 카드가 사라지지 않는다. opinion map 헤더도 pool(+legacy 하위)에서 해석.
- 인덱스·쿼리 플랜 실측: 0017에 `idx_issue_generation_issues_issue_id` 추가. EXPLAIN QUERY PLAN 실측(로컬 D1): pool 읽기는 `SCAN a USING INDEX idx_archived_issues_updated`(LIMIT 조기 종료), 라이브 판정 프로브는 `SEARCH x USING COVERING INDEX ... (generation_id=? AND issue_id=?)`, countNewIssues는 `SEARCH a USING COVERING INDEX idx_archived_issues_updated (updated_at>?)` — 풀 테이블 스캔 없음. 증가 억제 제안(운영 비파괴): 공개 읽기 rate limit과 아카이브 보존 기간은 별도 사용자 결정으로 기록.
- `validDaumDate`에 연도 상하한(1996–2100)을 추가해 파손된 og:regDate가 클러스터링 창 계산으로 흐르지 않게 했다.
- 테스트: 기존 134건 유지 + 신규 6건(백필 경계 검증, 캐시 보존·라이브 스킵, 커서 재개, 150페이지·20페이지 경계, 아카이브 이슈 댓글 POST·saved-issues, 아카이브 브리핑 재생성) = 140 passed. `npm ci && npm run typecheck && npm test && git diff --check` 통과.
- 로컬 D1 재검증: 0017 적용, 플래그 있는 백필 cron 실행(115 slices, 커서 완료 후 삭제), 플래그 없으면 skipped, 시간 cron retire 노출(`v1/issues`·`/v1/issues/9001` 200), 아카이브 이슈 댓글 POST 201 E2E.

### Blockers

- None

### Notes

- 계획 문서의 "API DEC-013"은 activity 브랜치의 번호 관례(DEC-005–010 선사용, DEC-011부터)를 따른 올바른 번호였다. 통합은 rebase로 정리됐고 원격 작업은 수행하지 않았다.
- 아카이브 무증가 억제를 위한 운영 rate limit/보존 기간 도입은 사용자 승인이 필요한 별도 결정이다(기록만, 미실행).

### Next

- 승인 후 원격 적용(0016·0017)·운영 백필·배포·스모크를 진행한다.

## 2026-11-03 — 이슈 아카이브·백필·이슈 상세 on `feat/issue-archive`

### Completed

- `feat/issue-archive` 브랜치를 API `develop`(83d0bff)에서 생성해 구현했다: `0016_issue_archive.sql`(`archived_issues`/`archived_issue_articles` + 인덱스), 세대 교체 시 retire 이월·재형성 회수(`issues.ts`), 읽기 pool 확장(`issues.ts` `listIssues(offset)`·`getIssue`, `home.ts` 피드 CTE·`comment_count`·`countNewIssues`), `GET /v1/issues/{id}` 신설+public allowlist, `/v1/issues` `offset`과 `/v1/home`·`/v1/articles` 오프셋 상한 10,000(`router.ts`), 슬라이스 백필(`backfill.ts`), `issueTargets` pool 확장(`summaries.ts`), 로컬 전용 백필 cron 트리거(`index.ts`, 운영 triggers 미등록).
- `assignIssueIds` 시그니처를 유지한 채 used 집합을 기존 id 전체로 시드해 아카이브 영속화 아래 새 anchor id가 타 key 기존 id와 충돌하지 않게 했다(회귀 테스트 포함).
- 테스트: 기존 110건 전수 통과 + 신규 `test/issue-archive.test.ts` 5건(retire 이월·세 pool 노출, 재형성 id 회수·요약 보존, 혼합 pool 이슈 단위 페이징·카테고리 필터·배지, 백필 슬라이스 시각·연속성·멱등·라이브 세대 무변경, identity 충돌 방지). `npm ci && npm run typecheck && npm test && git diff --check` 전부 통과(115 passed).
- 로컬 D1 검증: `wrangler d1 migrations apply prism-api --local`로 0016 적용. `wrangler dev --test-scheduled`에서 시간 cron 실행 → 로컬 singleton 이슈 9001이 48h 창 밖으로 나가 retire되어 `archived_issues`로 이월되었고 `/v1/issues`·`/v1/issues/9001`(200)·`/v1/home` 세 경로 모두 노출을 확인했다. 백필 cron 2회 연속 실행에서 아카이브 1행/1링크 유지(무중복, 슬라이스 115개). 요약 포함 상세 응답 파싱은 `test/issue-archive.test.ts`에서 확정(로컬 샘플 이슈는 briefing 미보유).
- 문서: DEC-005 신설, README에 아카이브·상세·백필 계약과 원격 미적용 표기.

### Blockers

- None

### Notes

- 원격 D1 0016 적용·운영 백필·Worker 배포는 이번 범위 밖이며 별도 사용자 승인이 필요하다(순서: 운영 body 가용성 프로브 → 원격 apply → 백필 실행 → 배포 → 스모크).
- 통합 시 API `develop`은 `feat/activity`(18f4353, 배포 코드 포함)를 먼저 fast-forward해야 한다. `feat/issue-archive`는 83d0bff 기반이므로 그 이후에는 rebase 후 fast-forward 통합이 필요하다.
- 계획 문서의 "API DEC-013" 표기는 activity 브랜치가 세운 번호 관례("DEC-005–DEC-010은 이전 기록·교차 참조로 사용, 새 항목은 DEC-011부터")을 따른 결과다 — 아카이브 결정은 DEC-013으로 기록했다.
- legacy `issues`/`issue_articles`의 dead-table 매핑 결함(`/v1/issues/:id/comments`가 이 테이블을 조회)은 별도 과제로 유지했다.

### Next

- 승인 후 원격 적용·백필·배포 단계를 진행하고, 운영 body 가용성(`SELECT COUNT(*),MIN(published_at),MAX(published_at) FROM articles WHERE body IS NOT NULL`)을 먼저 실측한다.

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
## 2026-10-30 — 운영 배포: D1 0015 적용 + Worker 배포 (승인 "API·DB와 TestFlight")

### Completed

- **대상**: 계정 `DNS` (`dc198a113e8dcc39c2258f8fbddecb99`), D1 `prism-api` (`151a6c19-76ee-4203-bf0c-7ca23c2eb26d`), Worker `prism-api` (route `prism.bdev.io`). 인증은 계정 소유자의 Global API Key이며 비밀·PII는 출력하지 않았다.
- **배포 전 검증**: `npm test` 129 passed (13 files), `npm run typecheck` 오류 0, `wrangler deploy --dry-run` 성공(191.63 KiB / gzip 53.01 KiB, 바인딩 6종 정상).
- **원격 마이그레이션 상태**: `wrangler d1 migrations list --remote` → `0015_public_profile.sql` 1건만 pending (0001–0014 적용 상태).
- **백업**: `wrangler d1 export prism-api --remote`로 pre-0015 백업 생성 → 개인정보 보호 위치(디렉터리 `0700`, 파일 `0600`), sha256 `3c5ce24131b5f08eb0a446200070fe9890306daffd33a02c2c30d121f969d97e`, 6,446,278 bytes. 내용은 열람·출력하지 않았다.
- **백업 정합성 + rehearsal**: 백업을 새 SQLite로 복원 → `PRAGMA integrity_check` `ok`, `foreign_key_check` 0행, 사전 카운트 users=1 / articles=1029 / interests=2 (그 외 0). 복원 클론에 `0015`를 적용해 성공 확인(`users.nickname` 추가, `user_recommendation_settings` 생성, 기존 1개 계정 중립 기본값 백필, NULL 0), 적용 후 integrity `ok`·카운트 불변. 2회차 적용은 `duplicate column name`으로 실패 → 정확히 1회 적용 대상임을 확인(wrangler tracking이 보장). rehearsal 클론은 PII 사본 최소화를 위해 삭제했다.
- **적용 순서**: DB 먼저(additive only) → Worker. 기존 Worker는 `users.nickname`을 참조하지 않으므로 컬럼 추가는 하위 호환이다.
- **원격 적용**: `wrangler d1 migrations apply prism-api --remote` → `0015_public_profile.sql ✅` (4 commands, 1.58ms). 사후 확인: pending 없음, 원격 스키마 `nickname_col=1`·`settings_table=1`, `users_neutral_default=1`·`users_null_nickname=0`, articles=1029·interests=2 불변.
- **Worker 배포**: `wrangler deploy --message "release: public nickname + recommendation preference (5fb1174 + local changes)" --tag 5fb1174-local` → version `8579a487-be8f-41e0-827f-c9cd54768e16`, 100% 트래픽, startup 8ms, 커스텀 도메인 `prism.bdev.io`·cron `0 * * * *`·바인딩 6종 보존.
- **운영 smoke**: `/health` 200 `{"status":"ok"}` + `cache-control: no-store`·`x-content-type-options: nosniff`; `/v1/categories` 200(8값); `/v1/issues` 200; `/v1/home?sort=recommended` 200; 미인증 `/v1/me/profile`·`/v1/me/recommendation`·`/v1/me/blocks` 각 401 `login_required`; `/v1/me/profile` DELETE 404.
- **Rollback 기준**: 직전 배포 version `2a07b5cb-185e-4029-bc27-9d91f24ed997` (소스 83d0bff). `0015`는 additive라 구 Worker와 공존 가능하며, 필요 시 이전 version으로 되돌리거나 검증된 백업 복원으로 복구한다.

### Blockers

- 없음(이 저장소 범위). iOS TestFlight 업로드는 앱 저장소 항목이며 서명 경로 부재로 중단됐다(앱 `.agents/PROGRESS.md` 참조).

### Notes

- 원격 쓰기는 이번 범위에 필요한 최소만 수행: D1 마이그레이션 적용 1회, Worker 배포 1회. push·Git 원격 작업 없음, `secret_exec` 미사용.
- **미검증**: 인증 사용자 대상 `/v1/me/profile`·`/v1/me/recommendation` round-trip은 운영에서 실행하지 않았다(운영 계정 자격증명 미접근, 불필요한 쓰기 회피). 동일 스키마 로컬/테스트 129 테스트 + 원격 스키마 검증으로 대체한다. 운영 데이터에 comments·issues가 0이라 닉네임 직렬화 경로는 운영에서 관측되지 않는다.
- `d1 export`가 1시간 유효 presigned URL을 출력했으나 만료된 값이며 이 문서에 재기재하지 않는다.

### Next

- 앱 iOS TestFlight: Apple Distribution 인증서+개인키 확보와 ASC 계정/API key 준비 후 재개.

## 2026-10-30 — 공개 닉네임·추천 personalization API 계약 (migration 0015 로컬 전용)

### Completed

- **공개 닉네임(DEC-011)**: `migrations/0015_public_profile.sql`이 `users.nickname`(nullable)과 기존 행 중립 백필(`프리즘 사용자`), `user_recommendation_settings` 테이블을 추가한다. `GET/PUT /v1/me/profile`로 조회·수정하고(`validNickname`: trim·1–20 code point·`\p{Cc}`/`\p{Cf}` 거부, ZWJ/ZWNJ 예외, 중복 허용), 댓글·답글·프로필 통계·차단 목록 직렬화를 `users.nickname`으로 전환하고 `nicknameFromEmail`을 제거했다.
- **추천 personalization(DEC-012)**: `GET/PUT /v1/me/recommendation`(`{personalization}`, 기본 on)을 추가하고 `homeFeed`가 off일 때 관심 분야 기반 정렬과 `recommendation_interest`를 비활성하도록 게이팅했다(`개인화만 끄기`; `추천순`/`최신순`과 `interests` 응답은 유지).
- **테스트**: `test/profile.test.ts` 신규 — 닉네임 중립 기본값·수정·중복 허용·유효하지 않은 입력(빈값/초과/C0/C1/DEL/bidi/ZWSP/BOM/soft hyphen)·국제 문자·ZWJ 이모지 수락, 댓글/답글/프로필/차단 목록의 이메일 비노출, 차단 목록 공개 닉네임(중립 기본값·중복·계정 격리), recommendation 기본값·opt-out·비boolean 거부·순차 쓰기 최종값, personalization on/off의 실제 피드 정렬·이유 효과.
- 검증: `npm test` 129 passed (13 files), `npm run typecheck` 오류 0, `git diff --check` 0. `0015`는 `npx wrangler d1 migrations apply prism-api --local`로 로컬 적용 확인(4 commands; `users.nickname`·`user_recommendation_settings` 존재).
- README에 새 엔드포인트와 `0015` 로컬 전용 상태를 기록했다.

### Blockers

- **원격 미배포**: `0015_public_profile.sql`은 로컬·테스트 D1에만 적용됐고 **원격 D1·Worker에는 배포되지 않았다**. 운영 API는 `/v1/me/profile`·`/v1/me/recommendation`을 제공하지 않고, `users.nickname` 조회가 필요한 댓글·차단 목록 경로도 마이그레이션 없이는 실패한다 — 앱 설정 기능의 실행 선행 조건이다(앱 `.agents/PROGRESS.md` 동일 항목). 원격 적용은 별도 승인·백업·preflight 후에만 한다.
- 의존성 복구: 독립 리뷰 중 `pnpm` 실행이 `node_modules`를 손상시켜(`vitest` 부재, `@cloudflare/vitest-plugin` UNMET, `npm test` 실패) 프로젝트 절차 `npm ci`로 복구했다(added 75 packages, 0 vulnerabilities). `package.json`/`package-lock.json`은 미변경.

### Notes

- 원격 작업 없음(로컬 D1·로컬 테스트만). 커밋·push 미실행.
- 서버 계약은 workerd 통합 테스트로 검증했다. 앱 실행 검증(브라우저·기기)은 앱 저장소 항목이며 이 저장소 범위 밖이다.

### Next

- 승인 후 `0015_public_profile.sql` 원격 적용 + Worker 배포, 이후 앱 설정 기능 end-to-end 확인.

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
