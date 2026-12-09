---
project: prism-api
created: 2026-10-27
updated: 2026-12-09
---

# TODO

## 2026-12-09 — 팀 이슈 수정 시 브리핑 유지와 직접 편집
- [x] (2026-12-09) 저장·재생성이 브리핑을 지우지 않고 재생성 표시만 남기며, question·impacts·facts·related를 관리자가 직접 정하게 했다(migration 0033, prism-admin 편집기 포함). `npm run typecheck`, `npm test` 통과 / DEC-261209-team-briefing-authored-5d1e.
- [ ] (2026-12-09) 사용자 승인 후 0033 원격 적용 → prism-api 배포 → prism-admin 배포. 완료 기준: 운영 `/v1/issues/{10049,10050,10051}` 응답이 배포 전과 같고, 관리자 요약 수정 뒤에도 질문·영향이 남는다 / DEC-261209-team-briefing-authored-5d1e.
- [ ] (2026-12-09) 운영 10049–10051의 사람이 넣은 브리핑 값을 직접 편집 값으로 옮길지 정한다(관리 화면 "현재 브리핑 불러오기" 저장 또는 백필 SQL, 원격 쓰기 승인 필요). 완료 기준: 세 행의 `briefing_authored_json`이 채워지거나 옮기지 않기로 결정한다 / DEC-261209-team-briefing-authored-5d1e.

## 2026-12-06 — 연 1회 크롤링과 시연용 팀 전용 피드
- [x] (2026-12-06) 수집 cron을 `0 0 6 12 *`로 바꾸고 `PUBLIC_TEAM_ONLY=1` 공개 목록 필터를 feature branch `feat/yearly-crawl-team-only`에 로컬 커밋했다. `npm run typecheck`, `npm test`(31 files / 273 tests), `git diff --check develop...HEAD` 통과. / DEC-261206-yearly-crawl-team-only-426d.
- [ ] (2026-12-06) 사용자 승인 후 `feat/yearly-crawl-team-only` push, `develop` ff 통합, `wrangler deploy`로 cron·vars 반영, `/v1/home`·`/v1/issues`·`/v1/app/version`(0.4.0) 스모크. 완료 기준: 원격 트리거가 `0 0 6 12 *`이고 공개 목록이 게시 팀 이슈와 그 출처 기사만 반환한다 / DEC-261206-yearly-crawl-team-only-426d.

## 2026-11-26 — 팀 이슈 AI 브리핑과 댓글
- [x] (2026-11-26) 게시 팀 이슈에 AI 브리핑 생성·캐시·무효화와 댓글 회귀 테스트를 추가했다. `npm run typecheck`, `npm test`(25 files / 227 tests), `git diff --check` 통과. 남은 작업: 0027 원격 적용·배포·운영 관측(별도 승인) / DEC-261126-team-issue-briefing-comments-8f2c.
- [x] (2026-11-26) OpenRouter live 상태와 AI 프롬프트/스키마/validator를 점검하고 change_note의 빈 출력 및 120자 상한 불일치를 수정·활성화했다. key/model live OK(174 change notes, 최근 summaries/reports 모델 `openai/gpt-6-luna`), 20:50 KST cron `failuresByType {}`. root cause는 유효한 빈 출력을 실패 처리하고 schema 240자/validator 120자가 불일치한 점이다. 코드 `0179595`; migration 0028 적용 후 Worker deploy 완료(version `631cc88f-07ff-428f-852d-2e10b35b5aed`). D1 174행 보존, migration list pending 0, `/health`·`/v1/app/version`·`/v1/home` 모두 200. 상세/백업·rehearsal 결과는 아래 PROGRESS 참조.
- [ ] (2026-11-26) 앱이 팀 이슈 댓글을 기사 경로로 쓸 때 같은 기사를 공유하는 크롤 이슈로 귀속될 수 있는 위험을 확인한다. 완료 기준: prism-app이 팀 이슈를 `/v1/issues/{id}/comments`로 쓰거나, 운영 팀 이슈 출처가 크롤 이슈와 겹치지 않음을 확인한다. / DEC-261126-team-issue-briefing-comments-8f2c.

## Current session — nickname uniqueness and local E2E
- [x] (2026-11-24) Enforce normalized nickname claims while grandfathering existing duplicates and same-owner resubmission.
- [x] (2026-11-24) Snapshot comment nickname at write time and preserve legacy rows by backfill.
- [x] (2026-11-24) Add E2E-only loopback OpenRouter mock seam and production-ignore tests.
- [x] (2026-11-24) Add local D1 QA fixtures and one-command E2E serve workflow.
- [x] (2026-11-24) `npm run typecheck`, `npm test` (21 files / 206 tests), `git diff --check`, and local D1 seed/start/AI smoke.

