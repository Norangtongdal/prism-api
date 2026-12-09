---
project: prism-api
created: 2026-10-27
updated: 2026-12-10
---

## DEC-261210-demo-web-align-5c1e — 시연 웹 기준으로 API 계약을 맞춘다

- **Date**: 2026-12-10
- **Status**: Active. Supersedes the numbered-situation generation/validation of `DEC-261207-numbered-situation-96c6`, the 60-second opinion-map cooldown of `DEC-261207-opinion-map-regen-b71c`, the booth-draft/skip rules of `DEC-261206-booth-demo-gap-b046`, and the skeleton/"왜냐하면" draft path of `DEC-261202-feedback-round` where they conflict.

### Context

The user asked to align `prism-app` and `prism-api` with `Norangtongdal/prism-demo-web` (`f02aeac`) for the 2026-12-10 showcase. The resolved scope covers screens, flow, server AI rules/models and operator features; content data and the pipeline prototype are excluded. The demo web was authoritative for conflicting behaviour.

### Decision

- Nicknames are 2–12 code points. `GET /v1/nickname/check` answers availability with up to three free `name+3 digits` suggestions; a 409 on register/profile also carries suggestions. Seed-comment name reservation is not implemented because the demo seed comments are excluded content.
- Anonymous registration accepts the four required consents (`terms`, `privacy`, `age14`, `comments`) and stores the accepted set plus `consentVersion` `2026-12-10-v1`. The field stays optional for old clients.
- Drafts use the demo's five forms (`src/core/draft-forms.ts`). The app picks a random allowed form; `POST /v1/ai/thought-draft` resolves the requested form, returns `{draft, source, form, fallback}`, and falls back to the same form's template on AI failure. The old "저는 … 니다" validator is removed.
- Thought records accept `{mode, answers, draft_initial, draft_final, draft_source, draft_form}`; `mode=skipped` is stored but hidden from activity. The existing `thought_v2` contract stays.
- Comments are 500 characters; more than five by one user in a minute returns 429. `fromDraft`/`draftEdited` are stored.
- Opinion maps follow the demo: 3–5 groups (4 by default), ≥3 comments each, 2–10 character neutral names, one claim sentence, 2–3 reasons, 0–3 genuinely shared intersections, leftovers folded into the largest group. `common_ground` is kept. A map regenerates only when the visible signature (id + edit time, including delete/hide) changes; a 120-second lock bounds duplicate runs and a run that finishes after another change reruns once. The previous result is passed as reference.
- `POST /v1/events` stores bounded normal-app events (`step`, `action`, `value`, optional article) per user and resolved issue.
- Operator APIs add `GET /admin/api/overview`, `POST /admin/api/issues/:id/regenerate-map`, and `GET /admin/api/export?table=participants|comments|thoughts|events|users`. Hide/unhide needs no explicit invalidation because the signature changes.
- Per-task models: `OPENROUTER_DRAFT_MODEL=anthropic/claude-haiku-5.5` with haiku-4.5 fallback; `OPENROUTER_MAP_MODEL=anthropic/claude-sonnet-5.5` with haiku-5.5 → haiku-4.5 fallbacks. Other tasks keep `OPENROUTER_MODEL`. No new secret.
- Migration `0034_demo_align.sql` (0033 belongs to the stashed team-briefing WIP).

### Consequences

- The response shapes are additive; old app builds keep working. Long comments above 500 characters are now rejected.
- A map read may wait for one inline generation; callers that lose the lock serve the last finished map.
- Booth mode keeps its own flow and endpoints (D1: booth unchanged).

### Alternatives

Keeping the old draft and map rules would leave generated text and grouping visibly different from the showcase. Applying the demo's async map-run table was rejected because the API has no `waitUntil` plumbing in the read path.

## DEC-261209-team-briefing-authored-5d1e — 팀 이슈 브리핑은 수정해도 유지하고, 질문·영향·상황 정리·관련 기사는 관리자가 직접 정할 수 있다

- **Date**: 2026-12-09
- **Status**: Active. DEC-261126-team-issue-briefing-comments-8f2c의 (2)를 대체한다.

### Context

> aprism.bdev.io 에서 번경하면 오늘의 질문이나 impact가 사라지는 문제 해결좀

[Fact] 관리 화면 저장(`PUT /admin/api/issues/{id}`)과 브리핑 재생성 버튼이 `team_issues.briefing_data`를 NULL로 비웠다. 다음 AI 실행까지는 질문·영향이 없는 결정적 폴백이 나갔고, 생성이 실패하면 계속 그 상태였다. 생성에 성공해도 `related: []`로 저장해 고정한 원문 기사와 썸네일이 사라졌다.
사용자 답: (1) "이전 브리핑 유지 (추천)", (2) "관리 화면에서 직접 편집", (3) "요약·본문·출처 변경 시만 (추천)".

### Decision

- 저장과 재생성 버튼은 브리핑을 지우지 않는다. 요약·본문·출처 목록(URL·제목·제공자·순서)이 바뀌었을 때만 새 `briefing_stale_token`을 넣고 `team_issue` 백오프를 지운다. 제목·이미지·생각할 점·생각 정리 흐름만 바꾼 저장은 브리핑을 건드리지 않는다.
- AI 단계는 브리핑이 없거나 표시가 붙은 게시 행을 고른다. 읽어 둔 토큰이 그대로일 때만 결과를 쓰고 토큰을 지운다. 생성 도중 다시 수정되면 결과를 버리고 다음 실행에서 새 내용으로 만든다. 실패하면 이전 브리핑이 그대로 나간다.
- 관리자는 `authored_briefing`으로 question, impacts, facts(+fact_titles), related를 직접 정할 수 있다. null인 항목은 AI가 만든다. 값은 공개 응답의 캐시 규칙과 같은 규칙으로 저장할 때 검사하고, 어긋나면 `400 invalid_briefing`과 한국어 `detail`을 돌려준다. related는 이 이슈의 출처이거나 본문이 있는 같은 분야 공개 기사만 받는다.
- 직접 정한 값은 `briefing_authored_json`에 따로 저장한다(관련 기사는 기사 스냅숏으로). AI 단계는 이 열을 쓰지 않는다. 공개 응답은 AI 브리핑(또는 폴백) 위에 이 값을 덮는다. 생각 정리 흐름(DEC-261202-authored-thought-flow)과 같은 방식이다.
- 마이그레이션 `0033_team_briefing_authored.sql`이 두 열을 더한다. 운영 데이터 변경은 필요 없다.

### Consequences

- 수정 직후부터 새 브리핑이 생성될 때까지는 이전 질문·영향이 새 본문과 조금 어긋날 수 있다. [Risk]
- 운영 10049–10051은 `briefing_authored_json`이 NULL이라 배포 뒤에도 똑같이 보인다. 다만 이 행들의 질문·영향·상황 정리·관련 기사는 사람이 넣은 값이라, 요약·본문·출처를 고친 뒤 재생성되면 AI 값으로 바뀌고 관련 기사는 비게 된다. 관리 화면의 "현재 브리핑 불러오기" 후 저장하거나, 승인을 받아 백필 SQL로 직접 편집 값으로 옮겨야 지켜진다. [Risk]
- 배포 순서: 0033 원격 적용 → prism-api 배포 → prism-admin 배포. 적용 전 API 코드는 팀 브리핑 대상 선택에서 `team_briefing_unavailable`을 남기고 0건으로 동작한다.

### Alternatives

수정 즉시 NULL로 비우는 기존 방식은 질문·영향이 사라지는 구간과 영구 손실을 남겨 제외했다. 저장 요청 안에서 바로 재생성하는 방식은 저장 지연과 실패 처리 문제로 제외했다. 표시를 `briefing_data` JSON 안에 두는 방식은 직접 편집 값용 열이 어차피 필요해 열로 통일했다.


## DEC-261207-numbered-situation-96c6 — 30초 상황 정리를 사건·범위·대응 순으로 나눈다

- **Date**: 2026-12-07
- **Status**: Superseded by DEC-261210-demo-web-align-5c1e

### Context

> 브리핑 30초 상황정리도,
> 1
> 2
> 3
> 이런 번호 매긴 정리로 바꿔줘

사용자가 고른 항목은 “세 항목으로 새로 구성 (Recommended)”이다.

> 1 무슨 일이 있었나, 2 어디까지 번졌나, 3 지금 어떤 대응 중인가로 나눠요. API의 생성 형식과 읽기 규칙, 앱(일반 브리핑과 부스)을 같이 바꿔요. 8187은 지금 있는 두 문장을 사실을 더하지 않고 세 항목으로 나눈 뒤 운영 D1에 넣어야 해요. 이 작업은 준비를 마친 뒤 따로 승인받을게요.

### Decision

새 브리핑은 출처가 뒷받침하는 사건, 확산 범위, 현재 대응을 한 문장씩 쓴다. 범위나 대응을 확인할 수 없으면 추측하지 않는다. 소제목은 항목마다 하나씩 받는다. 읽을 때는 저장된 두 항목도 그대로 내보내며 소제목 개수가 맞지 않으면 소제목만 뺀다.

### Consequences

