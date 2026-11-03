---
project: prism-api
created: 2026-10-27
updated: 2026-11-03
---

# TODO

## High Priority

- [ ] 아카이브 무증가 억제 결정: 공개 읽기 엔드포인트 rate limit 도입과 아카이브 보존 기간 정책을 사용자 승인으로 확정한다(기록된 제안, 비파괴 — 임의 삭제 금지). DEC-013 후속.
- [x] 2026-11-03 — `feat/issue-archive`를 develop으로 ff 통합, 원격 push·D1 0016·0017 apply, 승인된 임시 크론+플래그 운영 백필(102행) 완료 후 원복·최종 배포(8e24e9e1)·스모크까지 실행했다. DEC-013.
- [x] 2026-11-03 — 잔여 커서 소진 재실행 완료(tail 메트릭: slices 67 / updated 265 / skipped_live 7), 원복 배포(version 020f0406, `0 * * * *`만), 스모크 200 확인. DEC-013.
- [ ] 수정본 배포 후 cron 관측으로 provider 실패 클래스(요청 형식/모델/키/크레딧)를 확정하고 근본 원인을 수정한다. DEC-013 후속.
- [ ] 백필된 아카이브 이슈 요약은 시간당 4건 cron으로 순차 채워진다(모니터링). 2026-11 원장 정정은 별도 승인 단계. 무커서 발화의 커서 재생성(플래핑) 제거는 별도 코드 개선 과제. DEC-013.
- [x] 2026-11-03 — 요약 예산 회계 결함 수정(실패 클래스별 정산), `SUMMARY_MONTHLY_CAP_MICROS` 설정화(무설정=무제한), budget_cap 로그, 백오프 테이블, 폴백 슬랙 교체; 145 passed·배포 완료. DEC-014.
- [ ] 운영 백필 실행 방식과 Worker 배포를 사용자 승인으로 확정해 실행한다(프로브 → 백필 → 배포 → 스모크). DEC-013.
- [ ] Confirm OpenRouter provides an enforceable per-request billing ceiling compatible with the `$20` monthly budget; until verified, treat D1 accounting as a soft reservation ledger and do not claim a hard billing cap.
- [ ] Decide unsafe-link allowed domains, accumulated-report auto-hide thresholds, and report-result notifications; no Figma policy is specified.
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