## Round 12 (2026-11-19) — 4-6 변경 내용과 이미지 수집 상태

- [x] B `issue_change_notes` 실시간 검증: 14:00 UTC 첫 cron 이후 2행(이슈 6530·6606, 모델 `openai/gpt-6-luna`, marker 498638), `summary_budget` 2026-11 spent 118589014 → 118597440. 이전 "행이 없다"는 실패가 아니라 타이밍이었다(cron `0 * * * *`, `wrangler.jsonc:12`; B Worker 배포 약 13:43 UTC → 첫 실행 14:00 UTC). / DEC-261119-article-image-change-note-6a4e.
- [x] 기사 대표 이미지 crawl 실시간 검증: `articles.image_url` non-null 15건, `/v1/issues?offset=0`에서 2건이 `image_url`(img1.daumcdn.net), 2건이 `change_note`를 가진다. / DEC-261119-article-image-change-note-6a4e.
- [ ] 변경 내용 문체를 해요체로 고정. 현재 생성물이 섞여 있다: 이슈 6530 "…잘 어울린다고 말했다.", 이슈 6606 "…내용을 추가했습니다.", Figma 8010:5292 샘플 "시민 의견 수렴 일정 내용을 추가했어요". 완료 기준: (1) `generateIssueChangeNoteAI`의 task 문구가 해요체 종결을 명시한다, (2) 생성 결과 3건 이상을 확인해 모두 해요체다, (3) 기존 2행은 다음 marker 변화에서 재생성되거나 수동 표식 없이 둔다는 결정을 DEC에 기록한다. [진행: 프롬프트 지시와 회귀 테스트 완료; 운영 생성 3건 확인 및 기존 2행 처리 결정은 미완료] / DEC-261119-article-image-change-note-6a4e.
- [ ] 저장된 이슈 응답의 `image_url`·`change_note`는 `null`이다(빼기 목록, 제외 확정). 재검토하지 않는다.
- [ ] 월 예산 상한 미설정(무제한) 유지. 2026-11 `spent_micros` 118597440(약 $118.60, micro-USD). / DEC-261119-no-monthly-cap-7d3b [Risk].

## High Priority

- [x] (2026-11-26) AI 전용 cron(`10-50/10 * * * *`)과 기사·이슈 6시간 수집 창으로 신규 콘텐츠만 AI 처리한다(요약·보고서·재작성·변경 내용, 크롤/클러스터링/prune 없음). 보고서·재작성 상한 4로 인상, 이슈 브리핑·변경 내용도 창 적용. `npm run typecheck`, `npm test`(24 files/221 tests), `git diff --check` 통과. 남은 작업: push·develop 통합·배포·운영 관측(사용자 승인 범위) / DEC-261126-ai-only-cron-0d3d, DEC-261126-ai-scope-caps-27e4.
- [ ] (2026-11-26) `.agents` DECISION/PROGRESS 보존 정리: 최신 10개만 남기고 오래된 항목을 `archive/DECISION-2026.md`·`archive/PROGRESS-2026.md`로 이동한다. 완료 기준: 이동 전후 항목 수·본문 바이트 합이 같고 링크/ID가 유지된다 / DEC-261126-ai-only-cron-0d3d.