기존 브리핑은 다시 생성하지 않는다. 8187은 11월 26일판의 첫 문장만 나누고 질문과 영향 카드는 그대로 둔다. API 배포 뒤 별도 승인을 받아 해당 행에만 적용하고, 그 뒤 앱을 배포한다.

### Alternatives

두 문단에 번호만 붙이는 대신, 사건과 확산 범위를 따로 읽을 수 있는 세 항목을 택했다.

## DEC-261207-opinion-map-regen-b71c — 의견 지도는 댓글 추가·수정과 1분 간격으로 다시 만든다

- **Date**: 2026-12-07
- **Status**: Superseded by DEC-261210-demo-web-align-5c1e

### Context

[Fact] 사용자가 갱신 조건을 바꾸라고 했고, 문장은 이렇다. "갱신 조건을 바꾸자." "댓글 추가 / 수정되었을경우 + 마지막 갱신에서 1분 이상 지난경우"

[Fact] 기존 규칙은 공개 댓글 수가 20% 또는 5개 이상 늘고 마지막 분석에서 1시간이 지났을 때만 다시 만들었다. 그래서 조금씩 붙는 댓글은 20%·5개에 못 미치면 한 시간이 지나도 반영되지 않았고, 수정만 된 댓글은 조건에 아예 없었다. 의견 지도는 `GET /v1/articles/:id/opinion-map`에서만 만들어지고 cron은 없다.

### Decision

- 캐시된 분석은 분석 입력(공개 댓글 최신 200개, 삭제·관리자 숨김 제외)에 마지막 성공 분석 이후 추가되거나 수정된 댓글이 있고, `now - analyzed_at >= 60`일 때만 다시 만든다. 20%·5개 임계값과 1시간 조건은 없앤다.
- 추가는 현재 입력의 댓글 id가 저장된 분석의 id에 없는 경우다(검증이 모든 입력 id를 정확히 한 번씩 담으므로). 수정은 `edited_at >= analyzed_at`인 경우다. 저장된 결과를 읽을 수 없으면 바뀐 것으로 본다.
- 분석 시각은 입력 스냅샷을 읽기 전에 잡는다. 분석이 도는 동안이나 저장 시각과 같은 초에 들어온 추가·수정도 다음 차례에 반영되므로 트리거를 잃지 않는다.
- 판정은 순수 함수 `shouldRegenerate`(`src/core/opinion-map.ts`)가 맡고, 간격 상수는 `MIN_REGENERATION_INTERVAL_SECONDS = 60`으로 `MIN_PUBLIC_COMMENTS` 옆에 둔다. I/O는 기존처럼 어댑터 `opinionMap`에 둔다.
- 삭제, 관리자 숨김, 차단은 갱신 조건이 아니다. 15개 미만 `insufficient`, 48,000바이트 건너뛰기, 단일 예약·원장, 초안 검증, 읽기 시점 그룹 표시는 그대로 둔다.
- 스키마는 바꾸지 않는다. `edited_at`은 migration `0012`에 이미 있고, 분석 대상 id는 저장된 결과 안에 있다. `public_comment_count`도 계속 기록한다.

### Consequences

- 댓글 한 건만 붙어도 1분 뒤에 다시 만들 수 있어 AI 호출과 비용이 늘어난다. 월 상한(`SUMMARY_MONTHLY_CAP_MICROS`)은 의도적으로 비워 두었으므로 비용을 막아 주는 상한이 없다.
- 모든 AI 작업이 공유하는 단일 예약(`reserved_micros=0`, 120초 리스)에 줄이 늘어난다. 의견 지도 요청이 몰리면 요약·브리핑 대기가 길어질 수 있다.
- 삭제는 갱신을 부르지 않는다. 댓글이 지워진 이슈는 다음 추가·수정이 있을 때까지 예전 분석을 쓴다. 읽기 시점 그룹 규칙은 3개 이상인 `기타` 아닌 그룹이 2개 이상 남아야 하고, 어느 그룹에도 없는 댓글이 있으면 `기타` 그룹과 3개 이상이 필요하다. 삭제나 관리자 숨김으로 그룹이 3개 밑으로 내려가거나 `기타`에 1~2개만 남으면 다음 갱신 전까지 응답이 `unavailable`이 된다.
- 공개 댓글이 200개를 넘는 이슈에서는 삭제로 최신 200개 창에 오래된 댓글이 다시 들어온다. 분석할 때 숨겨져 있던 댓글도 숨김을 풀면 다시 보인다. 두 댓글의 id는 저장된 분석에 없으므로 '추가'로 세어져 60초 뒤 갱신을 부른다.
- 실패한 시도는 1분 타이머를 되돌리지 않는다. `analyzed_at`이 그대로여서 추가나 수정이 대기 중이면 의견 지도 GET마다 AI 호출을 다시 시도하고, backoff는 없다. 부스 앱은 지도가 `ready`가 아니거나 내 댓글이 아직 반영되지 않았으면 3초마다 다시 조회한다(`prism-app` `src/booth/issue.rs:424-439`). 시도는 공유 예약이 비어 있을 때만 실제로 나가고 한 번에 하나만 돈다.

### Alternatives

- 성장률·5개 임계값 유지: 사용자가 고른 조건이 아니다. 작은 변화를 계속 놓친다.
- 1시간 간격 유지: 사용자가 1분으로 바꾸라고 했다.
- 댓글 쓰기 경로에서 즉시 재생성: 요청 경로에 AI 호출을 붙이고, 사용자가 정한 "1분 이상" 조건과 어긋난다.
- 새 열이나 별도 트리거 표: migration이 필요하고 이번 범위를 넘는다.

## DEC-261206-booth-demo-gap-b046 — 부스 시연 초안과 브리핑 생성 규칙

- **Date**: 2026-12-06
- **Status**: Superseded by DEC-261210-demo-web-align-5c1e (draft/skip clauses)

### Context
답만 받던 초안 생성기는 부스에서 어떤 질문을 보여 줬는지 알 수 없었다. 기존 브리핑에는 사실 제목과 관련 기사 선정 이유가 없다.

### Decision
부스 초안은 이슈 제목과 질문·답을 받아 답마다 한 문장씩, ‘저는’으로 시작하는 습니다체 2~3문장(220자 이내)으로 다듬는다. 시연 예시 두 개는 말투만 참고한다. 초안의 temperature만 0.3으로 올린다. 의견 지도는 핵심 주장을 ‘~는 의견이에요’처럼 60자 이내, 이유는 해요체 40자 이내로 요청한다. 새 브리핑에는 각 사실의 제목과 관련 기사별 이유를 요청한다.

### Consequences
답만 보내는 기존 앱도 계속 지원한다. 기존 브리핑은 다시 생성하지 않는다. 의견 지도 검증과 공통점·교차점 구조는 유지한다.

### Alternatives
모델 교체와 건너뛰기 전용 저장소는 채택하지 않았다. 건너뛰기는 행동 이벤트로만 기록한다.

## DEC-261206-yearly-crawl-team-only-426d — 크롤링은 연 1회로 미루고 시연용 공개 목록은 팀 이슈만 보여 준다

- **Date**: 2026-12-06
- **Status**: Active

### Context

[Fact] 사용자가 뉴스 기사 크롤링을 당분간 멈추라고 요청했고, 멈추는 방법으로 "크롤 주기를 1년에 한 번으로"를 골랐다. 운영 크롤링은 Cloudflare Worker `prism-api`의 cron `0 * * * *`에서만 돈다. 같은 실행에 본문 보존 기간 prune, 세션 prune, 클러스터링, AI 단계가 묶여 있어 함께 연 1회가 된다는 점도 받아들였다.

[Fact] 시연에서는 aprism.bdev.io에서 작성한 팀 기사만 보이면 된다. 상세 화면은 기존 링크와 QR 코드로 계속 열려야 하고, prism-admin의 수집 이슈 화면도 그대로 동작해야 한다.

### Decision

- 수집 cron을 `0 0 6 12 *`(UTC, 다음 실행 2027-12-06)로 바꾼다. AI 전용 cron `10-50/10 * * * *`은 그대로 둔다. 게시 팀 이슈는 6시간 창에서 예외라 팀 브리핑은 계속 생성된다.
- `PUBLIC_TEAM_ONLY`(비밀 아님, `wrangler.jsonc` vars) 값이 `"1"`이면 공개 탐색 목록만 팀 콘텐츠로 좁힌다. 대상은 `/v1/home`, `/v1/issues`, `/v1/articles` 목록, `/v1/articles/{id}/perspectives`다. 게시된 팀 이슈와 그 출처 기사만 남기고 offset 페이지는 보이는 목록 기준으로 계산한다.
- `/v1/issues/{id}`, `/v1/articles/{id}` 상세, `/v1/me/*` 기록, `/admin/api/*`는 바꾸지 않는다. 그래서 예전 링크·QR 코드와 수집 이슈 검수는 그대로 동작한다.
- 값이 없거나 `"1"`이 아니면 기존 크롤 포함 피드로 돌아간다. 되돌릴 때는 var를 지우고 다시 배포한다.

### Consequences

