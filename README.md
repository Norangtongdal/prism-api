# Prism API

[한국어](README.md) | [English](README.en.md)

Prism API는 뉴스 이슈를 수집해 브리핑과 토론 흐름으로 내보내는 TypeScript Cloudflare Worker다. 저장소에는 D1 데이터베이스 `prism-api`, `wrangler.jsonc`, SQL 마이그레이션, 크론 두 개가 들어 있다. 앱(`prism-app`)과 운영 도구(`prism-admin` Worker)가 이 API를 호출한다.

모든 응답은 JSON이고 `Cache-Control: no-store`와 `X-Content-Type-Options: nosniff`가 붙는다. 공개 경로는 `/v1/*`, 운영 경로는 `/admin/api/*`다. 관리자 경로는 Cloudflare Service Binding으로만 호출한다.

이 서비스는 연구 인프라로 취급한다. 범용 identity provider로 쓰지 않는다.

## 이 API가 하는 일

크롤러가 기사 목록과 본문을 읽고, 48시간 창 안에서 제목·본문 토큰이 겹치는 기사를 결정적으로 묶어 이슈를 만든다. 이슈와 기사에는 AI 요약이 붙고, 이슈에는 브리핑·생각 정리·의견 지도 같은 화면용 구조가 더해진다. 원문 본문은 저장만 하고 공개 응답에는 넣지 않는다.

팀 이슈는 크롤러와 별도 경로다. 관리자가 `team_issues`/`team_issue_sources`에 쓰고 발행하면 같은 AI 단계가 브리핑을 만든다. 공개 피드는 `PUBLIC_TEAM_ONLY`로 팀 이슈만 노출할 수 있다(아래 절).

공유 분야 계약은 정치, 사회, 경제, 국제, 환경, 과학·기술, 교육, 문화 여덟 개다(parent DEC-009, API DEC-001). app DEC-010이 app DEC-006의 이전 분류를 대체했다. 크롤러의 활성 분야와 공개 분야 목록은 DEC-261202-feedback-round 피드백 라운드 이후 사회, 과학·기술, 교육 세 개다. 크롤러가 실제로 가져오는 섹션은 아래 수집 절에 정리했다. `GET /v1/categories`도 이 세 개만 돌려준다.

## 로컬에서 실행하기

Node.js와 npm이 필요하다. 의존성은 lockfile에 고정된 버전으로 설치한다.

```sh
npm ci
npx wrangler d1 migrations apply prism-api --local
npx wrangler dev --port 8787
```

`http://127.0.0.1:8787/health`가 200이면 준비가 끝났다. 로컬 실행은 Wrangler의 로컬 D1 상태를 쓴다.

로컬 적용 대상에는 `0008_figma_categories.sql`, `0009_home_view_cursors.sql`, `0010_comments_threads.sql`–`0012_comments_edited_at.sql`이 포함된다.

### E2E 개발 서버

앱과 E2E를 결정적으로 돌리려면 `npm run e2e:serve`를 쓴다. 실행할 때마다 `.wrangler/e2e-state`만 지우고 격리된 로컬 D1을 새로 만든 뒤 마이그레이션을 적용하고 `scripts/e2e-seed.sql`을 심는다. 일반 Wrangler 개발 상태는 건드리지 않는다.

고정 픽스처에는 사진 있음/사진 없음/관점 요약 없음/댓글 0개/댓글 15개 이슈가 따로 있고, 사용자 두 명과 미리 계산한 의견 지도가 들어 있다. 사진 픽스처는 허용 호스트 `img1.daumcdn.net`의 알려진 Daum 이미지 URL을 쓴다.

루프백 전용 mock OpenRouter 서버를 `127.0.0.1:8788`에, Worker를 `http://127.0.0.1:8787`에 띄운다. 다른 로컬 포트를 쓰려면 `MOCK_PORT`나 `E2E_PORT`를 설정한다.

- N-01: `/v1/ai/tone-check`로 보내는 댓글에 `E2E_TONE_FLAG`를 넣으면 `{flagged:true, toned:...}`가 결정적으로 돌아온다. 다른 댓글은 플래그 없이 돌아온다.
- K-02: `/v1/ai/suggestions` mock은 열린 질문 두 개를 돌려주므로 새로고침할 때 다른 후보를 고를 수 있고, 둘 다 API 검증기를 통과한다.
- `/v1/ai/thought-next`와 `/v1/ai/thought-draft`의 mock 응답도 결정적이다.

로컬 설정에만 `E2E_MODE=1`과 `OPENROUTER_BASE_URL`이 들어가고, 일반 `wrangler.jsonc`에는 둘 다 없다. Worker는 명시적 E2E 모드에서 `localhost`, `127.0.0.1`, `::1`을 HTTP로 부를 때만 그 URL을 따른다. 실제 OpenRouter 키는 필요하지도, 쓰이지도 않는다.

### 배포하기

저장소 루트에서 `npx wrangler deploy`를 실행한다. 명령은 `wrangler.jsonc`를 읽는다. D1 마이그레이션은 `npx wrangler d1 migrations apply prism-api`로 적용하고, 시크릿은 `npx wrangler secret put <NAME>`으로 넣는다.

배포 뒤 `GET /health`와 `GET /v1/app/version`으로 응답을 확인한다.

`LATEST_APP_VERSION`(`wrangler.jsonc` vars, 비밀 아님)은 마지막으로 배포한 앱 버전이다. 앱 릴리스에 맞춰 올리면 `/v1/app/version`이 정확하게 유지된다(DEC-261119-mvp-tier2-4-api-7c2e).

### 샘플 기사 넣기

`seeds/sample_articles.sql`에는 가상 자리표시 기사 여섯 개가 있다. provider는 `Prism 샘플`, 제목 접두사는 `[샘플]`, URL은 `https://example.com/prism-sample/1`–`6`, 분야는 정치/경제/사회/과학·기술×2/문화, `published_at`은 `2026-10-26T09:00:00+09:00`, `fetched_at`은 `1792972800`이다. 크롤러 가용성과 무관하게 비어 있지 않은 피드를 보려는 내부 테스터용이며 실제 뉴스가 아니다.

파일에는 `INSERT OR IGNORE INTO articles` 문만 있다. `articles.url`이 `UNIQUE`라서 다시 실행해도 아무것도 추가되지 않고, 행을 지우거나 고치지도 않는다.

```sh
npx wrangler d1 execute prism-api --local --file seeds/sample_articles.sql
npx wrangler d1 execute prism-api --local --command "SELECT id,title,category FROM articles WHERE provider='Prism 샘플'"
```

`test/sample-feed.test.ts`가 statement allowlist, 피드 행 여섯 개, 앱 `Article` 필드, 분야/관련/검색 동작, 멱등성, 무관한 행과 사용자 참조가 그대로인지를 검사한다.

## 검증하기

```sh
npm ci
npm run typecheck
npm test
```

GitHub Actions가 의존성, 타입 검사, 테스트를 비밀 값 없이 반복한다.

## 구조와 데이터 파이프라인

### 수집 소스와 분야 매핑

Daum만 직접 크롤링하며 검색 API 자격 증명은 쓰지 않는다. 서버 렌더링 섹션 경로 매핑은 `politics`→정치, `society`→사회, `economy`→경제, `world`→국제, `tech`→과학·기술, `culture`→문화다. 이전 `/life` 경로는 더 이상 쓰지 않고, 환경과 교육은 유효한 분야지만 매핑되지 않으며, 스포츠는 분야에서 빠졌다. 현재 크롤러는 `/society`와 `/tech`만 가져온다(교육은 미매핑).

옛 `/news/{section}` 경로는 정규 경로로 HTTP 307을 돌려준다. 크롤러는 리다이렉트를 의도적으로 막으므로 현재 경로를 직접 불러야 한다. 목록 응답 상한은 768 KiB다.

`https://sports.daum.net/`는 클라이언트 렌더링 셸이고 robots 파일이 `/media-api/`와 `/prx/`를 금지한다. 이 엔드포인트는 부르지 않는다. `news.daum.net/robots.txt`와 `v.daum.net/robots.txt`는 HTTP 404를 돌려주고, 런타임 정책은 404=허용, 5xx/타임아웃=거부다. 돌아온 `Disallow`는 지킨다.

서버 렌더링 픽스처 구조는 `<ul class="list_newsheadline2">` 안에 `<a class="item_newsheadline2" href="https://v.daum.net/v/...">`가 있고, 제목은 `.tit_txt`, 발행처는 `.txt_info`다. 본문 저장은 비공개 평문이고 출처를 붙이며 30일 뒤 null로 비운다. 학술연구 허용은 여전히 가정이며, 공개 릴리스 전에 다시 확인해야 한다.

크롤러는 고정 User-Agent와 호스트 allowlist를 쓰고, 호스트·경로별 robots를 확인하며, 리다이렉트를 막고 응답 크기와 타임아웃을 제한한다. 발행처 제목 정리는 런타임 의존성이 없는 HTML5 디코더인 `entities` 8.1.0을 쓰고, Python `html.unescape`의 이름·숫자 참조 동작을 유지한다.

### 클러스터링

`GET /v1/issues`는 48시간 창의 제목/본문 토큰 클러스터를 결정적으로 노출하고, 기사 카드에는 메타데이터만 담는다. 분야가 같다는 사실만으로는 이슈를 만들지 않는다.

클러스터링 한도는 크론 실행 한 번에 기사 150개, 원문 문자 20,000자, 제목/본문별 고유 토큰 256개·스캔 토큰 1,024개, 제목 posting 확장 25,000회, 후보 쌍 2,048개다. 임계값은 초기 휴리스틱이므로 요약에 클러스터를 쓰기 전에 잘못 합쳐진 경우와 잘못 나뉜 경우를 평가한다.

### AI 요약과 브리핑

기사와 이슈 요약은 크롤링·클러스터링 뒤 OpenRouter로 생성해 평문으로 저장하고, `ai_generated`와 `summary_model`을 더해 공개한다. 원문 본문은 비공개로 남는다.

기사 본문은 파생 재작성 파이프라인에도 들어간다(아래 절). 공개되는 것은 파생 보고서와 재작성뿐이고, 크롤링한 본문은 파이프라인이 덮어쓰지 않는다.