- [x] (2026-11-23) 관리자 기능 확장: dashboard, 신고 종결, 사용자 검색·정지, 크롤 이슈 숨김·pin·브리핑 예약, 팀 이슈 초안/게시·삭제, 공지 API, 감사 로그. README 계약·회귀 테스트 완료, 0024 원격 적용 및 Worker 배포 완료 / DEC-261123-admin-extended-issues-7ac2.
- [x] (2026-11-23) 관리자 JSON API 및 영구 팀 이슈 등록: token 보호, 댓글 숨김/복구/삭제, 팀 이슈 CRUD와 기존 feed/detail 응답 통합. 이미지 attribution은 사용자 결정으로 API metadata에만 보존하고 앱 표시는 추가하지 않았다. migration 0023, Worker secret, 배포까지 완료 / DEC-261123-admin-team-issues-c159.
- [ ] D1 `0020_anonymous_identity.sql` 로컬·원격 적용 후 `POST /v1/auth/anonymous` 스모크(같은 device_id 재호출이 같은 user id + 새 토큰) — 완료 기준: 적용 후 200/동일 user 확인 / DEC-261116-anonymous-device-identity-2d9c.
- [ ] 원격 배포 후 익명 토큰으로 댓글 게시·본인 삭제 라이브 확인 / 같은 DEC.
- [ ] 아카이브 무증가 억제 결정: 공개 읽기 엔드포인트 rate limit 도입과 아카이브 보존 기간 정책을 사용자 승인으로 확정한다(기록된 제안, 비파괴 — 임의 삭제 금지). DEC-013 후속.
- [x] 2026-11-03 — `feat/issue-archive`를 develop으로 ff 통합, 원격 push·D1 0016·0017 apply, 승인된 임시 크론+플래그 운영 백필(102행) 완료 후 원복·최종 배포(8e24e9e1)·스모크까지 실행했다. DEC-013.
- [x] 2026-11-03 — 잔여 커서 소진 재실행 완료(tail 메트릭: slices 67 / updated 265 / skipped_live 7), 원복 배포(version 020f0406, `0 * * * *`만), 스모크 200 확인. DEC-013.
- [x] 2026-11-04 — 수정본(version 24d3a240) 배포 후 cron 관측으로 실패 클래스 확정: 8건 전부 `http_error`/`billing=uncertain`, 더미 키 프로브는 auth 게이트 HTTP 401(엔드포인트·요청 형식 정상). DEC-014 후속.
- [x] (2026-11-26) OpenRouter 전체 점검: key/model live OK(174 change notes, 최근 summaries/reports 모델 `openai/gpt-6-luna`), 20:50 KST scheduled cron `failuresByType {}`. 현재 남은 10개 change_note backoff는 provider 장애가 아니라 prompt가 허용한 빈 출력과 240/schema 대 120/비허용 validator의 모순으로 확인; 코드에서 empty marker를 settled NULL로 기록하고 schema maxLength를 120으로 맞춤. 적용은 migration 0028 후 deploy 순서이며 별도 승인 필요.
- [ ] 2026-11 원장 정정: `summary_budget` 2026-11 `spent_micros`를 실제 청구액으로 설정(승인 "정정 승인" — 수정판 배포로 unbilled 실패는 charge 0이라 안전). DEC-014.
- [ ] `origin/develop` push(7c27c95, d293594 — develop가 origin 대비 2커밋 ahead, 승인 대기). DEC-014.
- [ ] 백필된 아카이브 이슈 요약은 시간당 4건 cron으로 순차 채워진다(모니터링). 2026-11 원장 정정은 별도 승인 단계. 무커서 발화의 커서 재생성(플래핑) 제거는 별도 코드 개선 과제. DEC-013.
- [x] 2026-11-04 — 요약 예산 회계 결함 수정(실패 클래스별 정산), `SUMMARY_MONTHLY_CAP_MICROS` 설정화(무설정=무제한), budget_cap 로그, 백오프 테이블(0018 원격 적용), 폴백 슬랙 교체; 145 passed·배포 완료(version 24d3a240, 운영 capMicros 0 확인). DEC-014.
- [ ] 운영 백필 실행 방식과 Worker 배포를 사용자 승인으로 확정해 실행한다(프로브 → 백필 → 배포 → 스모크). DEC-013.
- [ ] Confirm OpenRouter provides an enforceable per-request billing ceiling compatible with the `$20` monthly budget; until verified, treat D1 accounting as a soft reservation ledger and do not claim a hard billing cap.
- [ ] Decide unsafe-link allowed domains, accumulated-report auto-hide thresholds, and report-result notifications; no Figma policy is specified.
- [x] 2026-11-16 — 익명 계정 API(`/v1/auth/anonymous`, 댓글 초안) 운영 배포 version `015c06ab`(직전 `75bf2576` 롤백 기준), 라이브 스모크 통과 / DEC-261116-anonymous-device-identity.
- [x] 2026-10-30 — Settings block-list route 구현 완료: `GET /v1/me/blocks`가 호출자 스코프로 차단 대상의 **공개 닉네임**을 반환하고(중립 기본값 폴백) `DELETE /v1/users/:id/block`이 멱등 해제를 제공한다 / DEC-011.
- [ ] Generate Opinion Map groups in Phase 6; until groups exist, diverse comment sort falls back to latest.
- [x] 2026-10-30 — `0015_public_profile.sql` 운영 D1 적용 + Worker 배포 완료(승인 "API·DB와 TestFlight"): pre-0015 백업(`0600`, sha256 기록)·`integrity_check`/FK 검증·복원 클론 rehearsal 후 적용, 사후 pending 0·스키마/백필/카운트 확인, 운영 smoke 통과. version `8579a487-…` 배포, 직전 `2a07b5cb-…`가 rollback 기준 / DEC-011, DEC-012.
- [ ] 운영에서 인증 사용자 대상 `/v1/me/profile`·`/v1/me/recommendation` round-trip을 1회 확인한다 — 자격증명 접근·불필요한 쓰기를 피해 이번 배포에서는 실행하지 않았다(운영 comments·issues 0으로 닉네임 직렬화 경로도 미관측).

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