- 크롤링·클러스터링·prune이 1년에 한 번만 돌아 새 기사와 새 크롤 이슈는 생기지 않는다. 기존 데이터는 그대로 남는다.
- 팀 전용 모드에서는 홈의 새 이슈 배지도 팀 이슈만 센다.
- Vitest는 `wrangler.jsonc` vars를 읽으므로 `vitest.config.ts`에서 `PUBLIC_TEAM_ONLY`를 빈 값으로 덮어 기존 테스트의 크롤 포함 계약을 유지한다. 팀 전용 테스트는 요청마다 `"1"`을 넣는다.
- 미커밋 `LATEST_APP_VERSION` 0.4.0 변경은 별도 `chore` 커밋으로 먼저 넣어, 뒤의 배포가 0.3.11로 되돌아가지 않게 했다.
- 배포와 cron 변경 반영은 사용자 승인 뒤에 한다.

### Alternatives

- 크롤러 코드 제거: 되돌리기 어렵고 요청 범위를 넘는다.
- cron을 빈 배열로 비활성화: AI 단계와 prune까지 함께 멈춘다. 사용자가 고른 "1년에 한 번"과 다르다.
- 상세 라우트까지 팀 콘텐츠로 제한: 기존 링크와 QR 코드가 깨진다. 사용자가 "목록에서만 숨김"을 골랐다.

## DEC-261202-feedback-round — 부스 피드백 반영: 분야 축소, 작성 흐름, 자기 언어 초안, 공통 동의점

- **Date**: 2026-12-02
- **Status**: Superseded by DEC-261210-demo-web-align-5c1e where the skeleton/"왜냐하면" draft path conflicts

### Context

[Fact] 사용자가 부스 피드백 정리본을 수정 요청으로 전달했고, 범위로 "1 문구·디자인, 2 질문 품질, 3 자기 언어 초안, 5 의견 지도 공통점"을 골랐다. 분야는 "교육, 사회, 과학·기술만 노출하고 api에서 수집하는 것도 그렇게"로 정했다. 2·3번은 "일반 앱만" 적용한다.

### Decision

- **DEC-261202-active-categories**: `ACTIVE_CATEGORIES = 사회, 과학·기술, 교육`.
  - 크롤러는 Daum `/society`, `/tech`만 수집하고, 교육은 미매핑으로 남긴다.
  - `/v1/categories`와 홈 피드는 활성 분야만 보여 준다. 전체 8분야는 저장된 행 검증용으로만 유지한다.
- **DEC-261202-authored-thought-flow**: 팀 이슈에 선택 항목 `thought_flow`를 둔다(migration `0030_team_thought_flow.sql`).
  - 흐름이 있으면 `briefing.thought_start`를 그 1단계로 바꾸고, `/v1/ai/thought-next`가 AI 없이 응답한다(`source: "authored"`).
  - 흐름이 없으면 AI가 만든다. 이때 부스 A~E 예시를 지시문에 넣고 품질 규칙을 적용한다. 질문은 60자 이내이고 `까요?/나요?/가요?`로 끝나야 하며, 유도어·예약 칩·키워드 겹침·이전 선택 반복을 금지한다. 규칙에 걸리면 1회 재생성하고, 또 실패하면 기본 질문을 쓴다.
  - 기본 3단계 질문은 2단계 기본값과 겹치지 않게 바꿨다.
- **DEC-261202-own-words-draft**: `POST /v1/ai/thought-why`는 질문 1개와 힌트 단어 3개를 돌려준다. 힌트는 문장이 아니어야 한다.
  - `POST /v1/ai/thought-polish`는 맞춤법과 연결만 고친다. 사용자 단어가 70% 이상 남지 않거나 길이가 늘면 원문을 돌려준다(`changed: false`).
- **DEC-261202-common-ground**: 의견 지도 분석에 `common_ground`(최대 2개)를 추가한다.
  - 근거 댓글 id가 실제로 있고 두 묶음 이상에 걸칠 때만 남긴다. 응답에서는 지금 보이는 댓글 기준으로 근거 수와 묶음 수를 다시 센다.

### Consequences

- 원격 적용에는 migration 0030 적용과 Worker 배포가 필요하며, 각각 별도 승인 대상이다.
- 이미 저장된 의견 지도 분석에는 공통 동의점이 없다. 댓글이 늘어 다시 분석될 때 생긴다.
- 정치·경제·국제·문화 이슈는 홈에서 사라지지만 상세 링크로는 계속 열 수 있다.

### Alternatives

- 질문 흐름을 관리자 폼의 중첩 필드로 받는 안은 범위가 커서 보류했다. 이번에는 JSON 편집기, 예시 불러오기, 실시간 검증으로 대신했다.

## DEC-261202-booth-mode — 부스 모드는 설문 저장과 행동 기록만 새 라우트로 받는다

- **Date**: 2026-12-02
- **Status**: Active

### Context

[Fact] 사용자가 배포된 부스 데모(`prism-booth.prism-beta.workers.dev`)를 prism-app의 부스 모드로 옮기기로 했다. 사용자 결정: "계약 형태를 맞출 필요는 없고", 설문·선물 저장은 "prism-api에 새 엔드포인트", 이후 "선물/이벤트는 구현 X / 이벤트: 로깅만".

### Decision

- 부스 데모의 `/api/*` 계약은 따르지 않는다. 닉네임·익명 세션·이슈·댓글·의견 지도·v2 생각 기록은 기존 라우트를 그대로 쓴다.
- 새 라우트는 `GET /v1/booth/{issueId}/me`, `POST /v1/booth/{issueId}/survey`, `POST /v1/booth/{issueId}/events`뿐이다. 설문 문항 문구는 앱이 가지고, 서버는 키·값 형태와 길이만 제한한다.
- 선물 지급 라우트·테이블은 만들지 않는다. 행동 이벤트는 기록(INSERT)만 하고 공개 API로 읽지 않는다.
- Migration `0029_booth_mode.sql`은 로컬 D1에서만 검증했다. 원격 적용과 Worker 배포는 별도 승인 대상이다.

### Consequences

설문 응답과 이벤트는 사용자·이슈별 비공개 연구 데이터다. 보관 기간과 파기 절차는 부스 동의 문구의 빈칸처럼 아직 정해지지 않았다(Gap).

### Alternatives

부스 데모 API를 그대로 옮기는 안은 사용자가 계약을 맞출 필요가 없다고 해 제외했다. 선물 1회 지급 라우트는 처음 구현했다가 사용자 결정으로 제거했다.

## DEC-261128-remove-applies-to-1896 — 이슈 브리핑에서 적용 대상 문장을 제거한다

- **Date**: 2026-11-28
- **Status**: Active

### Context

[Fact] 사용자가 브리핑의 `applies_to` 생성·조회·UI를 제거하기로 결정했다. 기존 `briefing_data` 캐시는 원격 데이터 변경 없이 호환해야 한다.

### Decision

생성 스키마와 검증, 캐시 쓰기, 공개 응답에서 `applies_to`를 제거한다. 과거 캐시에 해당 키가 있어도 읽기를 거부하지 않고 출력에서는 제외한다. 영향 필드와 다른 브리핑 필드는 유지한다.

### Consequences

기존 D1 행은 수정하지 않아도 되고 새 API 응답에는 해당 키가 포함되지 않는다.

### Alternatives

해당 없음.


## DEC-261126-team-issue-briefing-comments-8f2c — 팀 이슈도 AI 브리핑을 생성하고 댓글을 받는다 (DEC-261123 개정)

- **Date**: 2026-11-26
- **Status**: Active. Amends DEC-261123-admin-team-issues-c159. (2)의 무효화 규칙은 DEC-261209-team-briefing-authored-5d1e로 대체됨.

### Context
[Fact] DEC-261123은 팀 이슈를 `team_issues`/`team_issue_sources`에 분리 저장하고 공개 응답에는 결정적 브리핑(body/thought_chips)만 투영했다. 요약기는 `issue_generation_issues`/`archived_issues`의 `briefing_data IS NULL`만 스캔해 팀 이슈는 AI 브리핑 대상이 아니었다(`src/adapters/summaries.ts:124,131`).
[Fact] 사용자 요구 원문: "한도를 200 으로 올리고, 댓글을 달수있도록 해야함 / 2. 팀 이슈에도 AI 브리핑을 생성하도록 기능을 추가해야함". 이번 라운드에서 한도 변경은 별도 확인으로 분리되었고, 사용자는 2026-11-26에 "지금처럼 무제한 유지"로 재확인했다(DEC-261119-no-monthly-cap-7d3b).
[Fact] 공개 팀 이슈 8187(사회, 8개 출처, 본문 1,709자)이 운영에 존재한다. `GET /v1/issues/8187/comments`는 200 `{"items":[]}`를 반환했고, `isPublicIssue`는 게시된 `team_issues`를 포함한다(`src/adapters/issues.ts:232-240`).

