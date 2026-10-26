# Prism API — Cloudflare Worker + D1

The API is a TypeScript Cloudflare Worker backed by D1. DEC-004 changes ingestion to direct Daum News pages only; Naver is excluded because its news hosts disallow all paths in `robots.txt`. Seven categories use server-rendered `news.daum.net/news/{section}` pages; sports is unmapped because `sports.daum.net` is client-rendered and its robots file disallows the candidate internal API paths. DEC-005 records the user's “학술연구의 경우, 수집 가능함.” as an unverified `[Assumption]`, not a legal license. The checked article footer states `Copyright © 연합뉴스. 무단전재 -재배포, AI 학습 및 활용 금지`; TestFlight distribution may exceed the assumed research scope, and public release requires a rights re-check. Research-scoped bodies are stored as plain text, never returned by public APIs, attributed to the original URL/publisher, and nulled after 30 days. `GET /v1/issues` exposes deterministic 48-hour title/body-token clusters with metadata-only article cards; shared category alone never creates an issue. Clustering is bounded to 150 articles, 20,000 source characters, 256 unique/1,024 scanned tokens per title/body, 25,000 title-posting expansions, and 2,048 candidate pairs per cron run. Thresholds are an initial heuristic; evaluate false merges/splits before relying on clusters for summaries. OpenRouter summaries remain a later phase, not implemented.

## Local development

Requirements: Node.js and npm. Install exact, lockfile-pinned dependencies with `npm ci`, apply the local schema and migrations (including `0002_eight_categories.sql` and `0003_article_bodies.sql`) with `npx wrangler d1 migrations apply prism-api --local`, then run `npx wrangler dev --port 8787`. Visit `http://127.0.0.1:8787/health`. This uses Wrangler's local D1 state; production data is separate. Do not apply remote migrations without explicit approval.

## Cron ingestion and retention

The Daum-only direct crawler uses no search API credentials. The hourly cron remains `0 * * * *`. `ARTICLE_BODY_RETENTION_DAYS` is a non-secret Wrangler var set to `30`; cron nulls expired body text. The crawler uses a fixed User-Agent and host allowlist, checks robots per host/path (404 allows; timeout/5xx deny), blocks redirects, and bounds response sizes/timeouts. A single run makes at most 30 external fetches (2 robots + 7 section lists + 3 article pages per mapped category), below the Workers Free 50-subrequest limit; requests are sequential and D1 operations remain below the internal subrequest limit. Sports stays unmapped until a permitted server-rendered source exists.

## Daum-only P1 target (partial categories)

Server-rendered section links observed on 2026-10-27: `politics`, `economy`, `society`, `world`, `tech`, `culture`, and `life` under `https://news.daum.net/news/`. Sports is unmapped: `https://sports.daum.net/` is a client-rendered shell and its robots file disallows `/media-api/` and `/prx/`; do not call these endpoints. `news.daum.net/robots.txt` and `v.daum.net/robots.txt` returned HTTP 404; runtime policy is 404=allow, while 5xx/timeout=deny and returned `Disallow` must be honored. The server-rendered fixture structure is `<ul class="list_newsheadline2">` with `<a class="item_newsheadline2" href="https://v.daum.net/v/...">`, title `.tit_txt`, publisher `.txt_info`. Body storage is non-public, plain-text only, attributed, and nulled after 30 days. Academic-research permission remains an assumption; re-check before public release.

Provider title cleanup uses `entities` 8.1.0, a zero-runtime-dependency HTML5 decoder, to preserve Python `html.unescape` behavior for named and numeric references.

## Passwords, sessions, and limits