브리핑의 구조 필드(`question`, `facts`, `impacts` 등)는 [브리핑 구조 필드](#브리핑-구조-필드)에 정리했다. 팀 이슈 브리핑은 크롤러 이슈와 같은 스케줄 AI 단계, 같은 프롬프트/스키마, 같은 원장과 backoff를 쓴다.

### 기사 재작성 파이프라인

DEC-261116-article-rewrite-pipeline-4a7e. 재작성은 두 크론 모두에서 요약 뒤에 돌고, 실행 한 번에 보고서 호출 최대 4회, 재작성 호출 최대 4회를 쓴다. 재작성에는 먼저 저장된 보고서가 있어야 한다.

1단계는 크롤링한 본문을 문장으로 나눈다. 문단은 빈 줄로 구분하고, 문장은 `.`/`!`/`?`/`。`/`！`/`？` 뒤에 공백·닫는 따옴표·문단 끝이 올 때 끝난다. 숫자 사이의 점이나 `U.S` 같은 약어 안의 점은 문장을 끝내지 않는다. 이어서 귀속·라이선스 문장을 지운다. 기자 직함, 이메일, `copyright`/`©`/`ⓒ`/`무단전재`/`재배포 금지`/`AI 학습`/`저작권자`/`all rights reserved`, `(지역)=연합뉴스` 형식 dateline, `사진=`/`자료=` 출처 표기가 대상이다. 남은 문장에서 `max(1, ceil(0.10 × eligible))`개를 지우고, mulberry32 시드를 `rewrite_seed`에 저장한다. 열화 사본은 임시이며 저장하지 않는다. 쓸 수 있는 문장이 두 개 미만인 기사는 `rewrite_insufficient_sentences` 로그를 남기고 제외하며 재시도하지 않는다.

2단계는 열화 사본만 보낸다(문장 경계에서 12,000바이트로 자르고 `max_tokens` 3072). 결과는 엄격한 보고서 `{summary, key_points, context, unconfirmed}`로 `rewrite_report`에 저장한다.

3단계는 보고서와 정리된 원문을 보낸다(원문은 문장 경계에서 24,000바이트, `max_tokens` 6144, 전체 payload가 32,000바이트를 넘으면 거부). 결과는 빈 줄로 이은 2–12개 재작성 문단으로 `rewrite_body`에 저장한다.

두 프롬프트 모두 payload를 신뢰하지 않는 데이터로 다루고, 사실을 지어내거나 원문 문장을 복사하거나 byline·이메일·라이선스 문구를 내보내는 것을 금지한다. 정규화한 원문 문장 30자 이상이 그대로 남거나, 재작성 대비 원문의 5-gram 포함 비율이 0.65를 넘으면 재작성을 거부한다(`rewrite_verbatim_rejected`, 저장 없음, backoff 기록).

예약·정산·backoff(`article_report`/`article_rewrite` 종류)와 월 상한은 DEC-014 원장을 그대로 쓴다.

공개 상세 엔드포인트는 `rewrite: {report, body, model, created_at, removed_sentences, eligible_sentences}`를 돌려주고, 없으면 `null`이다. 목록과 이슈 응답의 형태는 그대로이고, 원문 `body`는 노출하지 않으며, 본문을 새로 받아도 기존 재작성은 유지된다. 재작성은 다음 스케줄 실행이 만든 뒤에 나타난다. 스키마는 `0019_article_rewrites.sql`에 있다.

### 크론과 처리 한도

수집 크론은 `0 0 6 12 *`로 1년에 한 번 돈다(다음 실행 2027-12-06 06:00 UTC). 그래서 크롤링·클러스터링·정리도 연 1회다. 두 번째 AI 전용 크론 `10-50/10 * * * *`는 시간당 5회 돌고, 분 0에서 떨어져 있어 원장 예약이 수집 실행의 단일 활성 예약과 부딪히지 않는다. 이 크론은 AI 단계만 실행한다. 요약/브리핑, 재작성 보고서, 재작성, 변경 노트가 대상이고 크롤링·클러스터링·정리는 하지 않는다. 실행 기록은 `scheduled_run`에 `kind:"ai"`로 남고, 수집 실행은 `kind:"ingest"`로 남는다. 관리자 대시보드의 `last_scheduled_run`은 계속 ingest 행을 읽는다.

기사 단위 AI 대상(기사 요약, 재작성 보고서, 재작성)은 본문을 최근 6시간 안에 가져온 기사로 제한한다. 그래서 추가 실행이 오래된 미처리 backlog를 빨아들이지 않는다. 이슈 단위 브리핑과 변경 노트도 같은 규칙을 따르며, 최신 구성 기사 본문을 6시간 안에 가져온 이슈만 대상이다. 오래된 아카이브 브리핑과 변경 노트는 처리되지 않는다. 발행된 팀 이슈는 이 6시간 창에서 예외다. 관리자가 만들고 실행당 팀 브리핑 상한과 공유 backoff로 제한되기 때문이다.

AI 전용 실행 하나는 물리 provider 요청을 최대 17회 만든다. 요약·브리핑 7회, 보고서 4회, 재작성 4회, 변경 노트 2회다. 크롤링 fetch가 최대 26회인 수집 실행의 최대치는 43회이고 기존 상한 46회 안에 있다.

`ARTICLE_BODY_RETENTION_DAYS`는 `30`으로 설정된 비밀 아닌 Wrangler var이고, 크론이 만료된 본문 텍스트를 null로 비운다. 크롤링만 하면 외부 fetch가 최대 26회다(robots 2 + 매핑 섹션 목록 6 + 매핑 분야당 기사 페이지 3). Workers Free의 50 subrequest 한도 아래이고, 요청은 순차 실행이며 D1 작업도 내부 subrequest 한도 아래다. 환경과 교육은 허용되고 의미상 신뢰할 수 있는 서버 렌더링 소스가 확인될 때까지 미매핑으로 둔다.

실행 하나는 기사 최대 2개, 크롤러 이슈 2개, 발행된 팀 이슈 1개를 고른다. 기사 요약은 최초 요청과 최대 1회 즉시 재시도를 한다(총 4회 전송). 브리핑은 이해관계자 섹션을 포함해 요청 1회다(크롤러 이슈 2회 전송, 팀 이슈 1회). 쓰지 않은 슬롯은 실패 뒤에도 다른 대상에 재배정하지 않는다. 할당 밖 대상은 통째로 미루며, 캐시된 브리핑을 지우거나 빈 impact를 쓰지 않는다.

비밀 아닌 `OPENROUTER_MODEL`과 쉼표로 구분한 `OPENROUTER_FALLBACK_MODELS`를 Wrangler vars에 설정한다. `OPENROUTER_API_KEY`는 Worker secret(`wrangler secret put OPENROUTER_API_KEY`)으로 넣고 vars나 소스에 두지 않는다. 키가 없으면 생성을 건너뛴다.

D1 UTC 월 원장은 시도마다 `$0.04`를 원자적으로 예약하고 실패 종류별로 정산한다. 아무것도 만들지 않은 것이 확실한 provider 거부(`missing_key`, HTTP 400/401/402/404)는 청구 없이 예약을 푼다. 결과가 모호한 경우(`timeout`, HTTP 408/429/502/503, 200 응답 뒤 파싱 실패, 매핑되지 않은 상태)는 provider 비용 보고가 없을 때 보수적으로 소비한다.

계속 실패하는 대상은 `summary_backoff`에 시도를 쌓고, 연속 5회 실패 뒤 마지막 시도가 24시간보다 오래되기 전까지 건너뛴 뒤 cooldown마다 한 번씩 재시도한다.

기사 UTF-8 payload는 12,000바이트로 제한한다. 브리핑은 2,000자 source를 최대 4개 직렬화하고, 48,000바이트를 넘는 payload는 JSON을 자르지 않고 거부한다. 출력 상한은 기사 요약 1,024토큰, 재작성 보고서 3,072토큰, 재작성 본문 6,144토큰, 브리핑 8,192토큰이고 이슈 요약은 256토큰이다.

OpenRouter 요청에는 ZDR 라우팅 제약이 없다(`data_collection: "deny"`는 유지). provider 가격은 prompt/completion 토큰 `$1/M`이다. OpenRouter `max_price.request`는 라우팅 가격 필터이지 지출 보장이 아니다. provider가 예약보다 많은 사용량을 보고하면 실제 사용량을 기록하고 생성 결과는 버린다. 120초보다 오래된 예약은 새 예약 전에 전액 청구한다.

월 원장 상한은 비밀 아닌 `SUMMARY_MONTHLY_CAP_MICROS`(USD µs)로 설정하고, 미설정이나 0은 무제한이다. 상한이 있으면 원장이 상한에 도달한 뒤에도 기존 요약과 메타데이터는 계속 제공된다. 모델 한도가 바뀌면 설정한 모델 가격과 토큰 가정을 다시 확인한다.

### 아카이브와 백필 (API DEC-013)

48시간 클러스터링 창을 지난 이슈는 `archived_issues`/`archived_issue_articles`에 남는다(마이그레이션 `0016_issue_archive.sql`, `0017_backfill_state.sql`). 스케줄 생성 교체는 이전 세대를 cascade delete 전에 그대로 퇴역시킨다(요약, `summary_model`, `briefing_data`는 DEC-004에 따라 함께 옮긴다). 다시 만들어진 클러스터 키는 같은 `issue_id`로 돌아오고 아카이브 행을 지우므로, 이슈 id는 한 풀에만 산다.

같은 소스로 다시 만들어지면 아카이브에 캐시된 요약을 재사용한다. 소스 집합이 바뀌면 다시 NULL이 되고, 스케줄 요약기가 실행당 크롤러 이슈 할당, 기존 원장, backoff 규칙 아래에서 대상이 되면 다시 생성한다(`issueTargets`가 두 풀을 읽는다).

읽기는 라이브 세대와 아카이브를 합친다(라이브 id 우선). `GET /v1/issues`는 `offset`(상한 10,000)을 받고 이슈 단위로 페이지를 나누며, 한 페이지는 이슈 최대 150개이고 한 이슈를 페이지 사이에서 쪼개지 않는다. `GET /v1/issues/{id}`는 파싱한 `briefing`을 포함한 이슈 하나를 돌려준다(공개 범위는 그대로이고 기사 `body` 필드는 없다). 각 이슈에는 `updates: [{at, source_count}]`가 붙는다. 크롤링 시각(`articles.fetched_at`) 기준으로 묶은 소스 추가 이력이고, 최신순 최대 10개다. 마이그레이션과 생성 텍스트 없이 파생한다(MVP 4-6 업데이트 이력).

`/v1/home`, `/v1/articles`, `/v1/issues`는 offset을 10,000까지 받는다. 백필된 타임스탬프는 최근 조회보다 앞서므로 새 이슈 배지를 부풀리지 않는다.

기사→이슈 라우팅은 풀을 구분해 처리한다. 레거시 `issue_articles` 매핑에는 0006 이전 행만 있으므로, 댓글 스레드, 의견 지도 헤더, 생각 연결, 저장 기사 이슈 링크, 저장 이슈 카드, AI 제안은 `issueIdForArticle`/`anchorArticleForIssue`(legacy ∪ archive ∪ live generation)로 해석한다. 저장 이슈 카드는 저장한 뒤 퇴역한 이슈도 계속 보여 준다.

쿼리 계획은 인덱스를 탄다. 아카이브 읽기는 `idx_archived_issues_updated`를 스캔하고 `LIMIT`으로 일찍 끝나며, 행마다 "이 아카이브 이슈가 라이브인가"를 묻는 프로브는 인덱스 탐색이다(`0017`이 `idx_issue_generation_issues_issue_id`를 추가).

백필(`src/adapters/backfill.ts`)은 시간 슬라이스마다 그 슬라이스의 시계로 결정적 클러스터링을 재생한다(오래된 것부터, 현재∪아카이브에서 시드한 identity chain으로 멱등 upsert). 각 슬라이스 입력은 그 시점의 최신 본문 기사 150개로 근사한다.

안전 계약: 실행 하나는 슬라이스를 최대 120개 처리하고 커서를 `backfill_state`에 저장하므로 긴 구간도 요청 범위를 줄이지 않고 여러 실행에 걸쳐 끝난다. 날짜 경계와 슬라이스 예산은 검증하고, 이슈별 쓰기 그룹은 다른 이슈 문장과 섞지 않는다. 캐시된 요약은 덮어쓰지 않고(새 행은 NULL로 시작해 스케줄 요약기가 채운다), 현재 라이브인 이슈는 아카이브로 복제하지 않고 건너뛴다.

백필은 등록되지 않은 크론 `7 7 7 7 *`로 트리거한다(`wrangler dev --test-scheduled --var PRISM_BACKFILL_LOCAL:1` + `curl "http://localhost:8787/__scheduled?cron=7+7+7+7+*"`). 이 크론은 `wrangler.jsonc` triggers에 없고 `PRISM_BACKFILL_LOCAL`도 `vars`에 없으므로 트리거는 비활성이다.

### 팀 이슈 전용 공개 피드

`PUBLIC_TEAM_ONLY`는 비밀 아닌 Wrangler var다. 값이 `"1"`이면 공개 탐색 목록이 발행된 팀 이슈와 그 소스 기사만 돌려준다. 대상은 `/v1/home`, `/v1/issues`, `/v1/articles` 목록, `/v1/articles/{id}/perspectives`다.

이슈·기사 상세 라우트, 사용자 소유 목록(`/v1/me/*`), `/admin/api/*`는 그대로다. 그래서 옛 링크, QR 코드, 관리자의 크롤러 이슈 보기가 계속 동작한다. 다른 값을 넣으면 크롤링을 포함한 피드로 돌아간다.

AI 전용 크론은 계속 돌고 발행된 팀 이슈는 6시간 창에서 예외이므로, 크롤링을 멈춰도 팀 브리핑은 계속 생성된다. 기존 스위트는 크롤링 포함 계약을 검증하므로 Vitest 런타임은 이 스위치를 기본으로 끄고, 팀 전용 테스트만 요청 단위로 켠다.

## API 레퍼런스

### 공통 규칙

인증이 필요한 라우트는 `Authorization: Bearer <token>`을 요구한다. 토큰이 없거나 잘못되면 `401 {"error":"login_required"}`이고, 관리자 경로는 별도 규칙을 쓴다(아래 Admin API).

잘못된 입력은 보통 `400 {"error":"invalid_input"}`이다. 정렬·필터 오류는 `400 {"error":"invalid_filter"}`로 나뉜다. 목록 응답은 `{items}` 형태다.

요청 본문은 8,192바이트로 제한한다. 피드는 페이지당 20행이고 목록 offset 상한은 10,000이다(초기 계약은 1,000이었다). 관리자 페이징 기본값은 `limit=50&offset=0`, limit은 1–100, offset은 0–10,000이다.

### 상태와 메타

- `GET /health` — 상태 확인.
- `GET /v1/categories` — `{items}`. 활성 분야는 사회, 과학·기술, 교육이다.
- `GET /v1/app/version` — `{latest}`. 비밀 아닌 `LATEST_APP_VERSION` var 값이고, 미설정이면 `null`이다.

### 기사

- `GET /v1/articles` — 쿼리 `category`, `q`, `sort`, `offset`. 페이지당 20행.
- `GET /v1/articles/{id}` — 기사 하나. 재작성 파이프라인 결과가 있으면 `rewrite`(위 3필드 설명 참조)가 붙고, 없으면 `null`이다. 원문 `body`는 어떤 공개 응답에도 없다.
- `GET /v1/articles/{id}/perspectives` — 관점 목록. 팀 전용 피드에서는 발행된 팀 이슈의 소스 기사만 나온다.
- 매핑된 기사의 댓글은 소유 이슈로 해석된다(아래 댓글 절).

### 이슈와 홈

- `GET /v1/issues` — `offset`(상한 10,000). 라이브와 아카이브를 합쳐 이슈 단위로 나누고, 페이지당 이슈 최대 150개다. 항목에 `briefing`과 `updates`가 선택적으로 붙는다.
- `GET /v1/issues/{id}` — 이슈 하나와 파싱한 `briefing`. 기사 `body`는 없다.
- `GET /v1/home` — 쿼리 `category`, `sort`, `offset`, 비회원 `since`.
- `POST /v1/me/home-view` — 인증 필요. 본문은 성공한 첫 페이지 응답이 돌려준 스냅샷 타임스탬프(`snapshot_at`)다.

홈 커서 동작은 API DEC-002와 상위 DEC-010에 기록되어 있다. 계정별 마지막 홈 조회 시각을 저장하고, 모든 이슈의 갱신을 서버에서 세며, 피드 로드가 성공한 뒤에만 커서를 전진시킨다. 커서 POST는 계정별로 단조 증가한다. 추천 이유는 관심사나 분야가 맞을 때만 노출한다. 스키마는 `0009_home_view_cursors.sql`에 있다.

### 인증과 세션

- `POST /v1/auth/register` — 이메일/비밀번호 가입.
- `POST /v1/auth/login` — 로그인.
- `POST /v1/auth/logout` — 로그아웃.
- `POST /v1/auth/anonymous` — 익명 기기 세션(아래 절).

이메일/비밀번호 계정은 제품 결정으로 이메일 소유 확인과 복구를 넣지 않았다. 중복 가입은 409를 돌려주므로 이미 가입된 이메일이 드러난다. 이 계정 열거 트레이드오프는 원래 API와의 동등성을 위해 받아들였다. 이 서비스는 프로덕션 identity provider가 아니라 연구 인프라로 다룬다.

세션 토큰은 32바이트 난수이고 한 번만 돌려준다. 저장은 SHA-256 다이제스트만 하고 24시간 뒤 만료된다. 로그인/가입은 원자적 D1 per-IP 카운터를 공유한다. UPSERT/RETURNING 하나로 900초 고정 창을 증가시키고, 시도 1–15는 허용하고 16번째부터 거부한다. 만료된 IP 행은 요청 처리 중 정리한다.

### 익명 기기와 닉네임

`POST /v1/auth/anonymous`는 `{device_id, nickname}`을 받아 기존 `sessions` 계약의 `{token}`을 돌려준다(prism-api DEC-261116-anonymous-device-identity-2d9c). `device_id`는 `[A-Za-z0-9_-]{16,64}`이고, `nickname`은 trim 뒤 2–12 Unicode 코드 포인트이며 제어/포맷 문자는 거부한다(ZWJ/ZWNJ는 허용).

닉네임은 trim과 Unicode NFC로 정규화하고, 중복 판정은 대소문자를 구분한다. 다른 계정이 이미 가진 새/변경 정규화 닉네임을 보내면 익명 인증이나 `PUT /v1/me/profile`이 `409 {"error":"nickname_taken"}`을 돌려준다. 지금 쓰는 닉네임을 다시 보내거나, 바뀌지 않은 기기 닉네임으로 다시 인증하면 성공한다. 기존 행은 유일 클레임 테이블로 backfill하지 않으므로 레거시 중복 소유자는 이름을 유지한다.

별도 유일 테이블 `nickname_claims`가 새 클레임을 원자적으로 직렬화하고, 레거시 `users.nickname`에 유일 인덱스를 걸지 않는다. 마이그레이션 `0025_nickname_claims.sql`은 댓글마다 작성 시점 닉네임도 스냅샷하며, 기존 댓글은 사용자의 현재 저장 이름으로 backfill한다.

- `GET /v1/nickname/check?nickname=` — `{available, error?, suggestions?}`. suggestions는 사용 가능한 `name+3 digits` 변형 최대 3개다. 익명 인증이나 `PUT /v1/me/profile`의 409에도 `suggestions`가 붙는다.
- 익명 가입은 선택적 `consents` 객체(`terms`, `privacy`, `age14`, `comments`; 보낼 때는 모두 필수)를 받는다. 동의 집합과 `consentVersion`은 `users`에 저장한다(`0034`).

프로필 닉네임(`PUT /v1/me/profile`)은 공개 표시 문자열이고 `users.email`과 분리되어 있다. 기본값은 중립 문자열 `프리즘 사용자`이고, 값은 trim해 1–20 코드 포인트로 제한하며 제어·보이지 않는 포맷 문자를 거부한다(국제 문자와 이모지에 필요한 zero-width joiner는 유지). 댓글, 답글, 프로필 통계, 차단 목록 응답은 `users.nickname`을 직렬화하고 이메일 local part를 절대 쓰지 않는다.

`0015_public_profile.sql`은 nullable `users.nickname` 컬럼과 `user_recommendation_settings` 테이블을 추가했다. 당시 계약은 중복 닉네임을 허용했지만, `0025`의 클레임 테이블이 새 클레임의 중복을 막는다.

### 프로필과 추천

- `GET/PUT /v1/me/interests` — 인증 필요. 관심 분야 목록을 읽고 쓴다. 비인증 호출은 `401 login_required`다.
- `GET/PUT /v1/me/profile` — 인증 필요, `nickname`.
- `GET/PUT /v1/me/recommendation` — 인증 필요, `personalization` 불리언(기본 켜짐).

`personalization`이 꺼지면 추천 피드가 관심사 기반 정렬을 적용하지 않고 모든 항목에서 `recommendation_interest`를 뺀다. `GET /v1/home`은 선언된 `interests`를 그대로 돌려주고, `추천순`/`최신순` 정렬 자체는 바뀌지 않는다.

### 저장

| Method | Path | Auth | 요청 / 응답 | 주요 오류 / 비고 |
| --- | --- | --- | --- | --- |
| GET | `/v1/me/saved` | Bearer | 레거시 `{items: Article[]}` 기사 저장 목록. 명시적으로 저장한 기사 행만 돌려준다 | 401 `login_required`; 기존 기사 클라이언트용 계약 유지 |
| GET | `/v1/me/saved-issues` | Bearer | `{items}` 이슈 단위 저장 카드. `issue_id`, `saved_at`, `is_new`, 브리핑 메타데이터, 소스 기사를 담는다. 매핑되지 않은 레거시 저장 기사는 단일 기사 카드로 남는다 | 401 `login_required`; `is_new`는 이슈 갱신이 저장 시각과 계정의 마지막 홈 조회보다 새로울 때다 |
| POST/DELETE | `/v1/issues/:id/saved` | Bearer | 멱등 이슈 단위 저장 토글. 권위 있는 이슈 저장 카드를 돌려준다 | POST는 현재 이슈/소스가 없으면 404; DELETE는 멱등 |
| GET/POST/DELETE | `/v1/me/saved/:article_id` | Bearer | 레거시 기사 저장/해제 계약 유지. 변경 응답은 `{items: Article[]}`이고 명시적 기사 행만 나열한다 | 알 수 없는 기사 404; 매핑된 기사 저장은 이슈 단위 목록에도 나타난다 |
| GET | `/v1/me/comments` | Bearer | `{items}` 현재 사용자의 삭제되지 않은 댓글과 이슈 제목, 반응/답글 상태, 최신순 | 401 `login_required`; 최대 100개; 다른 사용자 댓글은 노출하지 않는다 |
| GET/POST | `/v1/me/thoughts` | Bearer | GET은 비공개 기록, POST는 레거시 `{body,article_id?}` 또는 M01 `{issue_id,q1,q2_text,q3}` | 400 필드/선택/길이 오류; 구조화 POST는 201, 레거시 응답은 200; M01 기록에 `is_private:true`와 동적 `q1_options` |
| PATCH/DELETE | `/v1/me/thoughts/:id` | Bearer, 소유자만 | PATCH는 M01 필드(또는 레거시 body만) 수정, DELETE는 기록 삭제 | 400 필드/길이 오류; 없거나 소유자가 아니면 404; 수정 시 `updated_at` 변경 |

### 댓글

댓글 스레드 모델(Phase 5 계약)은 가산적이다. `comments.issue_id`가 기존 테이블을 쓰고, `article_id`는 레거시 기사 엔드포인트용으로 남는다. 기존 매핑 댓글은 `0011_comments_issue_backfill.sql`이 `issue_articles`를 거쳐 backfill하고, `0012_comments_edited_at.sql`이 nullable `edited_at`을 추가하며 PATCH가 값을 넣는다. `GET /v1/articles/:id/comments`도 계속 지원한다.

관련 스키마는 다음 마이그레이션에 있다.

| Migration | Purpose |
| --- | --- |
| `0009_home_view_cursors.sql` | 홈 조회 커서 |
| `0010_comments_threads.sql` | `issue_id`, 스레드, 반응, 신고, 차단, AI 캐시 |
| `0011_comments_issue_backfill.sql` | 기존 기사 댓글을 `issue_articles`로 매핑 |
| `0012_comments_edited_at.sql` | 목록/스레드 응답이 돌려주는 nullable 수정 시각 |

| Method | Path | Auth | 요청 / 응답 | 주요 오류 / 비고 |
| --- | --- | --- | --- | --- |
| GET | `/v1/issues/:id/comments?sort=latest\|reactions\|diverse&tone_filter=true\|false` | 선택 Bearer; 잘못된 Bearer는 401 | `{items}`에 작성자, `edited_at`, 반응/답글 수, 루트당 가장 오래된 답글 최대 2개 | `400 invalid_filter`; 로그인 뷰어에게는 차단 작성자와 답글을 뺀다; diverse는 캐시된 의견 지도 그룹을 교차 배치하고 `cluster`를 더하며 캐시가 없으면 latest로 돌아간다 |
| POST | `/v1/issues/:id/comments` | Bearer 필수 | `{body,parent_id?}`; 본문 1–1,000자였고 DEC-261210 이후 500자다; 201 댓글; 답글 깊이는 1 | `400 invalid_input`, `401 login_required`, `404 not_found` |
| GET | `/v1/articles/:id/comments?sort=...&tone_filter=...` | 매핑 기사는 선택 Bearer; 매핑되지 않은 레거시 경로는 기존 인증 동작 유지 | 기존 기사 URL 계약; 매핑 기사는 소유 이슈로 해석 | 같은 정렬/필터 오류; 호환용 유지 |
| POST | `/v1/articles/:id/comments` | Bearer 필수 | `{body,parent_id?}`; 매핑 이슈나 레거시 기사 저장으로 위임 | `400 invalid_input`, `401 login_required`, `404 not_found` |
| PATCH | `/v1/comments/:id` | Bearer 필수, 작성자만 | `{body}`; `edited_at`이 붙은 댓글 반환 | 없거나 삭제됐거나 소유자가 아니면 404; 잘못된 본문 400 |
| DELETE | `/v1/comments/:id` | Bearer 필수, 작성자만 | 답글이 남으면 soft delete, 아니면 행 삭제 | 없거나 소유자가 아니면 404 |
| GET | `/v1/comments/:id/replies` | 선택 Bearer; 잘못된 Bearer는 401 | `{items}` 오래된 순, `edited_at` 포함 | 차단 작성자의 답글은 뺀다 |
| POST | `/v1/comments/:id/reactions` | Bearer 필수 | 사용자별 전구 토글; `{reacted,count}` | 유일 키 `(comment_id,user_id)` |
| POST | `/v1/comments/:id/report` | Bearer 필수 | `{reason,note?,block_user?}`; note ≤500자 | reason은 욕설·비하, 혐오 표현, 인신공격·괴롭힘, 허위 정보, 스팸·광고, 개인정보 노출, 기타 중 하나; 잘못된 입력 400 |
| POST | `/v1/users/:id/block` | Bearer 필수 | 본문 없음; 대상 차단 | 자기 자신/알 수 없는 대상 거부; 차단 콘텐츠는 서버에서 필터 |
| GET | `/v1/users/:id/profile-stats?article_id=:articleId` | Bearer 필수 | 개수와 마지막 활동만; 사용자 댓글 목록은 돌려주지 않는다 | 서로 차단한 사용자 사이에서는 프로필을 숨긴다; 기사 매핑이 없으면 이슈 수 0 |
| GET | `/v1/me/blocks` | Bearer 필수 | 뷰어가 차단한 계정 `{count}` | 설정 차단 목록 UI는 Phase 5 범위가 아니다 |
| POST | `/v1/ai/tone-check` | Bearer 필수 | `{body}`; 캐시한 플래그/이유/교정 텍스트/fallback | 1–1,000자; 공유 예산, 규칙 fallback |
| POST | `/v1/ai/toned-rewrite` | Bearer 필수 | `{body}`; `{ok,toned,fallback}`; 게시하지 않는다 | 1–1,000자; 공유 예산, 규칙 fallback |
| POST | `/v1/ai/suggestions` | Bearer 필수 | `{article_id}`; 질문, 다음 문구, M07 문구, fallback 표시 | 이슈 맥락은 서버가 해석; 공유 예산/캐시; 규칙/고정 fallback |

댓글 톤 검사, 교정, 토론 질문은 기존 OpenRouter 어댑터를 호출하고 기사/이슈 요약과 D1 UTC 월 soft-cost 원장을 공유한다(DEC-007). 선택적 `SUMMARY_MONTHLY_CAP_MICROS` 상한이 여기에도 걸린다(미설정=무제한). 댓글 요청은 `comment_ai_cache`에 캐시하고, 상한에 닿거나 provider 출력/오류를 쓸 수 없으면 결정적 금지어/교정 규칙과 고정 질문/연결 문구를 돌려준다. 상한은 provider 청구 보장이 아니라 soft 상한이다. 프롬프트 내용은 신뢰하지 않는 데이터로 구분하고 출력은 길이/스키마를 검사하며, 질문 검증은 흔한 예/아니오 어미를 거부한다.

`POST /v1/ai/comment-draft`는 `{issue_id, body}`를 받아 `{draft: string | null}`을 돌려주고 이미 설정한 `OPENROUTER_MODEL`을 쓴다. provider 실패, 키 없음, 예산 소진은 정상적인 `null` 응답이고 캐시하지 않는다. 앱은 사용자가 쓴 글을 유지하고 게시는 사용자가 시작한다.

DEC-261210 데모 정렬 이후 댓글 본문은 500자이고, 1분 안에 여섯 번째 댓글을 쓰면 `429 {"error":"rate_limited"}`다(서버는 사용자별 최근 1분 댓글 5개까지 허용). `fromDraft`/`draftEdited`도 저장한다.

### 생각 기록

생각 기록은 `POST/GET /v1/me/thoughts`, `PATCH/DELETE /v1/me/thoughts/:id`로 다룬다(위 저장 표). Phase 7에서 추가한 M01 구조는 `{q1:{kind,value}|null,q2_text,q3:{kind,value}}`를 보존한다. 사용자 답변은 범위가 제한되고 Q2는 ≤500 Unicode 문자이며, 선택 값은 그 이슈의 구조화 관점 키워드와 "아직 모르겠어요"(Q1) 또는 허용된 Q3 선택지로 검증한다. 기록은 비공개이고 목록/수정/삭제는 소유자 범위다. 레거시 `{body,article_id?}` 생각 쓰기와 기사 저장 라우트도 계속 지원한다.

마이그레이션 `0014_activity_briefing.sql`은 저장/생각 기록에 nullable `issue_id`를 더하고, `article_id`를 다시 쓰지 않고 `issue_articles`를 거쳐 매핑 기사 행을 backfill한다. 매핑되지 않은 레거시 행은 기존 기사 연결로 계속 쓸 수 있다. 같은 마이그레이션이 구조화 비공개 M01 답변 필드와 이슈 생성 행의 캐시된 구조화 브리핑 JSON도 추가한다.

### 생각 정리 v2와 AI 사고 흐름

새 이슈 브리핑은 `briefing.thought_start: {question, issues}`를 담는다. 질문은 그 이슈에 맞는 한국어 해요체 한 문장이고 `요?`로 끝난다. `issues`는 서로 다른 라벨 정확히 4개이고 각 라벨은 Unicode 32자 이하다. 오래된 Worker가 캐시한 브리핑은 이 필드를 `null`로 파싱한다.

두 AI 라우트는 `Authorization: Bearer <token>`을 요구하고, 설정한 OpenRouter 모델/fallback과 공유 월 요약 예산을 쓴다. provider 실패, 잘못된 출력, 예산 실패는 `fallback: true`가 붙은 결정적 fallback 내용을 돌려주고, 성공한 생성은 `fallback: false`다. 사용자가 명시적으로 저장하기 전까지 API는 답변을 저장하지 않는다.

- `POST /v1/ai/thought-next`
  - 2단계 요청: `{"issue_id":42,"step":2,"answers":{"step1":{"kind":"choice","value":"시험의 공정성"}}}`.
  - 3단계 요청: `{"issue_id":42,"step":3,"answers":{"step1":{"kind":"choice","value":"시험의 공정성"},"step2":{"keywords":["평가 기준"],"text":"과정을 함께 봐야 해요.","clue":null}}}`. `clue`는 고른 사고 단서이거나 `null`이고, `"아직 모르겠어요"` 2단계 선택에서만 유효하다.
  - 응답: `{"step":2,"question":"...요?","keywords":["...","...","..."],"clues":["...","...","..."],"fallback":false}`. `question`은 최대 200자, 키워드 라벨은 최대 32자, 단서 라벨은 최대 64자이고, 각 목록은 서로 다른 문자열 정확히 3개다.
- `POST /v1/ai/thought-draft`
  - 요청: `{"answers":{"step1":{"kind":"choice","value":"시험의 공정성"},"step2":{"keywords":["평가 기준"],"text":"과정을 함께 봐야 해요.","clue":null},"step3":{"keywords":["설명 능력"],"text":"학생이 풀이를 말하면 좋겠어요."}}}`.
  - 응답: `{"draft":"...","source":"ai|template","form":1,"fallback":false}`. draft는 최대 1,000 Unicode 문자다. `form`은 다섯 데모 폼 중 하나(`src/core/draft-forms.ts`)이고, 서버가 요청 폼을 해석해 AI 실패 시 같은 폼의 템플릿을 `source:"template"`으로 돌려준다. 생성 입력은 이 답변뿐이고 브리핑 사실은 넣지 않는다.
- 오류: `401 {"error":"login_required"}`, `400 {"error":"invalid_input"}`, `404 {"error":"not_found"}`. AI/예산/provider 실패는 HTTP 200에 `fallback:true`로 남는다.
- `POST /v1/me/thoughts`는 기존 payload를 그대로 받거나 `{ "issue_id":42, "thought_v2":{"answers":{...},"draft":"..."}}`를 받는다. v2 기록을 고치려면 `PATCH /v1/me/thoughts/{id}`에 같은 완전한 v2 payload를 보낸다. 생성 때와 같은 검증 뒤 답변과/또는 draft를 교체하고 갱신된 `thought_v2`와 `body`를 돌려준다. v2 기록에 레거시 수정 payload를 보내면 v2 데이터를 지우거나 어긋나게 두지 않고 `400 invalid_input`으로 거부한다. 레거시 v1 기록은 기존 수정 동작을 유지한다. `GET /v1/me/thoughts`는 레거시 필드를 유지하면서 `thought_v2`(또는 `null`)를 더한다. 마이그레이션 `0026_thought_flow_v2.sql`이 전체 답변과 수정 가능한 draft를 비공개 JSON 컬럼에 저장한다. 기존 앱과 payload는 계속 지원된다.
- `POST /v1/me/thoughts`는 `{issue_id, mode: "comment_draft"|"private"|"skipped", answers, draft_initial, draft_final, draft_source, draft_form}`도 받는다. skipped 행은 저장하고 활동에서 숨긴다. 기존 `thought_v2` payload도 지원한다.

`POST /v1/ai/thought-draft`는 `form`으로 다섯 폼을 지원하고 응답에 `source`와 `form`을 더한다. 앱은 6초를 기다린 뒤 자체 템플릿으로 넘어가므로 느린 provider가 하드 실패가 되지 않는다.

흐름 하나를 끝내면 provider 요청이 3회(2단계, 3단계, draft)이고 각각 $0.04 상한이라 보수적 최대치는 흐름당 $0.12다. 브리핑 생성 시점의 1단계 생성은 여기서 제외한다.

DEC-261202-feedback-round 피드백 라운드 이후 팀 이슈는 `thought_flow`를 실을 수 있고, 이는 `team_issues.thought_flow_json`(마이그레이션 `0030`)에 저장된다. 모양은 `{question, issues[4], step2: {<issue>|"아직 잘 모르겠어요": {question, keywords[3], clues[3], next: {<keyword>|<clue>|"아직 모르겠어요": {question, keywords[3]}}}}, step3_clues[3]}`다. 값이 있으면 `thought_start`와 `/v1/ai/thought-next`(`source: "authored"`)가 그 값에서 나온다. 없으면 AI 단계가 `src/core/thought-authored.ts`의 품질 규칙을 적용하고, 기본 단계 전에 한 번 재시도한다.

- `POST /v1/ai/thought-why` — `{answers}` → `{question, hints[3], fallback}`.
- `POST /v1/ai/thought-polish` — `{text}` → `{text, changed, fallback}`. 교정은 맞춤법과 연결어로 제한하고, 사용자의 말 대부분이 살아남지 못하면 원문을 돌려준다.

### 의견 지도

의견 지도(Phase 6)는 공개 이슈 댓글만 쓴다(삭제 댓글과 뷰어가 차단한 댓글은 제외). 공개 댓글 15개 이상, `기타`가 아닌 그룹 2개 이상, 돌려주는 그룹마다 댓글 3개 이상이 필요하다. 더 작은 AI 생성 그룹은 AI가 만든 `기타` 그룹으로 합치고, 잘못된 출력은 키워드/규칙 기반 그룹으로 고쳐 쓰지 않고 거부한다.

캐시된 분석은 마지막 성공 분석 뒤 공개 댓글이 추가되거나 수정됐고 그 분석에서 최소 1분이 지났을 때만 다시 만든다. 삭제, 관리자 숨김, 뷰어 차단은 재생성을 트리거하지 않는다. AI 요청은 기존 D1 UTC 월 공유 예약/원장을 쓴다(`SUMMARY_MONTHLY_CAP_MICROS` 상한, 미설정=무제한). 상한이거나 provider 실패면 이전 캐시 결과를 주거나, 유효한 캐시가 없으면 `unavailable`을 돌려준다. 스키마는 `0013_opinion_map.sql`에 있다.

| Method | Path | Auth | 요청 / 응답 | 주요 오류 / 비고 |
| --- | --- | --- | --- | --- |
| GET | `/v1/articles/:id/opinion-map?comments_offset=0` | 선택 Bearer; 잘못된 Bearer는 401 | `{state,header,public_comment_count,analyzed_at,groups,comments,has_more_comments,cached}`; 그룹마다 id/name/count/percent/core claim/reasons/comment IDs/mine/my comment | 15개 미만이면 `state=insufficient`에 댓글 20개 페이지; 유효 캐시가 없고 생성도 끝낼 수 없으면 `state=unavailable`; 잘못된 offset 400, 매핑 이슈 없음 404 |
| GET | `/v1/articles/:id/opinion-map/intersection?group_a=&group_b=&page=1` | 공개 | `{group_a,group_b,common_points,divergence,page,pages,none}`; 페이지당 공통점 2개 | 잘못된 group/page 400; 모르는 그룹 쌍이나 분석 없음 404; 없는 데이터를 키워드 규칙으로 만들지 않는다 |
| POST | `/v1/comments/:id/opinion-map-correction` | Bearer 필수, 댓글 소유자만 | `{requested_group: string|null}`; `comment_reports`에 `comment_id`, 현재 그룹, 요청 그룹/없음을 저장 | 201 저장; 잘못된 그룹 400; 소유자가 아니거나 매핑되지 않았거나 캐시에 없으면 404; 자동 재분류는 하지 않는다 |

데모 정렬 계약은 그룹 3–5개(기본 4), 그룹당 댓글 3개 이상, 이름 2–10자, 이유 2–3개, 교집합 0–3개이고 남는 댓글은 가장 큰 그룹에 둔다. 재생성은 보이는 서명(id + 수정 시각, 삭제/숨김 포함)을 따르고, 120초 잠금을 걸며, 실행 중 집합이 바뀌면 한 번 다시 실행한다.

의견 지도 응답은 `common_ground: [{point, comment_count, group_count, group_ids}]`(0–2개 포인트)를 더한다(DEC-261202-feedback-round). 포인트는 서로 다른 그룹 2개 이상에서 인용된 댓글이 있어야 한다.

### 부스 모드

앱의 이벤트 부스 흐름(`?issue=<id>&booth=1`)은 익명 세션, 이슈, 댓글, 의견 지도, v2 생각 라우트를 재사용한다. 부스 전용 쓰기는 두 개뿐이고 둘 다 `Authorization: Bearer <token>`과 공개 이슈 id를 요구한다(없으면 `401 login_required` / `404 not_found`). 선물 라우트는 없다.

- `GET /v1/booth/{issueId}/me` → `{"survey_at":1764633600}` 또는 `{"survey_at":null}`.
- `POST /v1/booth/{issueId}/survey` — `{"answers":{"q1":4,"q6":"고쳐서 썼다","q10_other":"","q11":"좋아요"}}` → `{"submitted_at":…}`. 키는 `q<1–2 digits>` 또는 `q<n>_other`(1–24개), 값은 1–5 정수 또는 500자 이하 문자열이다. 문항 문구는 앱에 있다. 다시 제출하면 답변을 교체하고 첫 제출 시각은 유지한다.
- `POST /v1/booth/{issueId}/events` — `{"events":[{"step":"briefing","action":"chip","value":"수험생"}]}` → `{"accepted":1}`. 1–20행이고 `step`/`action`은 소문자 `[a-z0-9_]{1,32}` 토큰, `value`는 200자 이하다. 기록 전용이며 공개 API가 읽지 않는다.

마이그레이션 `0029_booth_mode.sql`이 비공개 `booth_surveys`와 `booth_events` 테이블을 추가한다(DEC-261202-booth-mode).

### 활동 이벤트

`POST /v1/events`(인증 필요)는 `{events:[{article?,step,action,value}]}`를 받는다. 1–30행이고 `app_events`에 저장한다.

### 브리핑 구조 필드

새로 만든 브리핑은 기존 `briefing` 객체에 다음 필드를 더한다. 이슈 수준 `summary`와 브리핑 `body`, `unconfirmed`, `perspectives`, `concerns`, `related`(내부 `related_refs`로 고른다)는 그대로다.

```json
{
  "summary": "이슈 핵심 요약",
  "briefing": {
    "body": ["기존 본문 항목"],
    "unconfirmed": [],
    "perspectives": [],
    "concerns": [],
    "related": [],
    "question": "일하는 날을 줄이면 무엇을 얻을 수 있을까요?",
    "facts": ["정부가 근로시간 조정 방안을 발표했어요.", "업종별 논의가 다른 부처로도 번지고 있어요.", "정부는 적용 범위를 다시 확인하고, 최근 통계와 현장 의견을 함께 살펴보기로 했어요."],
    "impacts": [
      {"situation":"직장인","change":"쉬는 날이 늘 수 있어요.","worry":"업무량이 유지되면 부담이 커질 수 있어요.","unknown":"적용 일정은 아직 정해지지 않았어요."},
      {"situation":"아르바이트생","change":"근무 일정이 달라질 수 있어요.","worry":"근무 시간이 줄면 수입이 줄 수 있어요.","unknown":"단시간 근로자 적용 여부는 아직 정해지지 않았어요."},
      {"situation":"자영업자","change":"운영 시간이 바뀔 수 있어요.","worry":"인력 배치에 부담이 생길 수 있어요.","unknown":"업종별 지원 여부는 아직 정해지지 않았어요."}
    ]
  }
}
```

검증: `question`은 `-ㄹ까요?` 추측형 한 문장 ≤160자다. `까요?` 앞 음절이 ㄹ로 끝나야 하므로 `~할까요?`, `~일까요?`, `~있을까요?`이고, `~해요?` 같은 평서 의문문은 쓰지 않는다. 새 `facts`는 순서가 있는 세 항목(사건, 확인된 확산, 현재 대응)이고 각각 간결한 근거 기반 해요체 한 문장을 요청한다(검증기: 한두 문장, ≤300자). 캐시된 두 항목 브리핑은 재생성 없이 제공하며 팀 이슈도 마찬가지다. `fact_titles`는 제목이 사실과 1:1로 맞을 때만 돌려준다.

`impacts`는 서로 다른 이해관계자 라벨 3–4개(≤32자, 각각 `수험생`, `이미 합격한 사람`, `시험을 앞둔 학생` 같은 사람/집단 표현이고 주제·기관·숫자·문장이 아니다)이고, 각 라벨에 `change`, `worry`, `unknown` 해요체 문장을 하나씩 ≤240자로, 그 이해관계자 입장에서 쓴다. `thought_start.question`은 기존 단문 `요?` 규칙을 유지한다. 정책 발표와 공식 통계를 소스로 우선하고, 뒷받침 없는 규칙·숫자를 지어내지 않는다. 기존 body/perspective/concern/related 제한은 그대로다. 브리핑 요청 입력 상한은 48,000 UTF-8 바이트다.

캐시된 브리핑은 느슨한 읽기 규칙을 유지하므로 이 계약 전에 만든 행도 계속 읽힌다(평범한 `~해요?` 질문, 주제 칩, 한 문장 사실; `parseCachedBriefing`은 문단당 한두 문장을 받는다). 없는 가산 필드는 `null`로 직렬화되어 클라이언트가 fallback을 보여 줄 수 있다.

브리핑 생성은 소스 본문을 서버 측 AI 프롬프트 안에서만 쓰고, 정확한 소스 id, 엄격한 스키마/로컬 검증, 기존 UTC 월 예약 원장(`SUMMARY_MONTHLY_CAP_MICROS` 상한, 미설정=무제한)을 쓴다. 저장한 브리핑 캐시는 응답 직렬화 전에 현재 이슈 소스와 관련 후보 id allowlist로 다시 검증한다. 잘못된 출력, 상한 소진, provider 실패는 `briefing_data`를 null로 두거나 이전 캐시를 유지하고, API 응답에는 원문 소스 본문이 절대 들어가지 않는다.

### 공지

- `GET /v1/notices` — 공개, 인증/본문 없음. `200 {"items":[{"id":1,"title":"점검 안내","body":"...","pinned":0,"created_at":2,"updated_at":3}]}`. 발행된 것만 최신순, 일반 공개 CORS. 지원하지 않는 메서드/경로는 `404 not_found`.
- 공지 행은 `created_at DESC,id DESC`로만 정렬한다(선택적 pinned 플래그는 메타데이터일 뿐이다). API 결정이 이전 정적 앱 공지 소스를 대체하며, prism-app에서 공지를 가져와 렌더링하는 것은 별도 앱 변경이다. 관리자 공지 관리는 아래 Admin API에 있다.

## Admin API

별도 `prism-admin` Worker가 Cloudflare Service Binding으로 JSON 라우트를 호출하고 `Authorization: Bearer <ADMIN_TOKEN>`을 보낸다. `ADMIN_TOKEN`은 Worker secret이고 상수 시간으로 비교한다. 미설정이면 모든 관리자 라우트가 `404 {"error":"not_found"}`를 돌려주고, 설정됐는데 Bearer가 없거나 틀리면 `401 {"error":"unauthorized"}`다. 여기서 관리자 HTML은 제공하지 않는다. 관리자 Worker는 Service Binding을 쓰므로 그 origin을 `PRISM_CORS_ORIGIN`에 넣지 않는다.

따로 적지 않으면 관리자 라우트는 JSON을 돌려주고 잘못된 쿼리/본문 필드에 `400 {"error":"invalid_input"}`을 쓴다. 모든 변경은 `actor:"ADMIN"`으로 `admin_audit_log`에 남긴다. 페이징 기본값은 `limit=50&offset=0`, limit은 1–100, offset은 0–10,000이다.

### 댓글 모더레이션

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/comments?status=recent&limit=50&offset=0` | `status=recent`(기본) 또는 `reported`; `reported`는 미해결 신고가 하나 이상 있는 댓글만 | `200 {"items":[{"id":1,"issue_id":2,"article_id":3,"parent_id":null,"author_id":4,"body":"...","created_at":123,"deleted_at":null,"admin_hidden_at":null,"reports":[{"reason":"스팸·광고","note":null,"created_at":124}]}]}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/comments/{id}/hide` | 본문 없음 | `200 {"status":"ok","hidden":true}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/comments/{id}/unhide` | 본문 없음 | `200 {"status":"ok","hidden":false}` | `401 unauthorized`; `404 not_found` |
| DELETE | `/admin/api/comments/{id}` | 본문 없음; 답글이 없으면 hard delete, 있으면 tombstone | `200 {"status":"ok"}` | `401 unauthorized`; `404 not_found` |

숨긴 댓글은 관리자 데이터에는 남지만 공개 댓글/답글 목록, 보이는 개수, 의견 지도 입력에서 빠진다. 숨김 해제는 삭제 전까지 되돌릴 수 있다.

### 대시보드, 신고, 사용자

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/dashboard` | 본문 없음 | `200 {"day":{"date":"2026-11-23","time_zone":"Asia/Seoul","signups":1,"comments":2,"reports":1},"open_reports":3,"issues":{"live":4,"archived":5,"team_published":2,"team_draft":1,"hidden":1},"ai_spend":{"month":"2026-11","spent_micros":12345},"last_scheduled_run":{"started_at":1,"finished_at":2,"status":"ok","summary":{"clusters":4}}}`; 첫 보존 실행 전에는 run summary가 `null` | `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/reports?limit=50&offset=0` | 미해결만; 페이징 | `200 {"items":[{"id":1,"comment_id":2,"reporter_id":3,"reason":"스팸·광고","note":null,"block_user":0,"created_at":4,"resolution":null,"resolved_at":null,"resolved_by":null,"body":"...","comment_author_id":5,"issue_id":6}]}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/reports/{id}/resolve` | `{"resolution":"processed"}` 또는 `{"resolution":"rejected"}` | `200 {"status":"ok","resolution":"rejected","resolved_by":"ADMIN"}`; 처리된 행은 두 미해결 신고 목록에서 사라진다 | `400 invalid_input`; `401 unauthorized`; 없거나 이미 처리했으면 `404 not_found` |
| GET | `/admin/api/users?q=&limit=50&offset=0` | 선택 `q`(≤100자; id, 닉네임, 이메일 부분 문자열); 페이징 | `200 {"items":[{"id":1,"nickname":"...","email":"...","created_at":2,"suspended_at":null,"suspension_reason":null,"suspended_until":null}]}`; 비밀번호 해시와 세션 토큰은 절대 돌려주지 않는다 | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/users/{id}` | 본문 없음 | `200 {"item":{"id":1,"nickname":"...","email":"...","created_at":2,"suspended_at":null,"suspension_reason":null,"suspended_until":null,"comments":[{"id":3,"issue_id":4,"article_id":5,"parent_id":null,"body":"...","created_at":6,"edited_at":null,"deleted_at":null,"admin_hidden_at":null}]}}`; 최신 댓글 최대 100개 | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/users/{id}/suspend` | `{"reason":"optional, ≤240 chars","until":1790000000}`; 두 필드는 생략/null 허용; `until`은 미래 Unix 초 | `200 {"status":"ok","suspended":true,"suspended_until":1790000000}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/users/{id}/unsuspend` | 본문 없음 | `200 {"status":"ok","suspended":false}` | `401 unauthorized`; `404 not_found` |

정지된 계정은 댓글/답글 생성·수정·삭제, 댓글 신고, 의견 지도 정정, 생각 생성·수정·삭제를 할 수 없다. 이런 쓰기는 `403 {"error":"user_suspended"}`를 돌려준다. 배포된 앱은 알 수 없는 403 코드를 일반 요청 실패 메시지로 매핑한다. `user_suspended`는 위에서 설명한 별도 403 오류다.

### 운영 도구 라우트

데모 웹 정렬(DEC-261210)이 관리자용 운영 라우트를 더했다. 모두 `ADMIN_TOKEN` 검증을 거치는 JSON 라우트다.

- `GET /admin/api/overview` — 운영 개요 JSON.
- `POST /admin/api/issues/:id/regenerate-map` — 팀 이슈의 캐시된 의견 지도 분석과 잠금을 지워 다음 읽기에서 다시 만들게 한다. `200 {"status":"ok","action":"regenerate-map","started":true}`, 이슈가 없으면 `404 not_found`.
- `GET /admin/api/export?table=participants|comments|thoughts|events|users` — 테이블별 CSV export. 지원하지 않는 table은 `400 invalid_input`.

### 크롤러 이슈 모더레이션

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/crawled-issues?q=&limit=50&offset=0` | 선택 제목 부분 문자열 `q`(≤120자); 라이브·아카이브 풀; 페이징 | `200 {"items":[{"id":1,"title":"...","category":"사회","updated_at":2,"live":1,"hidden_at":null,"pinned_position":null}]}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/hide` | 본문 없음 | `200 {"status":"ok","action":"hide"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/unhide` | 본문 없음 | `200 {"status":"ok","action":"unhide"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/pin` | 본문 없음; 고정 크롤러 이슈 최대 3개; 고정 순서는 삽입 순서 | `200 {"status":"ok","action":"pin"}` | `401 unauthorized`; `404 not_found`; `409 {"error":"pin_limit"}` |
| POST | `/admin/api/crawled-issues/{id}/unpin` | 본문 없음 | `200 {"status":"ok","action":"unpin"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/regenerate-briefing` | 본문 없음; `briefing_data`와 그 이슈의 `summary_backoff` 행을 지워 기존 스케줄 요약기가 재시도하게 한다 | `200 {"status":"ok","action":"regenerate-briefing"}` | `401 unauthorized`; `404 not_found` |

숨김/고정 메타데이터는 안정적인 크롤러 `issue_id`로 키를 잡고 라이브 생성/아카이브 이동과 무관하다. 숨긴 이슈는 공개 홈/이슈/상세와 의견 지도 경로에서 빠진다(상세/의견 지도는 404로 해석). 고정은 일반 홈/목록 정렬보다 앞에 오고, 숨긴 이슈는 관리자 결과에는 남는다.

### 팀 이슈 발행

팀 이슈는 크롤러 생성/아카이브와 분리된 `team_issues`/`team_issue_sources`에 저장한다. 기존 행은 `published`로 마이그레이션하고 새로 만든 이슈는 `draft`가 기본이다. 소스 링크는 기존 Article 행과 공개 이슈/피드 `articles`를 재사용한다. 초안은 모든 공개 팀 이슈 읽기에서 빠진다.

이슈 JSON(POST와 전체 교체 PUT):

```json
{
  "category": "사회",
  "title": "운영 등록 이슈",
  "summary": "요약",
  "body": "본문",
  "image_url": "https://example.org/image.jpg",
  "image_attribution": "공공누리 제1유형, 기관 제공",
  "thought_chips": {"important":["중요하게 보는 점"],"opposing_concerns":["다른 입장의 우려"]},
  "sources": [{"provider":"기관명","title":"자료 제목","published_at":"2026-11-23T09:00:00Z","url":"https://example.org/source","attribution":"기관명, 자료 제목, 2026-11-23"}]
}
```

검증: category는 API 분야 여덟 개 중 하나, title ≤160, summary ≤1000, body ≤32,000 Unicode 코드 포인트. `image_url`은 null 또는 자격 증명 없는 HTTP(S) URL ≤2048자이고 image attribution은 null 또는 ≤240자이며, 이미지 필드는 둘 다 null이거나 둘 다 있어야 한다. `thought_chips`는 `important`와 `opposing_concerns`를 정확히 가지고 각각 비어 있지 않은 ≤120자 문자열 최대 8개다. sources는 1–8개이고 provider ≤80, title ≤300, 파싱 가능한 `published_at`(≤64자), 자격 증명 없는 HTTP(S) URL ≤2048, attribution ≤240이다. 중복 소스 URL은 거부한다. 선택적 POST `status`는 `draft|published`다.

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/issues` | 본문 없음 | `200 {"items":[TeamIssue]}` 초안 포함, 최신 수정순; 각 항목에 `status` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues` | 위 TeamIssue JSON; 선택 `status`, 기본 `draft` | `201 {"item":TeamIssue}`; 항목에 `id`, `created_at`, `updated_at`, `status`가 붙고 소스에 `article_id`가 붙는다 | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/issues/{id}` | 본문 없음 | `200 {"item":TeamIssue}` 초안 상태 포함 | `401 unauthorized`; `404 not_found` |
| PUT | `/admin/api/issues/{id}` | 위 전체 TeamIssue JSON(부분 patch 아님; status는 그대로) | `200 {"item":TeamIssue}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues/{id}/publish` | 본문 없음 | `200 {"status":"published"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues/{id}/unpublish` | 본문 없음 | `200 {"status":"draft"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues/{id}/regenerate-briefing` | 본문 없음; 발행된 팀 이슈만; 캐시 브리핑을 stale로 표시(`briefing_stale_token`)하고 `team_issue` backoff 행을 지운다; 다음 성공 생성까지 이전 브리핑은 공개 상태로 남는다 | `200 {"status":"ok","action":"regenerate-briefing"}` | `401 unauthorized`; `404 not_found` |
| DELETE | `/admin/api/issues/{id}` | 본문 없음; 소스 링크와, 관리자 소스 경로가 소유하고 더 이상 참조되지 않는 소스 Article 행만 지운다 | `200 {"status":"ok"}` | `401 unauthorized`; `404 not_found` |

발행된 팀 이슈는 크롤러 이슈와 같은 스케줄 AI 단계로 AI 브리핑을 받는다. 같은 프롬프트/스키마, 로컬 검증, OpenRouter 어댑터, UTC 월 예약 원장, `summary_backoff`(backoff 종류 `team_issue`)를 쓴다. 프롬프트 입력은 관리자가 쓴 summary와 body, 소스 제목과 provider이고, `source_ref` 값은 팀 이슈 소스의 `article_id`다. 두 크론 모두 실행마다 발행 팀 이슈용 대상 슬롯 하나를 크롤러 이슈 할당과 별개로 예약한다. 생성한 브리핑은 `team_issues.briefing_data`/`briefing_model`에 캐시한다.

전체 교체 `PUT /admin/api/issues/{id}`는 이 캐시를 절대 지우지 않는다. summary, body, 소스 목록(URL, title, provider, 순서)이 바뀌면 새 `briefing_stale_token`을 설정하고 `team_issue` backoff 행을 지우며, title·image·chip·thought-flow 수정은 브리핑을 건드리지 않는다. 스케줄 단계는 브리핑이 NULL이거나 stale인 발행 행을 고르고, 읽은 토큰으로 쓰기를 가드하므로 더 새 수정과 경쟁한 생성은 버려지고 행은 due로 남는다. provider·검증·예산 실패면 이전 브리핑이 공개 상태로 남는다(DEC-261209-team-briefing-authored-5d1e).

관리자는 `authored_briefing: {question, impacts, facts, fact_titles, related}`(정확히 이 키들; null 필드는 AI라는 뜻)도 보낼 수 있다. 값은 공개 투영 규칙을 통과해야 한다. question은 한 문장, 물음표 하나, `요?`로 끝나고 ≤160자다. impacts는 `{situation,change,worry,unknown}` 해요체 행 3–4개이고 서로 달라야 한다. facts는 해요체 문단 1–3개 ≤300자에 선택적 같은 길이 `fact_titles` ≤60자다. related는 ≤8개 `{url,image_url,video_url}`이고 URL은 제출한 소스나 본문이 있는 같은 분야 공개 기사 중 하나다. 잘못된 입력은 `400 {"error":"invalid_briefing","detail":"<Korean message>"}`를 돌려준다.

이 override는 `team_issues.briefing_authored_json`에 관련 항목을 기사 스냅샷으로 해석해 저장하고, 생성기는 절대 쓰지 않으며, 공개 투영에서 해당 AI 필드를 대체한다. PUT에서 키를 빼면 저장된 override를 유지하고 `null`은 지운다. 마이그레이션 `0033_team_briefing_authored.sql`이 두 컬럼을 추가하므로, 이 컬럼을 쓰는 빌드보다 먼저 적용한다.

공개 투영은 캐시 브리핑이 팀 이슈의 현재 소스 `article_id`와 빈 관련 후보 집합에 대해 여전히 검증될 때만 그 캐시를 쓴다. 아니면 관리자가 쓴 summary, body, thought chips로 만든 결정적 브리핑으로 돌아간다. 팀 응답은 `summary`, `body`, `thought_chips`, `kind:"team"`, `ai_generated:false`를 그대로 유지한다. 초안 팀 이슈는 절대 생성하지 않는다.

팀 이슈는 기존 댓글 라우트로 댓글을 받는다. `GET`/`POST /v1/issues/{id}/comments`가 팀 이슈를 직접 해석하고, `/v1/articles/{article_id}/comments`는 소스 기사를 해석한다. 초안 팀 이슈는 404다. 마이그레이션 `0027_team_issue_briefing.sql`이 브리핑 컬럼 두 개를 추가하므로, 이를 읽는 빌드 전에 적용한다. 적용 전에는 스케줄 팀 브리핑 select가 `team_briefing_unavailable`을 로그로 남기고 대상이 없어서, 크론은 팀 브리핑 없이 계속 돈다.

### 공지와 감사 로그

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/v1/notices` | 공개, 인증/본문 없음 | `200 {"items":[{"id":1,"title":"점검 안내","body":"...","pinned":0,"created_at":2,"updated_at":3}]}`; 발행된 것만 최신순; 일반 공개 CORS | 지원하지 않는 메서드/경로 `404 not_found` |
| GET | `/admin/api/notices` | 본문 없음 | `200 {"items":[Notice]}` 초안 포함, 최신 수정순 | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/notices` | `{"title":"≤120 chars","body":"≤10000 chars","published":false,"pinned":false}`; title/body 비어 있으면 안 됨; 고정 공지 최대 3개 | `201 {"item":Notice}` | `400 invalid_input`; `401 unauthorized`; `409 {"error":"pin_limit"}` |
| PUT | `/admin/api/notices/{id}` | 전체 공지 JSON(patch 아님) | `200 {"item":Notice}` | `400 invalid_input`; `401 unauthorized`; `404 not_found`; `409 pin_limit` |
| DELETE | `/admin/api/notices/{id}` | 본문 없음 | `200 {"status":"ok"}` | `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/audit-log?target_type=&action=&target_id=&limit=50&offset=0` | 선택 정확 일치 `target_type`(≤40자), `action`(≤80), `target_id`(≤80); 페이징 | `200 {"items":[{"id":1,"actor":"ADMIN","action":"comment.hide","target_type":"comment","target_id":"2","summary":{},"created_at":3}]}` 최신순 | `400 invalid_input`; `401 unauthorized`; `404 not_found` |

감사 항목은 append-only이고 `summary`에는 자격 증명을 넣지 않고 작업 관련 메타데이터만 저장한다.

### 대시보드 계산과 스케줄 실행 이력

`day` 카운터는 Asia/Seoul 자정–자정을 쓴다. `ai_spend.month`는 기존 `summary_budget` 원장의 현재 UTC 월이다. `last_scheduled_run`은 마지막으로 끝난 스케줄 수집 요약을 저장하고, `scheduled_run_summaries`는 최신 100행을 보존한다. 실행 요약 저장은 best-effort이며 스케줄 수집을 실패시키지 않는다.

이 라우트의 스키마는 마이그레이션 `0024_admin_extended.sql`에 있다.

## 운영

### 비밀번호와 세션

비밀번호는 native `node:crypto` scrypt를 OWASP Password Storage Cheat Sheet 설정 `N=2^15, r=8, p=3`으로 쓴다. 무작위 salt 16바이트와 32바이트 키를 쓰고, `maxmem`은 `128*N*r`(32 MiB)보다 큰 64 MiB로 명시한다. 저장 해시는 자기 설명형이다: `scrypt$ln=15,r=8,p=3$<base64url-salt>$<base64url-digest>`. 검증은 승인된 OWASP scrypt 프로필 두 개만 받고 파라미터를 범위 검사한다.

레거시 Argon2id 검증기나 `@noble/hashes` 의존성은 두지 않는다. `PASSWORD_HASH_LIMITER` Workers Rate Limiting 바인딩은 정규화한 계정 이메일의 SHA-256 다이제스트 기준으로 Cloudflare location마다 60초에 KDF 실행을 30회로 제한한다. 원문 이메일은 키로 쓰지 않는다. 원자적 D1 per-IP 제한기 뒤, 모든 해시 직전에 돈다. 바인딩은 근사치이고 결과 일관성(eventual consistency)을 따른다. 분산 IP/계정 공격은 총 KDF 부하를 늘릴 수 있지만, 한 계정이 모든 계정이 공유하던 KDF 버킷을 소진하지는 않는다.

세션 토큰은 무작위 32바이트이고 한 번만 돌려주며 SHA-256 다이제스트로만 저장하고 24시간 뒤 만료된다. 로그인/가입은 원자적 D1 per-IP 카운터를 공유한다. UPSERT/RETURNING 하나가 900초 고정 창을 증가시키고 시도 1–15는 허용, 16+는 거부한다. 만료된 IP 행은 요청 중 정리한다. 요청 본문 상한은 8,192바이트, 피드는 페이지당 20행, offset 상한은 10,000이다.

### CORS와 보안 헤더

`PRISM_CORS_ORIGIN`은 쉼표로 구분한 목록으로 설정한다. 기본값에는 Tauri origin(`tauri://localhost`, `https://tauri.localhost`, `http://tauri.localhost`)과 Trunk `http://localhost:1420`이 들어 있다. 넓은 wildcard는 넣지 않는다. 모든 API 응답은 `Cache-Control: no-store`와 `X-Content-Type-Options: nosniff`를 단다.

### 환경 변수와 바인딩

| 이름 | 종류 | 역할 |
| --- | --- | --- |
| `DB` | D1 바인딩 | 데이터베이스 `prism-api` |
| `PASSWORD_HASH_LIMITER` | Rate Limiting 바인딩 | 계정 이메일 다이제스트당 60초에 KDF 30회 |
| `PRISM_CORS_ORIGIN` | var(쉼표 목록) | 허용 origin |
| `ARTICLE_BODY_RETENTION_DAYS` | var, `30` | 본문 보존 일수 |
| `PUBLIC_TEAM_ONLY` | var | 팀 이슈 전용 공개 피드 |
| `LATEST_APP_VERSION` | var | `/v1/app/version`의 `latest` |
| `OPENROUTER_MODEL` | var | 기본 생성 모델 |
| `OPENROUTER_FALLBACK_MODELS` | var(쉼표 목록) | 기본 모델 fallback |
| `OPENROUTER_DRAFT_MODEL` | var | 초안 모델, 기본 `anthropic/claude-haiku-5.5`, fallback `anthropic/claude-haiku-4.5` |
| `OPENROUTER_MAP_MODEL` | var | 의견 지도 모델, 기본 `anthropic/claude-sonnet-5.5`, fallback `anthropic/claude-haiku-5.5,anthropic/claude-haiku-4.5` |
| `SUMMARY_MONTHLY_CAP_MICROS` | var(USD µs) | 월 AI 상한, 미설정/0=무제한 |
| `OPENROUTER_API_KEY` | secret | OpenRouter 키, 없으면 생성 건너뜀 |
| `ADMIN_TOKEN` | secret | 관리자 Bearer 비교 |
| `E2E_MODE`, `OPENROUTER_BASE_URL` | E2E 로컬 설정에만 | mock provider 사용 |
| `MOCK_PORT`, `E2E_PORT` | 선택 | E2E 포트 |
| `PRISM_BACKFILL_LOCAL` | 백필 임시 창에만 | 등록되지 않은 백필 크론 활성화 |

다른 작업은 `OPENROUTER_MODEL`/`OPENROUTER_FALLBACK_MODELS`를 계속 쓴다. 초안과 의견 지도는 위 per-task 모델 변수를 쓴다.

### 스키마 마이그레이션

마이그레이션은 `migrations/`에 있고 `npx wrangler d1 migrations apply prism-api`(로컬은 `--local`)로 적용한다. 파일 이름은 스키마 참조다.

- `0001_schema.sql`–`0008_figma_categories.sql`: 기본 스키마, 여덟 분야, 기사 본문, 이슈 클러스터, AI 요약, 원자적 이슈 세대, 운영 인덱스, Figma 분야.
- `0009_home_view_cursors.sql`–`0012_comments_edited_at.sql`: 홈 커서, 댓글 스레드, 기사 댓글 backfill, 수정 시각.
- `0013_opinion_map.sql`: 의견 지도.
- `0014_activity_briefing.sql`: 활동, M01, 구조화 브리핑.
- `0015_public_profile.sql`: 공개 프로필과 추천 설정.
- `0016_issue_archive.sql`, `0017_backfill_state.sql`: 이슈 아카이브와 백필 상태.
- `0018_summary_backoff.sql`–`0020_anonymous_identity.sql`: 요약 backoff, 기사 재작성, 익명 identity.
- `0021_article_image.sql`–`0034_demo_align.sql`: 기사 이미지·비디오, 변경 노트, 관리자 도구, 닉네임 클레임, 생각 흐름 v2, 팀 이슈 브리핑, nullable 변경 노트, 부스 모드, 팀 생각 흐름, 관리자 작성 브리핑, 데모 정렬.

### 로그와 정리 작업

시간당 크론이 만료 세션과 인증 시도 창을 지운다. 마이그레이션 `0007_operations_indexes.sql`은 세션 정리/소유, 분야 최신순, 댓글, 생각, 요약 선택, 활성 이슈 정렬용 쿼리 인덱스를 추가한다. 구조화 JSON `scheduled_run` 로그 하나가 정리 개수, 분야별 크롤링 시도/저장 수, 오류 유형별 실패, 재구성 클러스터 수, 생성/건너뛴 요약, 월 예산 사용액 대비 상한(USD micros)을 요약한다. 로그에는 사용자 식별자, 자격 증명, 토큰, 기사 내용을 넣지 않는다.

## 법적·데이터 권리 메모

수집은 Daum 직접 크롤링만 한다. Naver는 뉴스 호스트가 `robots.txt`에서 모든 경로를 금지하므로 제외한다. DEC-005는 사용자의 "학술연구의 경우, 수집 가능함."을 검증되지 않은 `[Assumption]`으로 기록했고, 법적 라이선스로 보지 않는다.

확인한 기사 footer는 `Copyright © 연합뉴스. 무단전재 -재배포, AI 학습 및 활용 금지`다. TestFlight 배포는 가정한 연구 범위를 넘을 수 있고, 공개 릴리스에는 권리 재확인이 필요하다.

연구 범위 본문은 평문으로만 저장하고, 공개 API가 돌려주지 않으며, 원문 URL/발행처를 표시하고, 30일 뒤 null로 비운다(`ARTICLE_BODY_RETENTION_DAYS`가 `30`이고 크론이 만료 본문을 비운다). AI 재작성 파이프라인은 귀속·라이선스 문장을 지우고 10% 문장을 떨어뜨린 열화 사본으로 보고서를 만든 뒤, 보고서와 정리한 원문으로 재작성을 만든다. 공개되는 것은 파생 보고서와 재작성뿐이고 크롤링 본문은 비공개로 남는다.

## 라이선스

이 저장소의 소스 코드는 [Apache License 2.0](LICENSE)으로 배포한다. 저작권 표기는 `Copyright 2026 NorangTongDal`이고, 기여자 목록과 고지는 [NOTICE](NOTICE)에 있다.

라이선스는 소스 코드에만 적용된다. Prism과 NorangTongDal의 캐릭터, 로고, 디자인 에셋은 이 라이선스에 들어가지 않는다. 이 저장소에 나중에 더하는 에셋과 다른 Prism 저장소가 배포하는 에셋도 마찬가지다. 이 에셋은 `Copyright 2026 NorangTongDal`이고 모든 권리를 보유한다. Apache License 2.0으로 배포하는 것이 아니며, 복제·수정·재배포할 권리를 주지 않는다.

제3자 소프트웨어와 콘텐츠는 각 권리자의 라이선스를 따른다.

Apache License 2.0 6조는 상표권을 주지 않는다. 이 저장소를 받았다고 해서 "Prism"이나 "NorangTongDal" 상호·로고를 자기 것으로 표시할 권리가 생기지는 않는다.