### Decision
(1) 게시된 팀 이슈는 크롤러 이슈와 같은 AI 브리핑 경로를 재사용한다: 동일 프롬프트/스키마, 로컬 검증, OpenRouter 어댑터, UTC 월 예약 원장, `summary_backoff`(kind `team_issue`). 프롬프트 입력은 관리자가 쓴 summary·body와 출처 기사 제목/제공자이며, `source_ref`는 팀 이슈 출처의 `article_id`다. 실행당 최대 2건, 게시된 이슈만 대상으로 한다. (2) 생성 결과는 `team_issues.briefing_data`/`briefing_model`에 저장하고, `PUT /admin/api/issues/{id}`가 내용을 교체하면 두 컬럼을 비워 다음 실행에서 재생성한다. `POST /admin/api/issues/{id}/regenerate-briefing`도 같은 초기화를 제공한다. (3) 공개 투영은 현재 출처 `article_id` 집합과 빈 related 후보 집합에 대해 캐시가 검증될 때만 AI 브리핑을 쓰고, 아니면 기존 결정적 브리핑으로 폴백한다. `summary`, `body`, `thought_chips`, `kind:"team"`, `ai_generated:false`는 그대로 둔다. (4) 팀 이슈 댓글은 기존 라우트를 그대로 쓴다: `GET`/`POST /v1/issues/{id}/comments`와 `/v1/articles/{article_id}/comments`. 초안 팀 이슈는 404다. (5) 팀 브리핑은 DEC-261126의 6시간 신규 창에서 예외로 둔다. 관리자 생성 이슈는 수가 적고 실행당 2건 상한·백오프로 소진 속도가 제한되며, 6시간 창의 목적은 크롤 아카이브 백로그 소진 방지이기 때문이다.

### Consequences
[Fact] 마이그레이션 `0027_team_issue_briefing.sql`이 `team_issues`에 `briefing_data`, `briefing_model`을 추가한다. 적용 전에는 스케줄 단계가 `team_briefing_unavailable` 로그를 남기고 대상 0건으로 동작한다. [Risk] 실행당 외부 fetch가 AI 전용 18→20, 시간당 수집 44→46으로 늘어 50 한도 여유가 4로 줄었다. [Risk] 팀 이슈 캐시는 출처 기사 본문을 쓰지 않으므로(관리자 summary·body·출처 제목만) 크롤러 브리핑보다 근거가 얕을 수 있다. [Risk] 앱은 팀 이슈를 별도 kind로 구분하지 않고 기존 댓글 화면을 쓰므로, 앱이 기사 경로(`/v1/articles/{id}/comments`)로 댓글을 쓰면 `issueIdForArticle`의 첫 매칭 규칙상 같은 기사를 공유하는 크롤 이슈로 귀속될 수 있다. 운영 8187의 출처는 공개 크롤 이슈와 겹치지 않아 현재는 팀 이슈로 해석된다. 앱 수정은 이 저장소 범위 밖이다.

### Alternatives
별도 AI 스택(전용 프롬프트·전용 원장)은 중복과 비용 추적 분리를 만들어 제외했다. 팀 이슈를 크롤 generation 테이블로 옮기는 방안은 DEC-261123의 분리 결정을 뒤집고 크론 교체/보관 의미를 깨뜨려 제외했다. 댓글을 새 라우트로 분리하는 방안은 기존 `GET`/`POST /v1/issues/{id}/comments`가 이미 팀 이슈를 해석하므로 제외했다.

## DEC-261126-ai-scope-caps-27e4 — AI cron 후속: 재작성 상한 4/4, 이슈 단위 신규 제한, 승인된 배포

- **Date**: 2026-11-26
- **Status**: Active

### Context
[Fact] `42d35b0` 검토에서 두 가지가 남았다. 재작성은 시간당 12건(2건 × 6회)으로 유입 15건에 못 미쳐 커버리지가 약 80%였고, 이슈 브리핑·변경 내용은 창 제한 대상이 아니라 AI cron이 아카이브 백로그를 6배 속도로 소진했다.
[Fact] 사용자는 재작성 상한을 "4건으로 올리기", 이슈는 "최근 이슈로 제한", 진행 범위는 "push + develop 통합 + 배포"로 선택했다.

### Decision
(1) `MAX_REWRITES_PER_RUN`을 4로 올리고, 재작성은 저장된 보고서를 먼저 요구하므로 `MAX_REPORTS_PER_RUN`도 4로 올린다(시간당 보고서·재작성 각 24건 > 유입 15건). 실행당 외부 fetch는 AI 전용 18건, 시간당 수집 44건(크롤 26 + 요약·브리핑 8 + 재작성 8 + 변경 내용 2)으로 50 한도 안이다. (2) 이슈 단위 AI 단계(브리핑·변경 내용)에도 `ISSUE_AI_RECENCY_WINDOW_SECONDS`(6시간) 창을 적용해 "신규" 규칙을 이슈까지 확장한다. 기준은 이슈 최신 구성 기사의 `body_fetched_at`이며, `issue_generation_issues.updated_at`은 시간당 재구축마다 다시 쓰여 무변경 재구축도 최신처럼 보이므로 쓰지 않는다. (3) 승인 범위(피처 브랜치 push, develop ff 통합·재검증·push, `npx wrangler deploy`)만 실행하고, 원격 D1 쓰기·마이그레이션·시크릿 변경은 하지 않는다.

### Consequences
시간당 재작성 24건으로 커버리지가 유입을 따라잡는다. 시간당 수집 실행의 여유는 50 중 6건으로 줄어, 추가 AI 호출을 넣으려면 다른 단계를 줄여야 한다. 6시간 창 밖의 아카이브 이슈는 브리핑·변경 내용을 생성하지 않는다. 배포 후 `scheduled_run_summaries`에서 `kind:"ai"` 행과 요약·재작성 증가를 관측해야 한다.

### Alternatives
재작성만 4로 올리고 보고서를 2로 두면 보고서 단계가 병목(12건/시간)이 되어 효과가 없어 기각했다. 이슈 `updated_at` 기준 창은 무변경 재구축까지 최신으로 판정해 백로그를 계속 소진하므로 기각했다.

## DEC-261126-ai-only-cron-0d3d — AI 전용 cron과 6시간 수집 창으로 신규 기사만 AI 처리한다

- **Date**: 2026-11-26
- **Status**: Active

### Context
[Fact] 운영 D1 관측(2026-11-26): 시간당 cron은 기사 약 15건을 저장하지만 실행당 AI 상한이 요약 4·보고서 2·재작성 2라 요약은 약 27%, 재작성은 약 13%만 생성됐다. 대상 선택이 최신순이라 누락된 기사는 이후 실행에서도 선택되지 않은 채 앱에 노출됐다.
[Fact] 사용자는 "AI 전용 cron 추가"와 "신규 기사만 처리"(기존 약 1,400건 백로그 백필 없음)를 선택했다. 배포와 원격 D1 변경은 이 작업 범위가 아니다.

### Decision
(1) `0 * * * *` 시간당 실행은 수집·클러스터링·AI 단계를 그대로 유지하고, AI 단계만 실행하는 `10-50/10 * * * *` cron을 추가한다. 분을 10~50으로 둔 이유는 `reserveSummaryBudget`이 월 행당 하나의 활성 예약만 허용하므로 정각 동시 실행이 모든 단계에서 `budget_cap`으로 끝나기 때문이다. (2) AI 전용 실행 지표는 기존 `scheduled_run` 형태를 유지하고 `kind:"ai"`를 추가한다(시간당 실행은 `kind:"ingest"`). 관리자 대시보드의 `last_scheduled_run`은 ingest 행만 읽어 기존 계약을 보존한다. (3) 기사 단위 AI 대상(기사 요약·재작성 보고서·재작성)은 `body_fetched_at` 6시간 창(`ARTICLE_AI_RECENCY_WINDOW_SECONDS`) 안으로 제한한다. 6시간은 시간당 유입 15건 기준 약 90건이며, 추가 실행 처리량(요약 24/시간·보고서 12/시간·재작성 12/시간)이 유입을 넘어도 기존 백로그로 번지지 않는 범위다. (4) 실행당 상한과 예산 원장 의미는 바꾸지 않는다.

### Consequences
AI 전용 실행 1회는 외부 fetch 14건(요약·브리핑 8 + 재작성 4 + 변경 내용 2)으로, 문서화된 시간당 실행 38건보다 작다. 시간당 AI 호출은 요약 24·보고서 12·재작성 12가 되고 비용은 처리량에 비례해 늘어난다. 6시간 창 밖의 기존 백로그는 계속 AI 산출물 없이 남는다. 창이 6시간이므로 백오프 쿨다운(24시간) 이후 재시도는 기사 단위 단계에서 사실상 발생하지 않는다. AI 전용 실행이 10분을 넘겨 다음 실행과 겹치면 후행 실행의 예약이 실패해 그 대상은 해당 실행에서 건너뛰고, 대상이 창 안에 남아 있으면 다음 실행이 다시 선택한다.

### Alternatives
시간당 실행의 상한만 올리는 방법은 한 invocation의 subrequest 예산(50)을 함께 키워야 해 기각했다. 정각을 포함한 10분 주기(`*/10`)는 시간당 수집 실행과 예약이 충돌해 기각했다.

## DEC-261124-thought-v2-edit-a1b3 — v2 생각 기록은 전용 payload로만 수정한다