Passwords use native `node:crypto` scrypt at OWASP Password Storage Cheat Sheet settings `N=2^15, r=8, p=3`, with 16 random salt bytes and a 32-byte key. `maxmem` is explicitly 64 MiB, above `128*N*r` (32 MiB). Stored hashes are self-describing: `scrypt$ln=15,r=8,p=3$<base64url-salt>$<base64url-digest>`. Verification accepts only the two approved OWASP scrypt profiles and bounds-checks their parameters. Production D1 had 0 users before deployment, so no legacy Argon2id verifier or `@noble/hashes` dependency is retained. The `PASSWORD_HASH_LIMITER` Workers Rate Limiting binding caps hash executions at 30 per 60 seconds per Cloudflare location on one fixed key; it runs after the D1 per-IP limiter and immediately before every hash. The binding is approximate and eventually consistent, so a large attack can briefly cause legitimate requests to receive 429. The previous Argon2id production login window measured CPU P99 1,460,756 µs; after scrypt, the production smoke window (8 requests, including one nonexistent-email login) measured CPU P50 746 µs, CPU P99 235,184 µs and wall P99 481,220 µs. The login curl took 0.971196 s total. The mixed-request P99 is a production proxy for the one KDF request, not per-operation tracing. At the configured limit, 30 × 235.184 ms is approximately 7.06 CPU seconds/minute/location; eventual consistency can exceed that estimate. Session tokens contain 32 random bytes, are returned once, stored only as SHA-256 digests, and expire after 24 hours. Login/register also share an atomic D1 per-IP counter: one UPSERT/RETURNING increments a 900-second fixed window; attempts 1–15 are allowed and 16+ are rejected. Expired IP rows are pruned on requests. Request bodies are capped at 8192 bytes; feeds are 20 rows/page and offset is capped at 1000.

Configure `PRISM_CORS_ORIGIN` as a comma-separated list. The default includes Tauri origins (`tauri://localhost`, `https://tauri.localhost`, `http://tauri.localhost`) and Trunk `http://localhost:1420`. Do not add broad wildcards. All API responses carry `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

## Verify

```sh
npm ci
npx tsc --noEmit
npx vitest run
```

## Endpoints

`GET /health`, `GET /v1/categories`, `GET /v1/articles` (`category`, `q`, `sort`, `offset`), `GET /v1/articles/{id}`, `GET /v1/articles/{id}/perspectives`, `GET /v1/issues`, `POST /v1/auth/register`, `POST /v1/auth/login`, `POST /v1/auth/logout`, `GET/PUT /v1/me/interests`, `GET /v1/me/saved`, `POST/DELETE /v1/me/saved/{id}`, `GET/POST /v1/articles/{id}/comments`, and `GET/POST /v1/me/thoughts`. Authenticated routes require `Authorization: Bearer <token>`.

Email/password accounts omit email ownership verification and recovery by product decision. Duplicate registration returns 409 and therefore reveals that an email is already registered; this account-enumeration trade-off is accepted for parity with the original API. Treat this service as research infrastructure rather than a production identity provider.

## Sample articles

`seeds/sample_articles.sql` holds six approved, clearly fictional placeholder articles (provider `Prism 샘플`, titles prefixed `[샘플]`, URLs under `https://example.com/prism-sample/1`–`6`, categories 정치/경제/사회/IT과학×2/문화, `published_at` `2026-10-26T09:00:00+09:00`, `fetched_at` `1792972800`). They let internal testers see a non-empty feed independent of direct crawler availability; they are not real news. The file contains only `INSERT OR IGNORE INTO articles` statements, so re-running it adds nothing because `articles.url` is `UNIQUE`; it never deletes or updates rows. The shared category contract is 정치, 경제, 사회, 국제, IT과학, 문화, 생활, 스포츠; sports is currently unmapped for Daum ingestion.

Apply locally after the migrations: `npx wrangler d1 execute prism-api --local --file seeds/sample_articles.sql`. Check with `npx wrangler d1 execute prism-api --local --command "SELECT id,title,category FROM articles WHERE provider='Prism 샘플'"`. Applying it to the remote (production) database is a separate, explicitly approved step and is not documented as a default. `test/sample-feed.test.ts` verifies the statement allowlist, the six feed rows, the app's `Article` fields, category/related/search behavior, idempotency, and that unrelated rows and user references stay unchanged.

Production status: on 2026-10-26 these six rows (ids 1–6) were inserted once into the production D1 database `prism-api` behind `https://prism.bdev.io` by explicit user approval, and are therefore visible to every client. They are retained until a separate approval decides otherwise; do not remove them or re-run the seed against production without such approval.
