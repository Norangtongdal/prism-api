---
project: prism-api
created: 2026-10-27
updated: 2026-11-28
---

# Memory

## Patterns

- 선택 롤백에서는 0.3.8처럼 검증된 `applies_to` 저장 문구를 그대로 읽는다. 0.3.9 때 저장된 불확실성 안내도 임의로 채우거나 바꾸지 않는다. 기존 앱용 출처 표시는 검토본과 정확히 일치하거나 저장된 출처가 현재 공개 기사와 일치하는 경우에만 돌려주며, 새 브리핑에는 만들지 않는다.
- 브리핑 생성 입력 ID는 새 캐시에만 기록한다. 과거 이슈 구성 기사 전체를 실제 입력으로 간주하지 않는다. 관련 기사 후보가 바뀌면 추천만 제외하고 브리핑 본문은 보존한다.
- `briefing_data`는 같은 구성의 활성 이슈, 아카이브, 팀 이슈에 남을 수 있다. 0.3.8 패치 직후 보관한 20개 공개 응답(활성 5·아카이브 14·팀 1)의 `applies_to`에는 모두 `20대`가 있었지만 현재 운영 전체 건수나 근거 유무를 뜻하지 않는다. 기존 캐시는 프롬프트 수정으로 재생성되지 않는다. 크롤 이슈는 본문 수집 6시간 창·NULL 조건, 팀은 게시 상태·NULL 조건과 실행당 1건 상한을 따른다.
- 운영 수정이 필요하면 한 이슈의 공개 출처와 대상 필드를 검토하고 이전 값·조건부 교체·롤백·읽기 확인을 준비한 뒤 정확한 작업 승인을 받는다. 오래된 캐시 초기화는 재생성을 보장하지 않는다. 이전 20개 패치나 비공개 생각 답변에는 적용하지 않는다.

- Provider 실패는 `providerFailure()` 단일 생성점에서 `billing: "unbilled"`(charge 0) / `"uncertain"`(보수적 전액)으로 분류되고, UNBILLED = missing_key·HTTP 400/401/402/404다. 상한은 `SUMMARY_MONTHLY_CAP_MICROS` env(미설정/0=무제한)이며 wrangler.jsonc에는 넣지 않는다 (DEC-014).
- `src/types.ts:CATEGORIES` is the shared source for category response and `validCategory`; crawler `SECTIONS` maps only verified Daum routes.
- Database migrations are versioned under `migrations/` and local-only validation uses Wrangler D1 local state.
- Account display identity is `users.nickname` (public, non-unique, neutral default `프리즘 사용자`); comment, reply, profile-stats and block-list responses serialize it and never derive a name from `users.email` (DEC-011).
- Recommendation personalization is a persisted account flag (`user_recommendation_settings.personalization`, default on); only the recommended interest ordering and `recommendation_interest` depend on it (DEC-012).

## Heuristics

- Keep category options selectable even when no source currently maps to them; represent source gaps in `UNMAPPED_CATEGORIES` rather than guessing.

## Anti-patterns

- 실패에도 예약 전액을 지출로 확정하지 마라 — billing 클래스 구분이 없으면 100% 실패·청구 0에도 원장이 정확히 $20 cap까지 소진됐다 (DEC-014).
- Do not apply a local migration to remote D1 without separate user approval.
- Do not call robots-disallowed/internal API paths to source categories.

## Lessons Learned

- The new Figma category taxonomy is separate from what can currently be crawled from Daum; do not equate selectable categories with mapped ingestion.

## Gotchas

- workerd는 `fetch` init의 `redirect: "error"`를 요청 전에 `TypeError: Invalid redirect value`로 거부한다(허용값은 `follow`·`manual`). 이 옵션은 9778b05부터 있었고 OpenRouter 요청은 한 번도 나가지 않았다. 외부 요청은 `redirect: "manual"`과 3xx 명시 처리를 쓴다(`daum-crawler.ts`와 같은 패턴).
- `vi.stubGlobal("fetch", mock)`은 workerd의 init 검증을 건너뛰어 위 오류를 숨긴다. 회귀 테스트는 mock 안에서 실제 `new Request(url, init)`을 생성해 검증을 통과시켜야 한다(`test/anonymous.test.ts` "manual redirect handling").
- `http_error` 버킷은 {400,401,402,404,408,429,502,503} 밖의 모든 status와 fetch throw를 흡수한다. 원인이 안 보이면 provider_request_failed 로그(status·error_code·error_type)를 먼저 확인하라.
- `wrangler tail --format=json`은 커넥션 드롭(리커넥트 5회) 후 exit code 1을 보고도 jsonl에 이벤트를 캡처한 경우가 있다 — exit code만으로 판단하지 말고 파일을 확인하라.
- Unsupported legacy article rows may have foreign-key dependents; migration must not silently delete user-owned records.
- `users.nickname` exists only after `0015_public_profile.sql`: on a database without it, every path that selects `users.nickname` (comments, replies, profile-stats, block list) fails. Apply the migration locally before exercising those routes.
- `validNickname` rejects Unicode `Cc`/`Cf` but must keep ZWJ/ZWNJ (U+200C/U+200D) allowed — rejecting them breaks legitimate Indic/Arabic and emoji names.

## Environment Notes

- Run `npm run typecheck`, `npm test`; local D1 uses `npx wrangler d1 migrations apply prism-api --local`.
- If `node_modules` is damaged by a foreign package manager (a `pnpm` run left `vitest` missing and `@cloudflare/vitest-plugin` unmet), restore with the documented `npm ci` from `package-lock.json`; never edit `package.json`/`package-lock.json` to work around it.