- **Date**: 2026-11-24
- **Status**: Active

### Context
[Fact] prism-app은 저장된 생각 기록에 레거시 활동 편집기를 사용하면 v2 전체 답변 데이터가 지워지는 문제를 확인했다.
[Fact] 사용자는 "v2 전용 편집기로 대체"를 선택했고, v1 기록은 기존 편집 동작을 유지하기로 했다.

### Decision
v2 기록의 편집은 create와 동일한 전체 `thought_v2` payload를 받아 기존 validator로 검증한 뒤 교체한다. v2 기록에 레거시 편집 payload가 오면 400으로 거부해 데이터 유실이나 body/JSON 불일치를 막는다. v1 기록은 기존 업데이트 경로를 계속 사용한다.

### Consequences
앱의 v2 편집기는 `PATCH /v1/me/thoughts/{id}`에 `issue_id`와 전체 `thought_v2:{answers,draft}`를 보내야 한다. 레거시 앱은 v1 기록에 한해 기존처럼 편집할 수 있다.

### Alternatives
레거시 update가 v2 JSON을 그대로 두고 `body`만 바꾸면 편집 초안과 저장된 v2 draft가 달라진다. v2 JSON을 비우는 현재 경로는 답변 데이터가 손실되므로 v2 기록에서는 거부한다.

## DEC-261124-thought-flow-v2-084b — 생각 정리 v2는 프리컴퓨트 시작점과 답변 기반 AI 후속 단계를 사용한다

- **Date**: 2026-11-24
- **Status**: Active

### Context
[Fact] Figma의 생각 정리 화면은 브리핑 직후 쟁점 선택, 답변 기반 후속 질문 2단계, 답변만으로 만든 편집 가능한 초안으로 이어진다.
[Fact] 사용자는 1단계 질문·선택지를 브리핑 생성 시 미리 만들고 2·3단계는 실시간 생성하기로 했다. 초안은 사용자 답변만 사용하며, 실패 시 답변을 이어 붙인 초안을 제공한다.
[Fact] 기존 앱은 `/v1/me/thoughts`의 레거시 q1/q2/q3 필드를 사용하며, 구버전 앱 호환이 필요하다.

### Decision
브리핑에 `thought_start`를 추가하고 과거 캐시는 이 필드를 `null`로 읽는다. 인증된 `/v1/ai/thought-next`와 `/v1/ai/thought-draft`를 제공하며 기존 월 예산 원장과 OpenRouter 오류 정산·검증 패턴을 재사용한다. AI 실패는 결정적 로컬 fallback으로 처리한다. 전체 답변과 편집 초안은 migration `0026_thought_flow_v2.sql`의 private `thought_v2_json`에 저장하고 기존 thoughts payload/응답 필드는 유지한다.

### Consequences
새 앱은 단계마다 AI 호출이 가능하고, 1회 완주 시 step 2·3 질문과 최종 초안 요청이 발생한다. 각 요청은 기존 월별 예산으로 제한하고 요청별 비용 상한은 $0.04로 둔다. prism-app UI와 원격 migration/deploy는 이 작업에 포함하지 않는다.

### Alternatives
모든 답변을 기존 q1/q2/q3에 재해석하면 단계별 키워드·단서 및 전체 편집 초안을 보존할 수 없어 JSON 컬럼을 추가했다. 전체 흐름을 실시간 생성하면 1단계 대기와 반복 비용이 늘어나므로 첫 단계만 briefing 생성 시 준비한다.

## DEC-261124-briefing-screen-fields-6b2a — 브리핑 화면용 구조 필드를 기존 계약에 추가한다

- **Date**: 2026-11-24
- **Status**: Active
- 신규 `facts` 개수만 Superseded by DEC-261207-numbered-situation-96c6.

### Context
[Fact] 브리핑 화면 시안은 오늘의 질문, 사실 2개, 상황별 영향 카드, 20대 대한민국 국민 기준 적용 설명을 요구한다.
[Fact] 기존 앱 버전은 `body`, `unconfirmed`, `perspectives`, `concerns`, `related`를 사용한다.
[Fact] 사용자는 기존 사진/본문/확인 안 된 내용/입장별 관점을 화면에서 빼고 시안 순서로 구성하며, 상황 chip은 이슈별 3–4개를 AI가 만들고, 적용 안내는 대한민국 20대 기준, 기존 브리핑은 카테고리별 최신 20개 재생성을 선택했다. 재생성은 별도 승인 후 수행한다.

### Decision
신규 AI briefing output에 `question`, `facts`, `impacts`, `applies_to`를 strict schema/validator로 추가한다. 모든 자연어 필드는 근거 자료에 기반하고 해요체로 작성한다. facts는 정확히 2개, impacts는 이슈별 중복 없는 상황 3–4개와 각 change/worry/unknown 한 문장으로 제한한다. 적용 범위가 자료에 없으면 미정이라고 설명한다. 기존 생성 fields와 public serialization은 유지한다. 과거 cache는 새 fields가 없어도 읽고 새 fields를 null로 제공한다.

### Consequences
새 캐시는 앱에서 사용할 4개 필드를 포함하고, 구버전 앱은 현재 fields를 계속 읽는다. 추가 output tokens에 따라 briefing 단가가 상승할 수 있다. 기존 캐시 재생성은 별도 승인이 있기 전까지 하지 않는다.

### Alternatives
기존 `body`/`perspectives`를 새 화면 필드에 재해석하지 않는다. cache parse 시 새 fields를 필수로 하지 않아 기존 캐시가 숨겨지는 것을 방지한다.

## DEC-261124-nickname-claims-e2e-91b4 — 새 닉네임은 중복을 막고 로컬 E2E AI는 mock 처리한다

- **Date**: 2026-11-24
- **Status**: Active

### Context
[Fact] MVP 명세 1-3은 가입 시 중복 닉네임을 거부하고, 8-6은 작성 시점의 닉네임을 댓글에 유지하도록 요구한다.
[Fact] 사용자는 기존 중복 닉네임을 유지하고 이후 가입/변경부터 중복을 거부하기로 결정했다.
[Fact] E2E 실행에 실제 OpenRouter 키 없이 deterministic AI 응답과 로컬 D1 fixture가 필요하다.

### Decision
Nickname key는 `trim + NFC`로 정규화하고 case-sensitive 비교를 사용한다. 기존 user 행은 nickname claim table에 backfill하지 않아 기존 중복 소유자를 잠그지 않는다. 새로운 변경은 unique `nickname_claims` table을 통해 직렬화하고, 기존 사용자들의 nickname 값과 충돌하는지 검사한다. 댓글은 작성 시 nickname snapshot을 저장하며 기존 comment는 migration 시 현재 닉네임으로 채운다. OpenRouter base URL override는 `E2E_MODE=1`이며 HTTP loopback host일 때만 허용한다.

### Consequences
Migration `0025_nickname_claims.sql`은 기존 duplicate nickname 데이터를 unique index에 넣지 않는다. legacy 중복 계정은 자신의 현재 닉네임을 다시 제출할 수 있고, 새 계정/변경은 기존 이름과 충돌하면 `409 nickname_taken`을 받는다. E2E mock 및 seed는 별도 Wrangler-local D1 config에서만 동작한다.

### Alternatives
전체 `users.nickname` unique index는 기존 중복 행과 충돌하고 legacy 계정을 차단하므로 사용하지 않는다. 무제한 mock URL은 production endpoint 변경 위험이 있어 loopback allowlist로 제한한다.

> Supersedes API-side application of prism-app DEC-019's duplicate-allowed policy; does not edit prism-app DEC-019.

## DEC-261123-admin-extended-issues-7ac2 — 단일 ADMIN 토큰으로 확장 운영 API를 제공한다

- **Date**: 2026-11-23
- **Status**: Active

### Context
[Fact] 사용자는 관리자 기능으로 "대시보드, 신고 처리, 사용자 관리, 크롤링 이슈 관리, 팀 이슈 게시 관리, 공지사항 관리, 관리 작업 기록"을 선택했다.
[Fact] 작업자 기록은 "무조건 \"ADMIN\" 으로 기록"한다. 운영자 계정은 추가하지 않는다.
[Fact] 공지 방식은 "API 공지로 전환 + 앱 연동 (Recommended)"이며 기존 prism-app DEC-021 정적 목록을 대체한다. 앱 호출·화면 연동은 별도 세션에서 수행한다.
[Fact] prism-app 0.3.0은 알려지지 않은 `403` 오류 코드를 일반 실패 문구로 표시하며 신규 응답 JSON 필드는 기존 serde 모델이 무시한다. API의 새 공개 필드는 additive로 유지한다.

