# Prism API

[한국어](README.md) | [English](README.en.md)

Prism API is a TypeScript Cloudflare Worker that ingests news issues and serves them as briefings and discussion flows. The repository holds the D1 database `prism-api`, `wrangler.jsonc`, SQL migrations, and two crons. The app (`prism-app`) and the operations tool (`prism-admin` Worker) call this API.

Every response is JSON and carries `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Public routes live under `/v1/*`; operator routes live under `/admin/api/*`. Admin routes are reachable only through a Cloudflare Service Binding.

Treat this service as research infrastructure. It is not a general-purpose identity provider.

## What this API does

The crawler reads article lists and bodies, then groups articles whose title/body tokens overlap inside a 48-hour window into deterministic clusters, and each cluster becomes an issue. Issues and articles get AI summaries, and issues also carry screen-facing structures such as briefings, thought flows, and the opinion map. Source bodies are stored but never included in a public response.

Team issues follow a separate path. An admin writes to `team_issues`/`team_issue_sources` and publishes, and the same AI stage generates their briefings. The public feed can be limited to team issues with `PUBLIC_TEAM_ONLY` (see below).

The shared category contract is 정치, 사회, 경제, 국제, 환경, 과학·기술, 교육, 문화 (parent DEC-009, API DEC-001), and app DEC-010 supersedes app DEC-006's earlier taxonomy. Since DEC-261202-feedback-round, the crawler's active categories and the public category list are 사회, 과학·기술, 교육. The sections the crawler actually fetches are listed in the crawl section below. `GET /v1/categories` returns the same three.

## Running locally

You need Node.js and npm. Install the exact lockfile-pinned dependencies.

```sh
npm ci
npx wrangler d1 migrations apply prism-api --local
npx wrangler dev --port 8787
```

You are ready when `http://127.0.0.1:8787/health` returns 200. Local runs use Wrangler's local D1 state.

The local apply set includes `0008_figma_categories.sql`, `0009_home_view_cursors.sql`, and `0010_comments_threads.sql`–`0012_comments_edited_at.sql`.

### E2E development server

For deterministic app and E2E work, run `npm run e2e:serve`. Every run deletes only `.wrangler/e2e-state`, recreates an isolated local D1, applies migrations, and seeds `scripts/e2e-seed.sql`. The normal Wrangler dev state stays untouched.

The fixtures hold separate photo, no-photo, no-perspective-summary, zero-comment, and 15-comment issues plus two users and a precomputed opinion map. The photo fixture uses a known Daum image URL on the allowed `img1.daumcdn.net` host.

The command starts a loopback-only mock OpenRouter server on `127.0.0.1:8788` and the Worker on `http://127.0.0.1:8787`. Set `MOCK_PORT` or `E2E_PORT` for other local ports.

- N-01: put `E2E_TONE_FLAG` in a comment sent to `/v1/ai/tone-check` to get a deterministic `{flagged:true, toned:...}`. Other comments come back unflagged.
- K-02: the `/v1/ai/suggestions` mock returns two open-ended questions, so a refresh can pick a different candidate; both pass the API validator.
- The `/v1/ai/thought-next` and `/v1/ai/thought-draft` mock responses are deterministic too.

Only the local config sets `E2E_MODE=1` and `OPENROUTER_BASE_URL`; the normal `wrangler.jsonc` has neither. The Worker honors that URL only in explicit E2E mode, and only for `localhost`, `127.0.0.1`, or `::1` over HTTP. No real OpenRouter key is required or used.

### Deploying

Run `npx wrangler deploy` from the repository root. The command reads `wrangler.jsonc`. Apply D1 migrations with `npx wrangler d1 migrations apply prism-api`, and install secrets with `npx wrangler secret put <NAME>`.

After deploying, check `GET /health` and `GET /v1/app/version`.

`LATEST_APP_VERSION` (a non-secret var in `wrangler.jsonc`) is the latest published app version. Bump it with each app release so `/v1/app/version` stays accurate (DEC-261119-mvp-tier2-4-api-7c2e).

### Sample articles

`seeds/sample_articles.sql` holds six clearly fictional placeholder articles. Provider `Prism 샘플`, titles prefixed `[샘플]`, URLs under `https://example.com/prism-sample/1`–`6`, categories 정치/경제/사회/과학·기술×2/문화, `published_at` `2026-10-26T09:00:00+09:00`, and `fetched_at` `1792972800`. They let internal testers see a non-empty feed independent of crawler availability; they are not real news.

The file contains only `INSERT OR IGNORE INTO articles` statements. `articles.url` is `UNIQUE`, so re-running adds nothing and never deletes or updates rows.

```sh
npx wrangler d1 execute prism-api --local --file seeds/sample_articles.sql
npx wrangler d1 execute prism-api --local --command "SELECT id,title,category FROM articles WHERE provider='Prism 샘플'"
```

`test/sample-feed.test.ts` verifies the statement allowlist, the six feed rows, the app's `Article` fields, category/related/search behavior, idempotency, and that unrelated rows and user references stay unchanged.

## Verifying

```sh
npm ci
npm run typecheck
npm test
```

GitHub Actions repeats the dependency, typecheck, and test checks without secrets.

## Architecture and data pipeline

### Crawl sources and category mapping

The crawler reads Daum directly and uses no search API credentials. The server-rendered section mapping is `politics`→정치, `society`→사회, `economy`→경제, `world`→국제, `tech`→과학·기술, `culture`→문화. The previous `/life` route is gone, environment and education stay valid but unmapped, and sports is no longer a category. Today the crawler fetches only `/society` and `/tech` (education is unmapped).

The old `/news/{section}` paths return HTTP 307 to the canonical paths. The crawler blocks redirects on purpose, so it must call the current paths directly. The list-response bound is 768 KiB.

`https://sports.daum.net/` is a client-rendered shell, and its robots file disallows `/media-api/` and `/prx/`. Do not call those endpoints. `news.daum.net/robots.txt` and `v.daum.net/robots.txt` return HTTP 404; the runtime policy is 404=allow and 5xx/timeout=deny. A returned `Disallow` is honored.

The server-rendered fixture structure is `<ul class="list_newsheadline2">` with `<a class="item_newsheadline2" href="https://v.daum.net/v/...">`, title `.tit_txt`, and publisher `.txt_info`. Body storage is non-public plain text, attributed, and nulled after 30 days. Academic-research permission is still an assumption and must be re-checked before a public release.

The crawler uses a fixed User-Agent and host allowlist, checks robots per host/path, blocks redirects, and bounds response sizes and timeouts. Provider title cleanup uses `entities` 8.1.0, a zero-runtime-dependency HTML5 decoder that preserves Python `html.unescape` behavior for named and numeric references.

### Clustering

`GET /v1/issues` exposes deterministic 48-hour title/body-token clusters with metadata-only article cards. A shared category alone never creates an issue.

Clustering is bounded per cron run to 150 articles, 20,000 source characters, 256 unique and 1,024 scanned tokens per title/body, 25,000 title-posting expansions, and 2,048 candidate pairs. The thresholds are an initial heuristic, so evaluate false merges and splits before relying on clusters for summaries.

### AI summaries and briefings

Article and issue summaries are generated by OpenRouter after crawling and clustering, stored as plain text, and exposed additively with `ai_generated` and `summary_model`. Source bodies remain private.

Article bodies also feed the derived rewrite pipeline (next section). Only the derived report and the rewrite are public, and the pipeline never overwrites the crawled body.

The structured briefing fields (`question`, `facts`, `impacts`, and so on) are collected in [Briefing structure fields](#briefing-structure-fields). Team issue briefings use the same scheduled AI stage, prompt/schema, ledger, and backoff as crawler issues.

### Article rewrite pipeline

DEC-261116-article-rewrite-pipeline-4a7e. The pipeline runs after summaries in both crons and makes at most four report calls and four rewrite calls per invocation. A rewrite needs a stored report first.

Step 1 splits the crawled body into sentences. Paragraphs are separated by a blank line, and a sentence ends at `.`/`!`/`?`/`。`/`！`/`？` followed by whitespace, a closing quote, or the paragraph end. A dot between digits or inside an abbreviation such as `U.S` never ends a sentence. Step 1 then drops attribution and licence sentences: reporter titles, emails, `copyright`/`©`/`ⓒ`/`무단전재`/`재배포 금지`/`AI 학습`/`저작권자`/`all rights reserved`, `(지역)=연합뉴스`-style datelines, and `사진=`/`자료=` credits. From the remaining sentences it removes `max(1, ceil(0.10 × eligible))` with a mulberry32 seed persisted in `rewrite_seed`. The degraded copy is transient and never stored. An article with fewer than two eligible sentences is excluded with a `rewrite_insufficient_sentences` log and is not retried.

Step 2 sends only the degraded copy, trimmed to 12,000 bytes at a sentence boundary with `max_tokens` 3072. The result is stored as a strict report `{summary, key_points, context, unconfirmed}` in `rewrite_report`.

Step 3 sends the report plus the cleaned original: source trimmed to 24,000 bytes at a sentence boundary, `max_tokens` 6144, and a total payload rejected above 32,000 bytes. The result is 2–12 rewritten paragraphs in `rewrite_body`, joined by blank lines.

Both prompts treat the payload as untrusted data and forbid inventing facts, copying source sentences, and emitting bylines, emails, or licence text. A rewrite is rejected when a normalized source sentence of 30+ characters survives verbatim or when the rewrite's 5-gram containment ratio against the source exceeds 0.65 (`rewrite_verbatim_rejected`, no store, backoff recorded).

Reservations, settlement, backoff (`article_report`/`article_rewrite` kinds), and the monthly cap reuse the DEC-014 ledger unchanged.

The public detail endpoint returns `rewrite: {report, body, model, created_at, removed_sentences, eligible_sentences}`, or `null` when absent. List and issue responses keep their exact shape, the raw `body` is never exposed, and a body refresh keeps the existing rewrite. Rewrites appear after the next scheduled run generates them. The schema is in `0019_article_rewrites.sql`.

### Crons and work limits

The ingestion cron is `0 0 6 12 *`, once a year (next run 2027-12-06 06:00 UTC), so crawling, clustering, and pruning also run yearly. A second AI-only cron `10-50/10 * * * *` runs five times an hour, offset from minute 0 so its ledger reservations never collide with the ingestion run's single active reservation. It runs AI stages only — summaries/briefings, rewrite reports, rewrites, and change notes — with no crawl, clustering, or pruning. Its run is recorded in `scheduled_run` with `kind:"ai"`, while the ingestion run records `kind:"ingest"`; the admin dashboard's `last_scheduled_run` keeps reading ingest rows.

Article-level AI targets (article summaries, rewrite reports, rewrites) are restricted to articles whose body was fetched within the last 6 hours, so extra runs never start draining the older unprocessed backlog. Issue-level briefings and change notes follow the same rule: an issue is eligible only while its newest member article body was fetched inside the 6-hour window, so old archive briefings and change notes are never drained. Published team issues are exempt from that window because an admin created them and they are bounded by the per-run team-briefing cap and the shared backoff.

One AI-only invocation makes at most 17 physical provider requests: 7 for summaries and briefings, 4 for reports, 4 for rewrites, and 2 for change notes. With at most 26 crawl fetches, the ingestion run's maximum is 43, inside the existing ceiling of 46.

`ARTICLE_BODY_RETENTION_DAYS` is a non-secret Wrangler var set to `30`, and the cron nulls expired body text. The crawl alone makes at most 26 external fetches (2 robots + 6 mapped section lists + 3 article pages per mapped category), below the Workers Free 50-subrequest limit. Requests are sequential and D1 operations stay below the internal subrequest limit. Environment and education remain unmapped until permitted, semantically reliable server-rendered sources are verified.

Each invocation selects at most 2 articles, 2 crawled issues, and 1 published team issue. An article summary can make an initial request and at most one immediate retry (4 sends total). A briefing makes one request including its stakeholder sections (2 sends for crawled issues, 1 for a team issue). Unused slots are not reassigned, even after a failure. Targets outside the quota are deferred whole: no cached briefing is cleared and no empty impacts are written.

Configure non-secret `OPENROUTER_MODEL` and comma-separated `OPENROUTER_FALLBACK_MODELS` in Wrangler vars. `OPENROUTER_API_KEY` must be installed as a Worker secret (`wrangler secret put OPENROUTER_API_KEY`) and never placed in vars or source; if it is absent, generation is skipped.

The D1 UTC-month ledger atomically reserves `$0.04` per attempt and settles per failure class. Provider rejections that provably generate nothing (`missing_key`, HTTP 400/401/402/404) release the reservation uncharged. Ambiguous outcomes (`timeout`, HTTP 408/429/502/503, parse failures after a 200 response, or an unmapped status) consume it conservatively when no provider cost is reported.

A target that keeps failing accumulates attempts in `summary_backoff` and is skipped after 5 consecutive failures until its last attempt is older than 24 hours, then retried once per cooldown.

The article UTF-8 payload is capped at 12,000 bytes. A Briefing serializes at most four 2,000-character sources and rejects payloads over 48,000 bytes rather than cutting JSON. Output caps are 1,024 tokens for article summaries, 3,072 for rewrite reports, 6,144 for rewritten bodies, and 8,192 for Briefings; issue summaries remain at 256 tokens.

OpenRouter requests carry no ZDR routing constraint (`data_collection: "deny"` is kept), and provider pricing is `$1/M` prompt/completion tokens. OpenRouter `max_price.request` is an additional routing price filter, not a spend guarantee: if the provider reports usage above the reservation, actual usage is booked and the generated result is discarded. Stale reservations older than 120 seconds are charged in full before a new reservation.

The monthly ledger cap is configured with non-secret `SUMMARY_MONTHLY_CAP_MICROS` (USD µs); unset or zero means unlimited. With a cap, existing summaries and metadata remain available once the ledger reaches it. Revalidate the configured model pricing and token-bound assumptions whenever model limits change.

### Archive and backfill (API DEC-013)

Issues older than the 48-hour clustering window persist in `archived_issues`/`archived_issue_articles` (migrations `0016_issue_archive.sql`, `0017_backfill_state.sql`). The scheduled generation swap retires the previous generation verbatim before the cascade delete (summary, `summary_model`, and `briefing_data` move along per DEC-004). A cluster key that re-forms returns to the same `issue_id` and removes its archive row, so an issue id lives in at most one pool.

Same-source re-formation reuses the archived cached summary. A changed source set goes back to NULL, and the scheduled summarizer regenerates eligible targets under the per-invocation crawled-issue quota plus the existing ledger and backoff rules (`issueTargets` reads both pools).

Reads join the live generation with the archive, with live ids taking precedence. `GET /v1/issues` accepts `offset` (cap 10,000) and pages by issue: a page holds at most 150 issues and never splits one across pages. `GET /v1/issues/{id}` returns one issue including its parsed `briefing` (public scope unchanged: no article `body` field). Each issue also carries `updates: [{at, source_count}]`, the source-add history grouped by crawl hour (`articles.fetched_at`), newest first and capped at 10. It is derived with no new migration and no generated text (MVP 4-6 업데이트 이력).

`/v1/home`, `/v1/articles`, and `/v1/issues` accept offsets up to 10,000. Backfilled timestamps predate a recent view, so they never inflate the new-issue badge.

Article→issue routing is pool-aware. The legacy `issue_articles` mapping holds only pre-0006 rows, so comment threads, opinion-map headers, thought links, saved-article issue links, saved-issue cards, and AI suggestions resolve through `issueIdForArticle`/`anchorArticleForIssue` (legacy ∪ archive ∪ live generation). Saved-issue cards keep listing issues that retired after being saved.

Query plans are index-backed. The archive read scans `idx_archived_issues_updated` and terminates early with `LIMIT`, and every per-row "is this archived issue live?" probe is an indexed seek (`0017` adds `idx_issue_generation_issues_issue_id`).

The backfill (`src/adapters/backfill.ts`) replays deterministic clustering over time slices with each slice's own clock (oldest first, idempotent upserts keyed by the identity chain seeded from current ∪ archive). It approximates each slice's input as the 150 newest body articles at that time.

Safety contract: one invocation processes at most 120 slices and persists its cursor in `backfill_state`, so long spans complete across repeated invocations without shrinking the requested range. Date bounds and slice budgets are validated, and each issue's write group never mixes with another issue's statements. Existing cached summaries are never overwritten (fresh rows start NULL and the scheduled summarizer fills them), and issues that are currently live are skipped instead of duplicated into the archive.

The backfill is triggered via the unregistered cron `7 7 7 7 *` (`wrangler dev --test-scheduled --var PRISM_BACKFILL_LOCAL:1` + `curl "http://localhost:8787/__scheduled?cron=7+7+7+7+*"`). This cron is absent from `wrangler.jsonc` triggers and `PRISM_BACKFILL_LOCAL` is absent from its `vars`, so the trigger is inert.

### Team-only public feed

`PUBLIC_TEAM_ONLY` is a non-secret Wrangler var. When it is `"1"`, the public discovery lists return only published team issues and the articles that are sources of published team issues. The affected routes are `/v1/home`, `/v1/issues`, the `/v1/articles` list, and `/v1/articles/{id}/perspectives`.

Issue and article detail routes, user-owned lists (`/v1/me/*`), and `/admin/api/*` are unchanged, so old links, QR codes, and the admin crawled-issue view keep working. Any other value restores the crawl-inclusive feed.

The AI-only cron keeps running, and published team issues are exempt from its 6-hour window, so team briefings keep generating while crawling is paused. Existing suites assert the crawl-inclusive contract, so the Vitest runtime defaults this switch off and the team-only tests opt in per request.

## API reference

### Common rules

Authenticated routes require `Authorization: Bearer <token>`. A missing or invalid token returns `401 {"error":"login_required"}`; admin routes follow their own rule (see Admin API).

Invalid input usually returns `400 {"error":"invalid_input"}`. Sort and filter errors are separated as `400 {"error":"invalid_filter"}`. List responses use `{items}`.

Request bodies are capped at 8,192 bytes. Feeds are 20 rows per page and the list offset cap is 10,000 (the initial contract was 1,000). Admin paging defaults to `limit=50&offset=0`, with limit 1–100 and offset 0–10,000.

### Status and metadata

- `GET /health` — health check.
- `GET /v1/categories` — `{items}`. The active categories are 사회, 과학·기술, 교육.
- `GET /v1/app/version` — `{latest}`, the non-secret `LATEST_APP_VERSION` var, or `null` when unset.

### Articles

- `GET /v1/articles` — query `category`, `q`, `sort`, `offset`. 20 rows per page.
- `GET /v1/articles/{id}` — one article. When the rewrite pipeline has a result, `rewrite` is attached (see the field list above); otherwise it is `null`. The raw `body` never appears in any public response.
- `GET /v1/articles/{id}/perspectives` — perspectives. In team-only mode only source articles of published team issues appear.
- Comments on a mapped article resolve to its owning issue (see Comments).

### Issues and home

- `GET /v1/issues` — `offset` (cap 10,000). Joins live and archived issues, pages by issue at most 150 per page, and optionally includes `briefing` and `updates`.
- `GET /v1/issues/{id}` — one issue with its parsed `briefing`. No article `body`.
- `GET /v1/home` — query `category`, `sort`, `offset`, and guest `since`.
- `POST /v1/me/home-view` — authenticated. The body is the snapshot timestamp (`snapshot_at`) returned by a successful first-page response.

Home cursor behavior is recorded in API DEC-002 and parent DEC-010. The server stores a per-account last-home-view timestamp, counts updates across all issues server-side, and advances the cursor only after a successful feed load. The cursor POST is monotonic per account. A recommendation reason appears only on an interest or category match. The schema is in `0009_home_view_cursors.sql`.

### Auth and sessions

- `POST /v1/auth/register` — email/password registration.
- `POST /v1/auth/login` — login.
- `POST /v1/auth/logout` — logout.
- `POST /v1/auth/anonymous` — anonymous device session (next section).

Email/password accounts omit email ownership verification and recovery by product decision. Duplicate registration returns 409 and therefore reveals that an email is already registered; this account-enumeration trade-off is accepted for parity with the original API. Treat this service as research infrastructure rather than a production identity provider.

Session tokens are 32 random bytes, returned once, stored only as SHA-256 digests, and expire after 24 hours. Login and register share an atomic D1 per-IP counter: one UPSERT/RETURNING increments a 900-second fixed window, attempts 1–15 are allowed, and 16+ are rejected. Expired IP rows are pruned on requests.

### Anonymous devices and nicknames

`POST /v1/auth/anonymous` accepts `{device_id, nickname}` and returns `{token}` in the existing `sessions` contract (prism-api DEC-261116-anonymous-device-identity-2d9c). `device_id` is `[A-Za-z0-9_-]{16,64}`, and `nickname` is 2–12 Unicode code points after trimming, with control and format characters rejected (ZWJ/ZWNJ allowed).

Nicknames are normalized by trimming and Unicode NFC, and uniqueness is case-sensitive. A new or changed normalized nickname already claimed by another account returns `409 {"error":"nickname_taken"}` from anonymous auth or `PUT /v1/me/profile`. Re-submitting the current nickname, or re-authenticating an unchanged device nickname, succeeds. Existing rows are not backfilled into the unique claim table, so duplicate legacy owners keep their names.

A separate unique `nickname_claims` table serializes new claims atomically without a unique index on legacy `users.nickname`. Migration `0025_nickname_claims.sql` also snapshots each comment's nickname at write time; existing comments are backfilled from the user's current stored name.

- `GET /v1/nickname/check?nickname=` — `{available, error?, suggestions?}`. Suggestions are up to three free `name+3 digits` variants. A 409 from anonymous auth or `PUT /v1/me/profile` also carries `suggestions`.
- Anonymous registration accepts an optional `consents` object (`terms`, `privacy`, `age14`, `comments`; all required when the object is sent). The accepted set and `consentVersion` are stored on `users` (`0034`).

The profile nickname (`PUT /v1/me/profile`) is a public display string decoupled from `users.email`. It defaults to the neutral `프리즘 사용자`, and the value is trimmed and bounded to 1–20 code points, with control and invisible format characters rejected while zero-width joiners that international scripts and emoji need are kept. Comment, reply, profile-stats, and block-list responses serialize `users.nickname` and never derive a name from the email local part.

`0015_public_profile.sql` added the nullable `users.nickname` column and the `user_recommendation_settings` table. That contract allowed duplicate nicknames; the `0025` claim table now blocks duplicates for new claims.

### Profile and recommendation

- `GET/PUT /v1/me/interests` — authenticated. Read and write the interest list. Unauthenticated calls return `401 login_required`.
- `GET/PUT /v1/me/profile` — authenticated, `nickname`.
- `GET/PUT /v1/me/recommendation` — authenticated, the `personalization` boolean (default on).

When `personalization` is off, the recommended feed stops applying interest-based ordering and omits `recommendation_interest` on every item. `GET /v1/home` still returns the declared `interests`, and the plain `추천순`/`최신순` sort orders are unchanged.

### Saved items

| Method | Path | Auth | Request / response | Main errors / notes |
| --- | --- | --- | --- | --- |
| GET | `/v1/me/saved` | Bearer | Legacy `{items: Article[]}` article-save list. Only explicitly saved article rows are returned | 401 `login_required`; contract retained for existing article clients |
| GET | `/v1/me/saved-issues` | Bearer | `{items}` issue-level saved cards with `issue_id`, `saved_at`, `is_new`, Briefing metadata, and source articles. Legacy unmapped saved articles remain as single-article cards | 401 `login_required`; `is_new` means the issue update is newer than both the save and the account's last home view |
| POST/DELETE | `/v1/issues/:id/saved` | Bearer | Idempotent issue-level save toggle. Returns authoritative issue-level saved cards | POST 404 for a missing current issue/source; DELETE is idempotent |
| GET/POST/DELETE | `/v1/me/saved/:article_id` | Bearer | Legacy article save/unsave contract. Mutation responses remain `{items: Article[]}` and list only explicit article rows | 404 for an unknown article; mapped article saves also appear in the issue-level list |
| GET | `/v1/me/comments` | Bearer | `{items}` current user's non-deleted comments with issue title and reaction/reply state, newest first | 401 `login_required`; max 100; never exposes other users' comments |
| GET/POST | `/v1/me/thoughts` | Bearer | GET reads private records; POST accepts legacy `{body,article_id?}` or M01 `{issue_id,q1,q2_text,q3}` | 400 for invalid fields/choice/length; structured POST returns 201 and the legacy response stays 200; an M01 record includes `is_private:true` and dynamic `q1_options` |
| PATCH/DELETE | `/v1/me/thoughts/:id` | Bearer, owner only | PATCH edits M01 fields (or legacy body-only); DELETE removes the record | 400 for invalid field/length; 404 for a missing or non-owned record; `updated_at` changes on edit |

### Comments

The issue-thread model (the Phase 5 contract) is additive. `comments.issue_id` uses the existing table, and `article_id` remains for the legacy article endpoint. `0011_comments_issue_backfill.sql` backfills existing mapped comments through `issue_articles`, and `0012_comments_edited_at.sql` adds nullable `edited_at`, which PATCH sets. `GET /v1/articles/:id/comments` remains supported.

The related schema is in the following migrations.

| Migration | Purpose |
| --- | --- |
| `0009_home_view_cursors.sql` | Home view cursor |
| `0010_comments_threads.sql` | `issue_id`, thread, reactions, reports, blocks, AI cache |
| `0011_comments_issue_backfill.sql` | Map existing article comments through `issue_articles` |
| `0012_comments_edited_at.sql` | Nullable edit timestamp returned by list/thread responses |

| Method | Path | Auth | Request / response | Main errors / notes |
| --- | --- | --- | --- | --- |
| GET | `/v1/issues/:id/comments?sort=latest\|reactions\|diverse&tone_filter=true\|false` | Optional bearer; an invalid supplied bearer is 401 | `{items}` with author, `edited_at`, reaction/reply counts, and at most two oldest replies per root | `400 invalid_filter`; blocked authors and replies are excluded for a logged-in viewer; diverse interleaves cached Opinion Map groups, adds `cluster`, and falls back to latest without a cache |
| POST | `/v1/issues/:id/comments` | Bearer required | `{body,parent_id?}`; the body was 1–1,000 characters and is 500 since DEC-261210; 201 comment; reply depth is one | `400 invalid_input`, `401 login_required`, `404 not_found` |
| GET | `/v1/articles/:id/comments?sort=...&tone_filter=...` | Optional bearer for a mapped article; the legacy unmapped path keeps its auth behavior | Existing article URL contract; a mapped article resolves its owning issue | Same sort/filter errors; retained for compatibility |
| POST | `/v1/articles/:id/comments` | Bearer required | `{body,parent_id?}`; delegates to the mapped issue or legacy article storage | `400 invalid_input`, `401 login_required`, `404 not_found` |
| PATCH | `/v1/comments/:id` | Bearer required; author only | `{body}`; returns the comment with `edited_at` | 404 for a missing, deleted, or non-owned comment; 400 for an invalid body |
| DELETE | `/v1/comments/:id` | Bearer required; author only | Soft-deletes when replies remain, otherwise removes the row | 404 for a missing or non-owned comment |
| GET | `/v1/comments/:id/replies` | Optional bearer; an invalid supplied bearer is 401 | `{items}` oldest first, including `edited_at` | Blocked authors' replies are omitted |
| POST | `/v1/comments/:id/reactions` | Bearer required | Toggle a unique per-user lightbulb; `{reacted,count}` | Unique key `(comment_id,user_id)` |
| POST | `/v1/comments/:id/report` | Bearer required | `{reason,note?,block_user?}`; note ≤500 characters | Reason must be one of 욕설·비하, 혐오 표현, 인신공격·괴롭힘, 허위 정보, 스팸·광고, 개인정보 노출, 기타; invalid input 400 |
| POST | `/v1/users/:id/block` | Bearer required | No body; blocks the target | Self/unknown targets rejected; blocked content is filtered server-side |
| GET | `/v1/users/:id/profile-stats?article_id=:articleId` | Bearer required | Counts and last activity only; never the user's comment list | Profiles are hidden between mutually blocked users; a missing article mapping yields issue count 0 |
| GET | `/v1/me/blocks` | Bearer required | `{count}` of the viewer's blocked accounts | The settings block-list UI is not part of Phase 5 |
| POST | `/v1/ai/tone-check` | Bearer required | `{body}`; cached flag, reason, toned text, fallback | 1–1,000 characters; shared budget, rule fallback |
| POST | `/v1/ai/toned-rewrite` | Bearer required | `{body}`; `{ok,toned,fallback}`; never posts | 1–1,000 characters; shared budget, rule fallback |
| POST | `/v1/ai/suggestions` | Bearer required | `{article_id}`; questions, next phrases, M07 phrases, fallback marker | Issue context resolves server-side; shared budget/cache; rule/fixed fallback |

Comment tone check, rewrite, and discussion questions call the existing OpenRouter adapter and share the D1 UTC-month soft-cost ledger with article/issue summaries (DEC-007). The optional `SUMMARY_MONTHLY_CAP_MICROS` cap applies here too (unset means unlimited). Comment requests are cached in `comment_ai_cache`; when the cap is reached or provider output/errors are unusable, deterministic banned-word/rewrite rules and fixed question/connector phrases are returned. The cap is soft, not a provider billing guarantee. Prompt content is delimited as untrusted data and outputs are length/schema checked; question validation rejects common yes/no endings.

`POST /v1/ai/comment-draft` accepts `{issue_id, body}` and returns `{draft: string | null}` using the configured `OPENROUTER_MODEL`. A provider failure, missing key, or exhausted budget is a normal `null` response and is not cached. The app keeps the user's own text, and posting stays user-initiated.

Since the DEC-261210 demo alignment, comment bodies are 500 characters, and a sixth comment within one minute returns `429 {"error":"rate_limited"}` (the server allows up to five comments per user in the last minute). `fromDraft`/`draftEdited` are stored too.

### Thought records

Thought records use `POST/GET /v1/me/thoughts` and `PATCH/DELETE /v1/me/thoughts/:id` (see the saved-items table). The Phase 7 M01 structure preserves `{q1:{kind,value}|null,q2_text,q3:{kind,value}}`. Custom answers are bounded, Q2 is ≤500 Unicode characters, and choice values are validated against that issue's structured perspective keywords plus "아직 모르겠어요" (Q1) or the allowed Q3 choices. Records are private, and list/edit/delete operations are owner-scoped. Legacy `{body,article_id?}` thought writes and article saved routes remain supported.

Migration `0014_activity_briefing.sql` adds nullable `issue_id` to saved/thought records and backfills mapped article rows through `issue_articles` without rewriting `article_id`; unmapped legacy rows remain usable through their existing article association. The same migration adds structured private M01 answer fields and cached structured briefing JSON to issue-generation rows.

### Thought flow v2 and AI thinking routes

New issue briefings carry `briefing.thought_start: {question, issues}`. The question is one issue-specific Korean 해요체 question ending in `요?`. `issues` holds exactly four distinct labels, each at most 32 Unicode characters. Cached briefings from older workers parse this field as `null`.

Both AI routes require `Authorization: Bearer <token>` and use the configured OpenRouter model/fallbacks plus the shared monthly summary budget. Provider, invalid-output, or budget failures return deterministic fallback content with `fallback: true`; successful generations return `fallback: false`. The APIs do not persist answers until the user explicitly saves them.

- `POST /v1/ai/thought-next`
  - Step 2 request: `{"issue_id":42,"step":2,"answers":{"step1":{"kind":"choice","value":"시험의 공정성"}}}`.
  - Step 3 request: `{"issue_id":42,"step":3,"answers":{"step1":{"kind":"choice","value":"시험의 공정성"},"step2":{"keywords":["평가 기준"],"text":"과정을 함께 봐야 해요.","clue":null}}}`. `clue` is the selected thinking clue or `null`, and is valid only with the `"아직 모르겠어요"` step-2 choice.
  - Response: `{"step":2,"question":"...요?","keywords":["...","...","..."],"clues":["...","...","..."],"fallback":false}`. `question` is at most 200 characters, keyword labels at most 32 and clue labels at most 64, and each list holds exactly three unique strings.
- `POST /v1/ai/thought-draft`
  - Request: `{"answers":{"step1":{"kind":"choice","value":"시험의 공정성"},"step2":{"keywords":["평가 기준"],"text":"과정을 함께 봐야 해요.","clue":null},"step3":{"keywords":["설명 능력"],"text":"학생이 풀이를 말하면 좋겠어요."}}}`.
  - Response: `{"draft":"...","source":"ai|template","form":1,"fallback":false}`. The draft is at most 1,000 Unicode characters. `form` is one of the five demo forms (`src/core/draft-forms.ts`); the server resolves the requested form and returns the same form's template on AI failure (`source:"template"`). Generation receives only these answers, not briefing facts.
- Errors: `401 {"error":"login_required"}`, `400 {"error":"invalid_input"}`, and `404 {"error":"not_found"}`. AI/budget/provider failures stay HTTP 200 with `fallback:true`.
- `POST /v1/me/thoughts` accepts the existing payload unchanged, or `{ "issue_id":42, "thought_v2":{"answers":{...},"draft":"..."}}`. To edit a v2 record, `PATCH /v1/me/thoughts/{id}` accepts that same complete v2 payload. It replaces the answers and/or draft after the same validation used on create and returns the updated `thought_v2` and `body`. A legacy update payload sent for a v2 record is rejected with `400 invalid_input` rather than clearing or desynchronizing the v2 data. Legacy v1 records keep their edit behavior. `GET /v1/me/thoughts` adds `thought_v2` (or `null`) while retaining the legacy fields. Migration `0026_thought_flow_v2.sql` stores the full answers and editable draft in a private JSON column, and existing apps and payloads stay supported.
- `POST /v1/me/thoughts` also accepts `{issue_id, mode: "comment_draft"|"private"|"skipped", answers, draft_initial, draft_final, draft_source, draft_form}`. Skipped rows are stored and hidden from activity. The existing `thought_v2` payload stays supported.

`POST /v1/ai/thought-draft` supports the five forms through `form`, and the response adds `source` and `form`. The app waits 6 seconds and falls back to its own template, so a slow provider is never a hard failure.

One completed flow makes three provider requests (step 2, step 3, draft), each capped at $0.04, for a conservative maximum of $0.12 per flow, excluding the briefing-time step-1 generation.

Since DEC-261202-feedback-round, a team issue may carry `thought_flow`, stored in `team_issues.thought_flow_json` (migration `0030`). Its shape is `{question, issues[4], step2: {<issue>|"아직 잘 모르겠어요": {question, keywords[3], clues[3], next: {<keyword>|<clue>|"아직 모르겠어요": {question, keywords[3]}}}}, step3_clues[3]}`. When it is set, `thought_start` and `/v1/ai/thought-next` (`source: "authored"`) come from it. Otherwise AI steps apply the quality rules in `src/core/thought-authored.ts`, with one retry before the default step.

- `POST /v1/ai/thought-why` — `{answers}` → `{question, hints[3], fallback}`.
- `POST /v1/ai/thought-polish` — `{text}` → `{text, changed, fallback}`. Polishing is limited to spelling and connectives; if most of the user's words would not survive, the original is returned.

### Opinion map

The opinion map (Phase 6) uses public issue comments only (deleted and viewer-blocked comments are excluded). It requires at least 15 visible comments, at least 2 non-`기타` groups, and at least 3 comments per returned group. Smaller AI-produced groups merge into an AI-produced `기타` group, and malformed output is rejected rather than repaired with keyword/rule-based grouping.

The cached analysis is regenerated only when a public comment was added or edited since the last successful analysis and at least one minute has passed since that analysis. Deletions, admin hides, and viewer blocks do not trigger regeneration. AI requests use the existing D1 UTC-month shared reservation/ledger (`SUMMARY_MONTHLY_CAP_MICROS`-capped, unset = unlimited). At the cap or on provider failure, serve the prior cached result, or `unavailable` when no valid cache exists. The schema is in `0013_opinion_map.sql`.

| Method | Path | Auth | Request / response | Main errors / notes |
| --- | --- | --- | --- | --- |
| GET | `/v1/articles/:id/opinion-map?comments_offset=0` | Optional bearer; an invalid supplied bearer is 401 | `{state,header,public_comment_count,analyzed_at,groups,comments,has_more_comments,cached}`; each group has id/name/count/percent/core claim/reasons/comment IDs/mine/my comment | `state=insufficient` below 15 with 20-comment pages; `state=unavailable` if no valid cache and generation cannot complete; 400 for an invalid offset, 404 for no mapped issue |
| GET | `/v1/articles/:id/opinion-map/intersection?group_a=&group_b=&page=1` | Public | `{group_a,group_b,common_points,divergence,page,pages,none}`; two common points per page | 400 for invalid group/page; 404 for an unknown group pair or missing analysis; no data is synthesized by keyword rules |
| POST | `/v1/comments/:id/opinion-map-correction` | Bearer required; comment owner only | `{requested_group: string|null}`; stores `comment_id`, the current group, and the requested group/none in `comment_reports` | 201 stored report; 400 for an invalid group; 404 if the comment is not owned, not mapped, or absent from cache; never reclassifies automatically |

The demo alignment contract is 3–5 groups (4 by default), ≥3 comments per group, 2–10 character names, 2–3 reasons, 0–3 intersections, and leftovers in the largest group. Regeneration follows the visible signature (id + edit time, including delete/hide) with a 120-second lock and one rerun when the set changes while a run is in flight.

The opinion-map response also adds `common_ground: [{point, comment_count, group_count, group_ids}]` (0–2 points) per DEC-261202-feedback-round. A point needs cited comments from at least two groups.

### Booth mode

The app's event booth flow (`?issue=<id>&booth=1`) reuses the anonymous session, issue, comment, opinion-map, and v2 thought routes. Only two booth-specific writes exist, and both require `Authorization: Bearer <token>` and a public issue id (otherwise `401 login_required` / `404 not_found`). There is no gift route.

- `GET /v1/booth/{issueId}/me` → `{"survey_at":1764633600}` or `{"survey_at":null}`.
- `POST /v1/booth/{issueId}/survey` — `{"answers":{"q1":4,"q6":"고쳐서 썼다","q10_other":"","q11":"좋아요"}}` → `{"submitted_at":…}`. Keys match `q<1–2 digits>` or `q<n>_other` (1–24 keys), and values are integers 1–5 or strings of at most 500 characters. Question wording lives in the app. A resubmission replaces the answers and keeps the first submission time.
- `POST /v1/booth/{issueId}/events` — `{"events":[{"step":"briefing","action":"chip","value":"수험생"}]}` → `{"accepted":1}`. 1–20 rows; `step`/`action` are lowercase `[a-z0-9_]{1,32}` tokens and `value` is at most 200 characters. This is logging only and is never read by the public API.

Migration `0029_booth_mode.sql` adds the private `booth_surveys` and `booth_events` tables (DEC-261202-booth-mode).

### Activity events

`POST /v1/events` (authenticated) accepts `{events:[{article?,step,action,value}]}` with 1–30 rows and stores them in `app_events`.

### Briefing structure fields

Newly generated briefings add the following fields to the existing `briefing` object. The issue-level `summary` and briefing `body`, `unconfirmed`, `perspectives`, `concerns`, and `related` (selected by internal `related_refs`) are unchanged.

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

Validation: `question` is one ≤160-character question in the tentative `-ㄹ까요?` form — the syllable before `까요?` ends in ㄹ, e.g. `~할까요?`, `~일까요?`, `~있을까요?` — and never a plain statement question such as `~해요?`. New `facts` has three ordered items (event, confirmed spread, current response), each requesting one concise source-grounded 해요체 sentence (validator: one or two sentences, ≤300 characters). Cached two-item briefings are served without regeneration, including for team issues. `fact_titles` is returned only when the headings match the facts one for one.

`impacts` has 3–4 unique stakeholder labels (≤32 characters, each a person or group phrase such as `수험생`, `이미 합격한 사람`, `시험을 앞둔 학생`, never a topic, institution, number, or sentence), and each label gets one ≤240-character 해요체 sentence for `change`, `worry`, and `unknown`, written from that stakeholder's standpoint. `thought_start.question` keeps its older single-sentence `요?` rule. Policy announcements and official statistics are prioritized as source material, and unsupported rules or numbers must not be invented. Existing body/perspective/concern/related limits remain unchanged. The briefing request input cap remains 48,000 UTF-8 bytes.

Cached briefings keep the looser reading rules, so rows generated before this contract stay readable (plain `~해요?` questions, topic chips, one-sentence facts; `parseCachedBriefing` accepts one or two sentences per paragraph). Missing additive fields serialize as `null` so clients can show a fallback.

Briefing generation uses source bodies only inside the server-side AI prompt, exact source IDs, strict schema/local validation, and the existing UTC-month reservation ledger (`SUMMARY_MONTHLY_CAP_MICROS`-capped, unset = unlimited). The persisted briefing cache is revalidated against the current issue source and related-candidate ID allowlists before response serialization. Invalid output, cap exhaustion, or provider failure leaves `briefing_data` null or retains the previous cache, and API responses never include raw source bodies.

### Notices

- `GET /v1/notices` — public, no auth, no body. `200 {"items":[{"id":1,"title":"점검 안내","body":"...","pinned":0,"created_at":2,"updated_at":3}]}`. Published rows only, newest first, normal public CORS. An unsupported method/path returns `404 not_found`.
- Notice rows are ordered strictly by `created_at DESC,id DESC` (the optional pinned flag is metadata only). The API decision replaces the former static app notice source; fetching and rendering notices in prism-app is a separate app change. Admin notice management lives in the Admin API below.

## Admin API

The separate `prism-admin` Worker calls JSON routes over a Cloudflare Service Binding and sends `Authorization: Bearer <ADMIN_TOKEN>`. `ADMIN_TOKEN` is a Worker secret compared in constant time. If it is unset, every admin route returns `404 {"error":"not_found"}`; if it is set, a missing or invalid bearer returns `401 {"error":"unauthorized"}`. No admin HTML is served here. The admin Worker uses the Service Binding, so its origin is not added to `PRISM_CORS_ORIGIN`.

Unless otherwise stated, admin routes return JSON and use `400 {"error":"invalid_input"}` for invalid query/body fields. All mutations append `admin_audit_log` entries with `actor:"ADMIN"`. Paging defaults to `limit=50&offset=0`, with limit 1–100 and offset 0–10,000.

### Comment moderation

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/comments?status=recent&limit=50&offset=0` | `status=recent` (default) or `reported`; `reported` includes only comments with at least one unresolved report | `200 {"items":[{"id":1,"issue_id":2,"article_id":3,"parent_id":null,"author_id":4,"body":"...","created_at":123,"deleted_at":null,"admin_hidden_at":null,"reports":[{"reason":"스팸·광고","note":null,"created_at":124}]}]}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/comments/{id}/hide` | No body | `200 {"status":"ok","hidden":true}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/comments/{id}/unhide` | No body | `200 {"status":"ok","hidden":false}` | `401 unauthorized`; `404 not_found` |
| DELETE | `/admin/api/comments/{id}` | No body; hard-deletes without replies, otherwise tombstones | `200 {"status":"ok"}` | `401 unauthorized`; `404 not_found` |

Hidden comments remain visible in admin data but are omitted from public comment/reply lists, visible counts, and Opinion Map input. Unhide is reversible until deletion.

### Dashboard, reports, and users

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/dashboard` | No body | `200 {"day":{"date":"2026-11-23","time_zone":"Asia/Seoul","signups":1,"comments":2,"reports":1},"open_reports":3,"issues":{"live":4,"archived":5,"team_published":2,"team_draft":1,"hidden":1},"ai_spend":{"month":"2026-11","spent_micros":12345},"last_scheduled_run":{"started_at":1,"finished_at":2,"status":"ok","summary":{"clusters":4}}}`; the run summary is `null` before the first retained run | `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/reports?limit=50&offset=0` | Unresolved only; paging | `200 {"items":[{"id":1,"comment_id":2,"reporter_id":3,"reason":"스팸·광고","note":null,"block_user":0,"created_at":4,"resolution":null,"resolved_at":null,"resolved_by":null,"body":"...","comment_author_id":5,"issue_id":6}]}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/reports/{id}/resolve` | `{"resolution":"processed"}` or `{"resolution":"rejected"}` | `200 {"status":"ok","resolution":"rejected","resolved_by":"ADMIN"}`; resolved rows disappear from both unresolved report lists | `400 invalid_input`; `401 unauthorized`; `404 not_found` if absent or already resolved |
| GET | `/admin/api/users?q=&limit=50&offset=0` | Optional `q` (≤100 chars; id, nickname, or email substring); paging | `200 {"items":[{"id":1,"nickname":"...","email":"...","created_at":2,"suspended_at":null,"suspension_reason":null,"suspended_until":null}]}`; password hashes and session tokens are never returned | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/users/{id}` | No body | `200 {"item":{"id":1,"nickname":"...","email":"...","created_at":2,"suspended_at":null,"suspension_reason":null,"suspended_until":null,"comments":[{"id":3,"issue_id":4,"article_id":5,"parent_id":null,"body":"...","created_at":6,"edited_at":null,"deleted_at":null,"admin_hidden_at":null}]}}`; at most 100 newest comments | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/users/{id}/suspend` | `{"reason":"optional, ≤240 chars","until":1790000000}`; either field may be omitted/null; `until` is a future Unix second | `200 {"status":"ok","suspended":true,"suspended_until":1790000000}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/users/{id}/unsuspend` | No body | `200 {"status":"ok","suspended":false}` | `401 unauthorized`; `404 not_found` |

Suspended accounts cannot create/edit/delete comments or replies, report comments, submit Opinion Map corrections, or create/edit/delete thoughts. These writes return `403 {"error":"user_suspended"}`. The shipped app maps unknown 403 codes to its generic request-failure message. `user_suspended` is the distinct 403 error described here.

### Operator routes

The demo-web alignment (DEC-261210) added operator routes. All are JSON routes guarded by `ADMIN_TOKEN` verification.

- `GET /admin/api/overview` — operations overview JSON.
- `POST /admin/api/issues/:id/regenerate-map` — deletes the team issue's cached opinion-map analysis and lock so the next read rebuilds it. Returns `200 {"status":"ok","action":"regenerate-map","started":true}`, or `404 not_found` when the issue is missing.
- `GET /admin/api/export?table=participants|comments|thoughts|events|users` — CSV export per table. An unsupported table returns `400 invalid_input`.

### Crawled issue moderation

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/crawled-issues?q=&limit=50&offset=0` | Optional title substring `q` (≤120 chars); live and archived pools; paging | `200 {"items":[{"id":1,"title":"...","category":"사회","updated_at":2,"live":1,"hidden_at":null,"pinned_position":null}]}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/hide` | No body | `200 {"status":"ok","action":"hide"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/unhide` | No body | `200 {"status":"ok","action":"unhide"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/pin` | No body; maximum 3 pinned crawled issues; pin order is insertion order | `200 {"status":"ok","action":"pin"}` | `401 unauthorized`; `404 not_found`; `409 {"error":"pin_limit"}` |
| POST | `/admin/api/crawled-issues/{id}/unpin` | No body | `200 {"status":"ok","action":"unpin"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/crawled-issues/{id}/regenerate-briefing` | No body; clears `briefing_data` and that issue's `summary_backoff` row so the existing scheduled summarizer can retry | `200 {"status":"ok","action":"regenerate-briefing"}` | `401 unauthorized`; `404 not_found` |

Hidden/pinned metadata is keyed by the stable crawler `issue_id`, independent of live-generation/archive movement. Hidden issues are excluded from public home/issues/detail and Opinion Map paths (detail and Opinion Map resolve as 404). Pinning sorts before normal home/list ordering, and hidden issues remain visible in admin results.

### Team issue publication

Team issues live in `team_issues`/`team_issue_sources`, separate from crawler generation/archive. Existing rows migrate as `published`; newly created issues default to `draft`. Source links reuse existing Article rows and public issue/feed `articles`. Drafts are excluded from every public team-issue read.

Issue JSON (POST and full-replacement PUT):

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

Validation: category is one of the eight API categories; title ≤160, summary ≤1000, body ≤32,000 Unicode code points. `image_url` is null or a credential-free HTTP(S) URL ≤2048 characters, image attribution is null or ≤240 characters, and both image fields must be null or both supplied. `thought_chips` has exactly `important` and `opposing_concerns`, each up to 8 non-empty strings of ≤120 characters. Provide 1–8 sources: provider ≤80, title ≤300, parseable `published_at` (≤64 characters), credential-free HTTP(S) URL ≤2048, and attribution ≤240. Duplicate source URLs are rejected. Optional POST `status` is `draft|published`.

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/admin/api/issues` | No body | `200 {"items":[TeamIssue]}` including drafts, newest updated first; each item includes `status` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues` | The TeamIssue JSON above; optional `status`, default `draft` | `201 {"item":TeamIssue}`; the item adds `id`, `created_at`, `updated_at`, `status`, and sources add `article_id` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/issues/{id}` | No body | `200 {"item":TeamIssue}` including draft status | `401 unauthorized`; `404 not_found` |
| PUT | `/admin/api/issues/{id}` | The full TeamIssue JSON above (not a partial patch; status unchanged) | `200 {"item":TeamIssue}` | `400 invalid_input`; `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues/{id}/publish` | No body | `200 {"status":"published"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues/{id}/unpublish` | No body | `200 {"status":"draft"}` | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/issues/{id}/regenerate-briefing` | No body; published team issues only; marks the cached briefing stale (`briefing_stale_token`) and clears its `team_issue` backoff row. The previous briefing stays public until the next successful generation | `200 {"status":"ok","action":"regenerate-briefing"}` | `401 unauthorized`; `404 not_found` |
| DELETE | `/admin/api/issues/{id}` | No body; removes source links and only unreferenced source Article rows owned by the admin source path | `200 {"status":"ok"}` | `401 unauthorized`; `404 not_found` |

Published team issues receive an AI briefing through the same scheduled AI stage as crawler issues: the same prompt/schema, local validation, OpenRouter adapter, UTC-month reservation ledger, and `summary_backoff` semantics (backoff kind `team_issue`). The prompt input is the admin-written summary and body plus the source titles and providers, and `source_ref` values are the team issue's source `article_id`s. Both crons reserve one target slot per invocation for a published team issue, independently of the crawled-issue quota. The generated briefing is cached in `team_issues.briefing_data`/`briefing_model`.

A full-replacement `PUT /admin/api/issues/{id}` never clears that cache. When the summary, body, or source list (URL, title, provider, order) changes, it sets a new `briefing_stale_token` and clears the `team_issue` backoff row; title, image, chip, and thought-flow edits leave the briefing untouched. The scheduled stage selects published rows whose briefing is NULL or stale, and its write is guarded by the token it read, so a generation that races with a newer edit is discarded and the row stays due. On provider, validation, or budget failure the previous briefing stays public (DEC-261209-team-briefing-authored-5d1e).

Admins may also send `authored_briefing: {question, impacts, facts, fact_titles, related}` (exactly these keys; a null field means AI). Values must pass the public projection rules: question is one sentence with one `?`, ending in `요?`, ≤160 characters; impacts are 3–4 unique `{situation,change,worry,unknown}` 해요체 rows; facts are 1–3 해요체 paragraphs ≤300 characters with optional same-length `fact_titles` ≤60; related is ≤8 `{url,image_url,video_url}` whose URL is one of the submitted sources or a public same-category article with a body. Invalid input returns `400 {"error":"invalid_briefing","detail":"<Korean message>"}`.

The overrides are stored in `team_issues.briefing_authored_json` with related items resolved to article snapshots, are never written by the generator, and replace the matching AI fields in the public projection. Omitting the key on PUT keeps the stored overrides; `null` clears them. Migration `0033_team_briefing_authored.sql` adds both columns, so apply it before deploying a build that uses them.

The public projection uses the cached briefing only when it still validates against the team issue's current source article IDs and its empty related-candidate set; otherwise it falls back to the deterministic briefing built from the admin-written summary, body, and thought chips. Team responses keep `summary`, `body`, `thought_chips`, `kind:"team"`, and `ai_generated:false` unchanged. Draft team issues are never generated.

Team issues are commentable through the existing comment routes: `GET`/`POST /v1/issues/{id}/comments` resolves the team issue directly, and `/v1/articles/{article_id}/comments` resolves its source articles. Draft team issues return 404. Migration `0027_team_issue_briefing.sql` adds the two briefing columns, so apply it before deploying a build that reads them. Until it is applied, the scheduled team-briefing select logs `team_briefing_unavailable` and returns no targets, so the cron keeps running without team briefings.

### Notices and audit log

| Method | Path | Request | Success response | Errors |
| --- | --- | --- | --- | --- |
| GET | `/v1/notices` | Public, no auth, no body | `200 {"items":[{"id":1,"title":"점검 안내","body":"...","pinned":0,"created_at":2,"updated_at":3}]}`; published only, newest first; normal public CORS | `404 not_found` for an unsupported method/path |
| GET | `/admin/api/notices` | No body | `200 {"items":[Notice]}` including drafts, newest updated first | `401 unauthorized`; `404 not_found` |
| POST | `/admin/api/notices` | `{"title":"≤120 chars","body":"≤10000 chars","published":false,"pinned":false}`; title/body non-empty; at most 3 pinned notices | `201 {"item":Notice}` | `400 invalid_input`; `401 unauthorized`; `409 {"error":"pin_limit"}` |
| PUT | `/admin/api/notices/{id}` | Full notice JSON (not a patch) | `200 {"item":Notice}` | `400 invalid_input`; `401 unauthorized`; `404 not_found`; `409 pin_limit` |
| DELETE | `/admin/api/notices/{id}` | No body | `200 {"status":"ok"}` | `401 unauthorized`; `404 not_found` |
| GET | `/admin/api/audit-log?target_type=&action=&target_id=&limit=50&offset=0` | Optional exact `target_type` (≤40 chars), `action` (≤80), `target_id` (≤80); paging | `200 {"items":[{"id":1,"actor":"ADMIN","action":"comment.hide","target_type":"comment","target_id":"2","summary":{},"created_at":3}]}` newest first | `400 invalid_input`; `401 unauthorized`; `404 not_found` |

Audit entries are append-only, and `summary` excludes credentials and stores only operation-relevant metadata.

### Dashboard calculation and scheduled run history

`day` counters use Asia/Seoul midnight-to-midnight. `ai_spend.month` is the current UTC month in the existing `summary_budget` ledger. `last_scheduled_run` stores the last completed scheduled ingestion summary, and `scheduled_run_summaries` retains the newest 100 rows. Persisting a run summary is best-effort and cannot fail the scheduled ingestion.

The schema for these routes is in migration `0024_admin_extended.sql`.

## Operations

### Passwords and sessions

Passwords use native `node:crypto` scrypt at the OWASP Password Storage Cheat Sheet settings `N=2^15, r=8, p=3`, with 16 random salt bytes and a 32-byte key. `maxmem` is explicitly 64 MiB, above `128*N*r` (32 MiB). Stored hashes are self-describing: `scrypt$ln=15,r=8,p=3$<base64url-salt>$<base64url-digest>`. Verification accepts only the two approved OWASP scrypt profiles and bounds-checks their parameters.

No legacy Argon2id verifier or `@noble/hashes` dependency is retained. The `PASSWORD_HASH_LIMITER` Workers Rate Limiting binding caps KDF executions at 30 per 60 seconds per Cloudflare location per SHA-256 digest of the normalized account email; the raw email is not the key. It runs after the atomic D1 per-IP limiter and immediately before every hash. The binding is approximate and eventually consistent. Distributed IP/account attacks can still increase aggregate KDF load, but one account no longer consumes the KDF bucket shared by all accounts.

Session tokens are 32 random bytes, returned once, stored only as SHA-256 digests, and expire after 24 hours. Login/register share an atomic D1 per-IP counter: one UPSERT/RETURNING increments a 900-second fixed window; attempts 1–15 are allowed and 16+ are rejected. Expired IP rows are pruned on requests. Request bodies are capped at 8,192 bytes, feeds are 20 rows per page, and the offset cap is 10,000.

### CORS and security headers

Configure `PRISM_CORS_ORIGIN` as a comma-separated list. The default includes Tauri origins (`tauri://localhost`, `https://tauri.localhost`, `http://tauri.localhost`) and Trunk `http://localhost:1420`. Do not add broad wildcards. All API responses carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

### Environment variables and bindings

| Name | Kind | Purpose |
| --- | --- | --- |
| `DB` | D1 binding | Database `prism-api` |
| `PASSWORD_HASH_LIMITER` | Rate Limiting binding | 30 KDF runs per 60 seconds per account-email digest |
| `PRISM_CORS_ORIGIN` | var (comma list) | Allowed origins |
| `ARTICLE_BODY_RETENTION_DAYS` | var, `30` | Body retention days |
| `PUBLIC_TEAM_ONLY` | var | Team-only public feed |
| `LATEST_APP_VERSION` | var | `latest` in `/v1/app/version` |
| `OPENROUTER_MODEL` | var | Default generation model |
| `OPENROUTER_FALLBACK_MODELS` | var (comma list) | Default model fallbacks |
| `OPENROUTER_DRAFT_MODEL` | var | Draft model, default `anthropic/claude-haiku-5.5`, fallback `anthropic/claude-haiku-4.5` |
| `OPENROUTER_MAP_MODEL` | var | Opinion map model, default `anthropic/claude-sonnet-5.5`, fallbacks `anthropic/claude-haiku-5.5,anthropic/claude-haiku-4.5` |
| `SUMMARY_MONTHLY_CAP_MICROS` | var (USD µs) | Monthly AI cap; unset/0 means unlimited |
| `OPENROUTER_API_KEY` | secret | OpenRouter key; generation is skipped without it |
| `ADMIN_TOKEN` | secret | Admin bearer comparison |
| `E2E_MODE`, `OPENROUTER_BASE_URL` | E2E local config only | Use the mock provider |
| `MOCK_PORT`, `E2E_PORT` | optional | E2E ports |
| `PRISM_BACKFILL_LOCAL` | temporary backfill window only | Enables the unregistered backfill cron |

Other tasks keep using `OPENROUTER_MODEL`/`OPENROUTER_FALLBACK_MODELS`. Drafts and opinion maps use the per-task model vars above.

### Schema migrations

Migrations live in `migrations/` and are applied with `npx wrangler d1 migrations apply prism-api` (`--local` for local). File names are schema references.

- `0001_schema.sql`–`0008_figma_categories.sql`: base schema, eight categories, article bodies, issue clusters, AI summaries, atomic issue generations, operations indexes, Figma categories.
- `0009_home_view_cursors.sql`–`0012_comments_edited_at.sql`: home cursor, comment threads, article comment backfill, edit timestamps.
- `0013_opinion_map.sql`: opinion map.
- `0014_activity_briefing.sql`: activity, M01, structured briefings.
- `0015_public_profile.sql`: public profile and recommendation settings.
- `0016_issue_archive.sql`, `0017_backfill_state.sql`: issue archive and backfill state.
- `0018_summary_backoff.sql`–`0020_anonymous_identity.sql`: summary backoff, article rewrites, anonymous identity.
- `0021_article_image.sql`–`0034_demo_align.sql`: article image/video, change notes, admin tools, nickname claims, thought flow v2, team issue briefings, nullable change notes, booth mode, team thought flow, admin-authored briefings, demo alignment.

### Logs and cleanup

An hourly cron deletes expired sessions and auth-attempt windows. Migration `0007_operations_indexes.sql` adds query indexes for session cleanup/ownership, category recency, comments, thoughts, summary selection, and active issue ordering. One structured JSON `scheduled_run` log summarizes pruning counts, per-category crawl attempted/stored counts, failures by error type, rebuilt cluster count, generated/skipped summaries, and monthly budget spent versus cap in USD micros. Logs contain no user identifiers, credentials, tokens, or article content.

## Legal and data-rights notes

Collection is Daum direct crawling only. Naver is excluded because its news hosts disallow all paths in `robots.txt`. DEC-005 records the user's "학술연구의 경우, 수집 가능함." as an unverified `[Assumption]`, not a legal licence.

The checked article footer states `Copyright © 연합뉴스. 무단전재 -재배포, AI 학습 및 활용 금지`. TestFlight distribution may exceed the assumed research scope, and a public release requires a rights re-check.

Research-scoped bodies are stored as plain text only, never returned by public APIs, attributed to the original URL/publisher, and nulled after 30 days (`ARTICLE_BODY_RETENTION_DAYS` is `30`, and the cron nulls expired bodies). The AI rewrite pipeline removes attribution/licence sentences, drops 10% of the sentences into a degraded copy that produces a report, and then produces the rewrite from the report plus the cleaned original. Only the derived report and rewrite are public; the crawled body stays private.

## License

The source code in this repository is licensed under the [Apache License 2.0](LICENSE). The copyright notice is `Copyright 2026 NorangTongDal`; the contributor list and attribution notice are in [NOTICE](NOTICE).

The license covers source code only. Prism and NorangTongDal characters, logos and design assets are not covered, including assets added to this repository later or distributed by other Prism repositories. They are Copyright 2026 NorangTongDal, all rights reserved: not licensed under the Apache License 2.0, with no right to copy, modify or redistribute them.

Third-party software and content remain under their own licenses.

Section 6 of the Apache License 2.0 grants no rights to trade names, trademarks, service marks or product names. Having this repository does not give you the right to present "Prism" or "NorangTongDal" names or logos as your own.