### Decision
기존 `ADMIN_TOKEN` Bearer 인증 아래 `/admin/api` JSON 계약을 확장한다. 오늘 지표는 Asia/Seoul 자정 경계, AI 비용은 기존 UTC 월 `summary_budget` 원장을 사용한다. 스케줄 실행 결과는 최근 100건으로 제한해 저장하며, 저장 실패는 크론 결과에 영향을 주지 않는다. 신고는 `processed|rejected`와 고정 actor `ADMIN`으로 종결한다. 정지된 계정의 UGC 쓰기는 `403 user_suspended`로 거부한다. 크롤 이슈 숨김·pin 메타데이터는 stable `issue_id`로 별도 보관하고 pin은 최대 3개, position 순서로 노출한다. 브리핑 재생성은 briefing cache를 지우고 기존 hourly summary 경로의 해당 backoff 행을 삭제한다. 새 팀 이슈는 비공개 draft가 기본이며 기존 행은 게시 상태로 마이그레이션한다. 공지사항은 API에서 공개 게시물만 newest-first로 반환한다. 모든 관리 작업 기록은 append-only이고 actor는 항상 `ADMIN`이다.

### Consequences
새 원격 migration `0024_admin_extended.sql` 적용이 필요하며, 사용자 승인에 따라 2026-11-23 원격 D1에 적용하고 Worker version `a7838857-9478-4b5e-96fa-f7490216a9e7`을 배포했다. 앱은 이번 prism-api 작업에서 변경하지 않는다. 새 공지 API를 앱에서 가져오고 렌더링하려면 별도 prism-app 변경과 릴리스가 필요하다.

### Alternatives
운영자별 계정·actor, 크롤 이슈 자체의 정체성/생성 의미 변경, UI를 prism-api에 포함하는 방식은 사용자가 정한 scope와 맞지 않아 제외한다. 재생성 전용 AI 실행 경로는 새 비용/백오프 정책을 만들므로 기존 hourly 경로 재사용을 선택했다.

## DEC-261123-admin-team-issues-c159 — 관리자 API와 영구 팀 이슈 저장소를 분리한다

- **Date**: 2026-11-23
- **Status**: Active. Amended by DEC-261126-team-issue-briefing-comments-8f2c (team issues now receive AI briefings and public comments).

### Context
[Fact] 크롤 이슈는 시간 세대 교체와 archive 생명주기를 따르며, 댓글 공개 목록과 Opinion Map은 별도 조회 경로를 사용한다. 별도 관리 UI는 `prism-admin` Worker(`aprism.bdev.io`)에서 만들며 Service Binding으로 API를 호출하기로 했다.
[Fact] 기존 앱은 `/v1/issues`, `/v1/issues/:id`, `/v1/home`에서 기존 `Issue`/`HomeIssue` 필드를 소비한다.
[Fact] 사용자는 이미지 attribution을 앱이 아닌 API에만 두기로 선택했다: "API에만 두기". 현재 앱은 이 필드를 표시하지 않는다.

### Decision
팀 이슈는 `team_issues`와 `team_issue_sources`에 영구 저장하고 기존 공개 응답에 additive 방식으로 투영한다. 크롤 generation/archive에서는 분리하며 크롤 이슈 ID 할당 시 팀 이슈 ID를 예약한다. 관리자 JSON API는 Worker secret `ADMIN_TOKEN`의 Bearer 값을 constant-time 비교한다. secret 미설정 시 관리자 경로는 404로 비활성화한다. 댓글 숨김은 복구 가능한 `admin_hidden_at`을 사용하고 공개 댓글 목록·답글·카운트·Opinion Map에서 제외한다. prism-api는 관리자 HTML을 제공하지 않고 CORS 허용 목록을 변경하지 않는다. 이미지 attribution은 API 데이터에 보존·반환하되 prism-app에서는 표시하지 않는다.

### Consequences
새 마이그레이션 적용, Worker secret 설정, 배포가 필요하다. 팀 이슈 본문·출처·이미지 attribution·생각 칩은 기존 이슈 응답에 추가 필드와 Briefing body로 제공된다. source 기사에는 공개 API의 기존 Article 필드도 유지한다.

### Alternatives
크롤 generation/archive 테이블에 팀 이슈를 섞는 방법은 크론 교체/보관 의미를 변경하므로 선택하지 않았다. 관리자 HTML을 prism-api에 함께 제공하는 방법은 별도 `prism-admin` Worker로 분리하라는 사용자 결정을 따르지 않으므로 제외했다.

## DEC-261123-daum-research-window-a695 — 연구 허가 기간에 한해 Daum 기사 robots 제한을 우회한다

- **Date**: 2026-11-23
- **Status**: Active

### Context
[Fact] 2026-11-23 관측에서 `v.daum.net/robots.txt`는 `User-agent: *` / `Disallow: /`로 끝나며 명시적 AI 봇 금지도 포함한다. `news.daum.net/robots.txt`는 404이고 섹션 목록은 계속 200으로 응답했다.
[Assumption] 사용자는 연구 목적 크롤링 허가를 12월 31일까지 받았다고 보고했다. 허가 문서는 확인되지 않았다. "12.31까지"는 KST 2026-12-31 23:59:59까지(그 시각은 제외)로 해석한다.

### Decision
유효 기간 안에만, `v.daum.net`의 기존 `/v/\d+` 기사 경로를 대상으로 기사 호스트의 robots disallow를 예외 허용한다. 권한 로그를 남기며 식별 가능한 정직한 User-Agent를 유지한다. 기간 만료 후 robots 제한을 자동으로 그대로 적용한다. 목록 호스트의 robots 판정, robots 조회 실패 시 fail-closed, 요청·응답·시간 예산, 본문 비공개 및 30일 보존은 변경하지 않는다.

### Consequences
이 예외는 사용자 보고 허가에 근거한 `[Assumption]`이며 검증된 법적 허가로 취급하지 않는다. 2026-12-31 23:59:59 KST부터 별도 설정이나 배포 없이 우회가 중단된다.

### Alternatives
robots 제한을 계속 준수해 크롤을 중지하는 방안은 보고된 연구 허가 기간의 수집 목적을 충족하지 못하므로 선택하지 않았다. UA 위장이나 전역 robots 비활성화는 제외했다.

## DEC-261119-no-monthly-cap-7d3b — 운영은 월 AI 예산 상한 없이 실행한다 (사용자 결정, 원 DEC-007 상한 대체)

- **Date**: 2026-11-19
- **Status**: Active. Amends the monthly-cap assumption of the summary and change-note ledger. The original $20/month cap (DEC-002/DEC-004 direction, DEC-007 ledger) is NOT in force in production.

### Context
[Fact] `SUMMARY_MONTHLY_CAP_MICROS`는 `wrangler.jsonc`와 운영 secret 목록(`OPENROUTER_API_KEY`만 존재)에 설정되어 있지 않다. `configuredCapMicros`는 미설정을 무제한으로 취급한다(`src/adapters/summaries.ts`).
[Fact] D1 `summary_budget` 관측값(2026-11-19 확인): 2026-11 `spent_micros` = 118589014(약 $118.59), 2026-10 `spent_micros` = 20000000(약 $20.00).
[Fact] 설정 시 $20 상한은 11월 나머지 기간의 요약과 변경 내용 생성을 즉시 멈춘다.

### Decision
사용자 답변 원문(2026-11-19): "ㄱㅊ 그대로놔둬". `SUMMARY_MONTHLY_CAP_MICROS`는 미설정으로 둔다. 운영 환경은 변경하지 않는다.
[Fact] 2026-11-26 사용자가 무제한 유지 여부를 다시 확인했고, 답변 원문은 "지금처럼 무제한 유지"다. 상한 변경은 하지 않는다.

### [Risk]
- [Risk] 상한이 없으므로 요약·기사 재작성·변경 내용·이슈 브리핑의 월 비용이 제한되지 않는다. 11월 누적은 이미 $118.59로 $20 목표를 넘었다. 비용 상승은 사용자가 수용했다.
- [Risk] `summary-budget-cap.patch`(prism-api 루트, 추적되지 않음, 미적용)는 상한 구현 초안이다. 이번 결정으로 적용하지 않는다. 적용하려면 새 사용자 결정이 필요하다.
- [Risk] 예산 초과를 막는 장치가 없으므로, 월별 원장(`summary_budget`)을 주기적으로 관측해야 한다.

### Consequences
- 변경 내용(DEC-261119-article-image-change-note-6a4e §Change note)과 요약은 같은 원장을 쓰며, 둘 다 상한 없이 실행된다.
- 상한을 되돌리려면 `SUMMARY_MONTHLY_CAP_MICROS`를 설정하고 새 DEC로 기록한다.

### Alternatives
- $20 상한 즉시 설정: 11월 생성을 중단하므로 사용자가 기각. 패치 적용: 별도 결정 필요.

## DEC-261119-article-image-change-note-6a4e — 기사 대표 이미지 수집과 4-6 변경 내용 생성

- **Date**: 2026-11-19
- **Status**: Active. Supersedes DEC-261119-visual-pass-factual-sources-5f3a (factual-only 변경 내용) per the user decision "둘 다 Figma대로".

### Context
[Fact] 앱 8010:156 홈 카드는 우측에 대표 사진을 둔다. [Fact] 실제 Daum 기사(`https://v.daum.net/v/20261119222124794`)의 `og:image`는 `https://img1.daumcdn.net/thumb/S1200x630/?fname=https://t1.daumcdn.net/news/…jpg`이다. 관측 호스트: `img1.daumcdn.net`(리사이저), `t1.daumcdn.net`(원본).

### Decision
1. 수집: 기존 기사 파싱(`src/core/daum-html.ts` `parseDaumArticle`)이 `og:image`를 함께 읽는다. 추가 요청은 없다.
2. 검증 경계: `src/core/validation.ts` `safeImageUrl`은 https, 길이 1000 이하, 제어·공백 없음, 사용자 정보 없음, 호스트가 `IMAGE_HOSTS`에 속할 때만 통과한다. 실패하면 `image_url`은 NULL.
3. 저장: migration `0021_article_image.sql`이 `articles.image_url TEXT`를 추가한다. 기존 행은 다음 정기 크롤에서만 채워지며 백필 쓰기는 없다.
4. 이슈 대표 이미지 규칙: 이슈 기사 중 `published_at`이 가장 이른 기사의 `image_url`. 같은 시각이면 기사 id가 작은 쪽. 없으면 `null`. 구현 `src/adapters/issues.ts` `earliestImage`.
5. API: `GET /v1/issues`, `GET /v1/issues/{id}`의 각 이슈에 `image_url`(string | null). 저장된 이슈 응답(`activity.ts`)은 이번 릴리스에서 `null`(Gap).

### [Risk]
- [Risk] 언론사 대표 사진 표시의 저작권 위험. **사용자가 이 위험을 수용했다**("기사 대표 이미지 수집"). 원본 호스트에서 직접 로드하며 앱이 저장·재배포하지 않는다.
- [Risk] 관측된 두 호스트 밖의 언론사 이미지는 표시되지 않는다. 호스트를 늘리려면 이 DEC와 앱 CSP를 함께 바꾼다.

### Consequences
- 원격 적용은 migration 0021과 Worker 배포가 필요하다. 배포 전 라이브 응답에는 `image_url` 필드가 없다.
- 실제 사진 수는 다음 크롤 후 확인된다.

### Alternatives
- 이미지 프록시·캐시: 저작권 위험과 저장 용량이 늘어 기각. 모든 호스트 허용: 와일드카드 CSP가 되어 기각.

### Change note (B): 4-6 변경 내용

1. **생성 대상**: 이슈마다 최신 업데이트에 대한 AI 문장 한 개. 최신 업데이트의 표식(`marker`) = 가장 최근 출처의 크롤 시각을 시간 단위로 내림한 값(`floor(fetched_at/3600)`). 표식이 이전 저장값보다 커질 때, 즉 새 시간대에 새 출처가 생겼을 때만 다시 만든다. 같은 크롤이나 `updated_at`만 바뀐 경우에는 다시 만들지 않는다(사용자 결정 Q1).
2. **저장**: migration `0022_issue_change_notes.sql`의 별도 테이블 `issue_change_notes(issue_id PK, change_note, change_note_model, marker, generated_at)`. **사용자가 요청한 `issues` 컬럼 대신 별도 테이블을 쓴다**: 시간별 재생성 스왑이 `issue_generation_issues`를 다시 만들고 그때 요약 열을 옮기는 경로가 여러 곳이라, 열을 추가하면 원자적 스왑을 건드려야 한다. 테이블은 안정적인 `issue_id`로 스왑을 넘어 유지된다(DEC-022).
3. **생성 경로**: 별도 정기 패스 `generatePendingChangeNotes`(`src/adapters/summaries.ts`, 스케줄 실행에서 요약·재작성 다음에 호출). 기존 `summary_budget` 원장과 월 상한을 공유하며 `reserveSummaryBudget`/`settleSummaryBudget`으로 예약·정산한다. `AIRequestKind`에 `issue_change_note`를 추가했고 엄격한 JSON 스키마(`change_note` 문자열)를 쓴다. 입력은 최신 업데이트 출처 제목과 이전 출처 제목(본문 미사용)이다.
4. **검증과 실패**: 공백 정리 후 1~120자만 저장한다(`validateChangeNoteDraft`). 빈 값, 과장 길이, 비문자열은 저장하지 않는다. 예산 초과·제공자 실패는 백오프 기록 후 아무것도 저장하지 않고, 응답의 `change_note`는 `null`이다.
5. **API**: `GET /v1/issues`, `GET /v1/issues/{id}`의 각 이슈에 `change_note`(string | null). 저장된 이슈 응답은 `null`이다(빼기 목록, 제외).
6. **[Risk]** 생성 문장은 AI 생성 내용이다. 사실 확인 대신 제목 목록만 근거로 하며, 문장은 "추가했어요" 형태로 최신 업데이트만 설명한다.

## DEC-261119-issue-update-history-5e1a — 이슈 업데이트 이력은 출처 수집 시각에서 파생한다

- **Date**: 2026-11-19
- **Status**: Active

### Context
Figma 8010:5292(4-6 출처·업데이트 시트)는 "업데이트" 이력(시각별 변경)을 요구한다. 이력 테이블과 생성 요약 문장은 아직 없다.

### Decision
`GET /v1/issues`와 `GET /v1/issues/{id}`의 각 이슈에 `updates: [{at, source_count}]`를 추가한다. 값은 이슈 출처 기사의 `articles.fetched_at`을 정각 시(hour) 단위로 묶은 것이며 최신순 최대 10개다. 새 migration이나 AI 생성 문장을 쓰지 않는다. 저장된 `saved-issues` 응답은 빈 배열을 준다(출처 시트를 열지 않음).

### Consequences
- 기존 필드는 그대로이며 응답에 키가 추가된다(additive). 앱은 `#[serde(default)]`로 파싱한다.
- "변경 내용" 문장(예: 일정 추가 설명)은 제공하지 않는다. 앱은 `출처 N개 추가` + 시각으로 표시하며, Figma 문장과의 차이를 Gap으로 남긴다.
- 수집 시각 기준이므로 기사 내용의 실제 변경이 아니라 "출처가 이슈에 더해진 시각"을 뜻한다.

### Alternatives
- 별도 `issue_updates` 테이블 기록: 생성 교체 경로마다 쓰기가 필요해 이번 범위에 비해 위험이 커서 기각.
- 기사별 `published_at` 사용: 기사 게시 시각이지 이슈 업데이트 시각이 아니므로 기각.

## DEC-261119-mvp-tier2-4-api-7c2e — 답글은 오래된 순으로 주고, 최신 앱 버전은 설정 var로 공개한다

- **Date**: 2026-11-19
- **Status**: Active

### Context
Figma MVP 2순위 5-6 답글 인라인은 "오래된 순 2개"를 요구하나 `getReplies` SQL에 정렬이 없어 순서가 보장되지 않았다. 8-14 버전 정보는 앱이 최신 여부를 알 방법이 필요했다(앱 DEC-261119-mvp-tier2-4-7c2e).

### Decision
1. `getReplies`는 `ORDER BY created_at ASC, id ASC`로 정렬한다. 루트 목록의 인라인 답글은 기존 `slice(0, 2)`로 앞 2개(가장 오래된 것)를 받고, `/v1/comments/{id}/replies`는 전체를 준다.
2. `GET /v1/app/version`(공개, GET 전용)은 `{ latest }`를 반환한다. 값은 `LATEST_APP_VERSION` wrangler vars(비밀 아님)이며 미설정이면 `null`. 릴리스마다 vars를 갱신하고 재배포해야 한다.

### Consequences
- 로컬 테스트: 답글 3개 중 인라인 2개가 가장 오래된 두 개이고 전체 목록이 생성 순서를 따른다(`test/comments.test.ts`). 버전 응답은 `test/api.test.ts`에 고정했다.
- 스키마 변경 없음. 이 DEC는 원격 migration을 요구하지 않는다.

### Alternatives
- 앱에서 정렬: API 계약이 불명확해져 기각. 최신 여부를 외부 저장소에서 조회: 운영 의존 증가로 기각.

## DEC-261116-anonymous-device-identity-2d9c — 로그인 없는 기기 익명 계정: `POST /v1/auth/anonymous` + users 컬럼 추가만

- **Date**: 2026-11-16
- **Status**: Active

### Context

[Fact] prism-app의 MVP 피벗(앱 DEC-261116-mvp-rework-anonymous-identity-4db0)으로 앱은 로그인 화면 없이 "닉네임만 입력"으로 시작한다. 그런데 기존 쓰기 경로(댓글·생각·저장·차단·AI 호출)는 모두 `owner()`의 Bearer 세션을 요구하고, `users`는 `email TEXT UNIQUE NOT NULL`, `password_hash TEXT NOT NULL`이다. [Fact] `sessions(token_hash PK, user_id, expires_at)`와 `owner()`는 43자 base64url 토큰의 SHA-256 해시만 조회하므로 계정 생성 방식과 무관하다.

### Decision

(1) `POST /v1/auth/anonymous {device_id, nickname}`를 추가한다. `device_id`는 `[A-Za-z0-9_-]{16,64}`, `nickname`은 2~10 코드포인트(트림, 제어/포맷 문자 거부, ZWJ/ZWNJ 허용)이다. (2) migration `0020_anonymous_identity.sql`은 `users`에만 컬럼을 **추가**한다: `is_anonymous INTEGER NOT NULL DEFAULT 0`, `device_key TEXT`, 그리고 `WHERE device_key IS NOT NULL` 부분 UNIQUE 인덱스(SQLite는 기존 테이블에 UNIQUE 컬럼을 추가할 수 없음). (3) 첫 호출은 `email = anon+<uuid>@local.invalid`(비라우팅 주소)와 로그인에 쓸 수 없는 난수 43자 해시로 행을 만들고, 같은 `device_key` 재호출은 같은 user id + 새 세션 토큰을 반환한다(닉네임은 갱신). 기존 `sessions`·`owner()`·Bearer 계약은 그대로 재사용하므로 댓글/생각/본인 삭제/`mine` 로직은 무변경이다. (4) `NICKNAME_MIN=2`/`NICKNAME_MAX=10`을 `core/validation.ts`에 두고 `PUT /v1/me/profile`도 같은 함수를 쓰게 한다. (5) `POST /v1/ai/comment-draft {issue_id, body}`는 이미 설정된 최저가 모델(`OPENROUTER_MODEL`)을 새 kind `comment_draft`로 호출해 `{draft: string|null}`을 반환한다. 예산 예약·정산은 DEC-014 계약을 재사용하고, 실패·예산 초과는 정상 응답 `null`이며 캐시에 실패를 남기지 않는다.

### Consequences

[Risk] D1 `0020`은 로컬/테스트에만 적용했고 원격 적용·배포는 별도 승인이다. 합성 이메일은 `users.email` UNIQUE를 공유하므로 UUID로 충돌을 회피한다. 익명 계정도 이메일 로그인으로 인증될 수 없고(난수 해시가 `scrypt$` 패턴과 불일치) `register` 경로와 분리돼 있다. 닉네임 상한을 20→10으로 좁혀 11~20자 기존 닉네임은 다음 저장부터 400이 된다. `device_key`가 곧 계정 자격이므로 앱은 32바이트 난수(43자)를 키체인에 보관해야 하며 노출되면 계정을 탈취당한다 — 앱 측 저장 위치가 보안 경계다.

### Alternatives

- 이메일/비밀번호 없이 `users` 테이블을 재작성해 email/password_hash를 NULL 허용: SQLite 테이블 재작성과 모든 계정 쿼리 회귀 위험이 커 기각(컬럼 추가만 선택).
- 익명 세션을 `sessions.user_id` nullable로 별도 테이블에: `owner()` 계약을 이중화해야 해 기각.
- 기기 id를 해시해 저장: 조회마다 해시가 필요하고 재호출 시 원문 비교가 불가능해 기각(토큰은 이미 해시 저장).
- AI 초안을 별도 모델/엔드포인트로 분리: 이미 설정된 최저가 모델 재사용이 비용·구성 최소라 기각.

## DEC-261116-article-rewrite-pipeline-4a7e — 크롤 본문에서 문장 10%를 제거한 파생 보고서·재작성 기사 파이프라인을 공개 계약으로 추가한다

- **Date**: 2026-11-16
- **Status**: Active

### Context

사용자가 "뉴스 기사를 안전하게(라이선스 문제 없이) 갖고올 수 있는 방안을 확보"했다고 전제하고 3단계를 요구했다: (1) 기사 작성자/라이선스 문구를 제외한 기사의 10%를 랜덤 제거, (2) 그 결과로 LLM [보고서] 생성, (3) [보고서] + 원본 뉴스(참조 유지)로 재작성된 기사 표출. 원문 크롤 본문은 이미 D1 `articles.body`에 비공개로 저장되어 있고(DEC-005, 30일 후 NULL), 요약/브리핑 cron과 DEC-014 원장·백오프가 존재한다. 사용자 결정: 소스는 "기존 Daum 크롤 본문", 제거 단위는 "문장 단위(문장 수의 10%, 올림, 최소 1)", 표출은 "API + prism-app 화면". 사용자는 원문 약관상 공개 노출 권리가 확보되지 않았다는 `[Risk]` 고지를 받고 진행을 선택했다.

### Decision

(1) 크롤 경로는 그대로 두고(`body` 불변, 파생 컬럼만 추가) 파이프라인 내부에서만 문장을 다룬다. 문장 분리는 단락 `\n\n` 기준 후 `.`/`!`/`?`/`。`/`！`/`？` 뒤 공백·닫는 따옴표·단락 끝에서 절단하며, 숫자 사이 마침표(`3.5%`)와 점약어(`U.S`)는 자르지 않는다. `isExcludedSentence`가 작성자/특파원/통신원/논설위원, 이메일, 저작권·라이선스 문구, `(지역)=연합뉴스` 형식 데이트라인, `사진=`/`자료=` 출처 표기를 제거해 `cleaned`를 만든다. (2) `degraded` = `cleaned`에서 `max(1, ceil(0.10 × eligible))`개 문장을 mulberry32 + `rewrite_seed`(0..2^32-1, 영속)로 제거한 일시 사본이며 저장하지 않는다. eligible < 2인 기사는 `rewrite_insufficient_sentences` 로그와 함께 제외하고 `rewrite_eligible_sentences`를 기록해 재선택을 막는다. (3) `degraded`만으로 OpenRouter kind `article_report`(strict schema `{summary 1..600, key_points 2..6×1..300, context 1..800, unconfirmed 0..8×1..240}`, `max_tokens` 1024, 입력 12,000바이트에서 문장 경계 절단)를 호출해 `articles.rewrite_report`에 검증된 JSON으로 저장한다. (4) `report` + `cleaned`로 kind `article_rewrite`(schema `{body 2..12×1..600}`, `max_tokens` 2048, 원문 24,000바이트 문장 경계 절단, 전체 32,000바이트 초과 시 `invalid_response`)를 호출해 `rewrite_body`(단락 `\n\n` 결합)·`rewrite_model`·`rewrite_created_at`을 저장한다. 두 프롬프트 모두 중립 한국어, 사실·이름·수치·인용 창작 금지, 원문 문장 복사 금지(3어절 이상 연속 금지), 작성자·이메일·저작권 문구 출력 금지를 지시하고 입력을 untrusted data로 취급한다. (5) 저장 전 중복 가드: 정규화한 원문 문장(30자 이상)이 그대로 등장하거나 재작성문의 5-gram containment ratio가 0.65를 넘으면 저장하지 않고 `rewrite_verbatim_rejected` 로그와 `summary_backoff`(kind `article_rewrite`)를 남긴다. (6) 예산·정산·백오프는 DEC-014 계약을 그대로 재사용하고(신규 kind `article_report`/`article_rewrite`만 추가), cron당 보고서 2건 + 재작성 2건으로 제한해 subrequest를 38건으로 유지한다. (7) 공개 계약은 `GET /v1/articles/:id`의 추가 필드 `rewrite: {report, body[], model, created_at, removed_sentences, eligible_sentences} | null` 하나이며, 목록·이슈 응답 스키마와 원문 `body` 비공개는 유지한다. 저장된 보고서는 응답 시점에 재검증해 손상 시 `null`로 강등한다. (8) prism-app은 기존 `ArticleSummary` 카드에 지연 로딩 접이식 섹션("AI 재작성 기사 보기")을 추가하고, `AI 보고서 보기` details와 기존 "원문 보기 ↗" 링크를 유지한다. 원본 제목은 그대로 쓴다.

### Consequences

원문 본문은 계속 비공개이고 파생물만 공개되지만, **`[Risk]` 원문 소스의 공개 노출 권리는 확보되지 않았다** — 사용자는 이 위험을 인지하고 진행을 선택했으며, 배포 전 재검토가 필요하다. 파생 재작성문도 원문의 파생물이므로 권리 판단은 파생물에도 적용된다. 크롤이 body를 갱신해도 rewrite 컬럼을 건드리지 않으므로 재작성 기사는 유지된다(본문이 바뀌면 재작성문이 실제 원문과 어긋날 수 있음 — 의도된 결정). 문장 10% 제거는 eligible 기준 올림·최소 1이라 짧은 기사에서 제거 비중이 커진다. 보고서·재작성 2단 호출로 기사당 provider 호출이 2회이며, 예약액 $0.04 상한 내에서 정산된다(1024/2048 토큰, 12k/32k 바이트 상한). 0019는 로컬 D1에만 적용했고 원격 적용·배포는 별도 승인 사항이다. 마이그레이션 미적용 환경에서는 `rewrite_migration_pending` 로그 후 대상 0건으로 동작한다.

### Alternatives

- 신규 라이선스 소스만 사용: 사용자가 "기존 Daum 크롤 본문"을 선택해 기각.
- 단락 단위 제거: 사용자가 "문장 단위 (Recommended)"를 선택해 기각(문장 단위가 10% 비율을 정확히 맞출 수 있음).
- 별도 ArticleDetail 화면 신설: 기존 `ArticleSummary` 카드 확장으로 충분해 기각.
- degraded 사본 저장: 파생물 재현은 `body`+`rewrite_seed`로 충분하고 저장 비용·노출 면적만 늘어 기각.
- 재작성 결과를 요약 컬럼에 덮어쓰기: 요약 계약과 `ai_generated` 의미가 충돌해 기각.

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
