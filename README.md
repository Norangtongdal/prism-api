# Prism API — Cloudflare Worker + D1

The API is a TypeScript Cloudflare Worker backed by D1. DEC-004 changes P1 to Daum-only direct news-page crawling (Naver is excluded because its news hosts disallow all paths in `robots.txt`), with article-body storage as the intended contract. This replacement is not implemented yet: the checked-in Worker still uses Naver Search API and Kakao web search and stores metadata only. The Kakao search path is planned to be replaced, not retained, because direct Daum page crawling no longer needs a search API key. P1 body persistence is blocked pending confirmation of publisher rights: the checked Daum article footer states `Copyright © 연합뉴스. 무단전재 -재배포, AI 학습 및 활용 금지`. Do not run or deploy a crawler until authorization for the intended D1 storage/use is confirmed. OpenRouter summaries remain a later phase, not implemented. The source comparison endpoint groups recent articles by category, not verified opposing viewpoints.

## Local development

Requirements: Node.js and npm. Install exact, lockfile-pinned dependencies with `npm ci`, apply the local schema and migrations (including `0002_eight_categories.sql`) with `npx wrangler d1 migrations apply prism-api --local`, then run `npx wrangler dev --port 8787`. Visit `http://127.0.0.1:8787/health`. This uses Wrangler's local D1 state; production data is separate. Do not apply remote migrations without explicit approval.

## Provider keys

The current checked-in adapter still expects `NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`, and `KAKAO_REST_KEY`, but none are required by the decided Daum-only crawler. Do not configure new search keys for the target ingestion design. Existing hourly cron remains `0 * * * *`; the direct crawler and its key removal are not implemented while P1 rights authorization is pending.

## Daum-only P1 target (blocked)

Candidate section URLs verified readable on 2026-10-26 are `/breakingnews/politics`, `/economic`, `/society`, `/foreign`, `/digital`, `/culture`, `/life`, and `/sports` under `https://news.daum.net`. Their extracted results were identical, so distinct category semantics still need fixture/runtime verification. `news.daum.net/robots.txt` and `v.daum.net/robots.txt` returned HTTP 404; the intended runtime rule is 404=allow, while 5xx/timeout=deny and any returned `Disallow` must be honored. A checked article at `https://v.daum.net/v/20261026230935962` carries the copyright/AI-use notice above. P1 implementation is blocked until full-body storage and intended use are authorized.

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

`GET /health`, `GET /v1/categories`, `GET /v1/articles` (`category`, `q`, `sort`, `offset`), `GET /v1/articles/{id}`, `GET /v1/articles/{id}/perspectives`, `POST /v1/auth/register`, `POST /v1/auth/login`, `POST /v1/auth/logout`, `GET/PUT /v1/me/interests`, `GET /v1/me/saved`, `POST/DELETE /v1/me/saved/{id}`, `GET/POST /v1/articles/{id}/comments`, and `GET/POST /v1/me/thoughts`. Authenticated routes require `Authorization: Bearer <token>`.

Email/password accounts omit email ownership verification and recovery by product decision. Duplicate registration returns 409 and therefore reveals that an email is already registered; this account-enumeration trade-off is accepted for parity with the original API. Treat this service as research infrastructure rather than a production identity provider.

## Sample articles

`seeds/sample_articles.sql` holds six approved, clearly fictional placeholder articles (provider `Prism 샘플`, titles prefixed `[샘플]`, URLs under `https://example.com/prism-sample/1`–`6`, categories 정치/경제/사회/IT과학×2/문화, `published_at` `2026-10-26T09:00:00+09:00`, `fetched_at` `1792972800`). They let internal testers see a non-empty feed while provider keys are unconfigured; they are not real news. The file contains only `INSERT OR IGNORE INTO articles` statements, so re-running it adds nothing because `articles.url` is `UNIQUE`; it never deletes or updates rows. The shared category contract is 정치, 경제, 사회, 국제, IT과학, 문화, 생활, 스포츠.

Apply locally after the migrations: `npx wrangler d1 execute prism-api --local --file seeds/sample_articles.sql`. Check with `npx wrangler d1 execute prism-api --local --command "SELECT id,title,category FROM articles WHERE provider='Prism 샘플'"`. Applying it to the remote (production) database is a separate, explicitly approved step and is not documented as a default. `test/sample-feed.test.ts` verifies the statement allowlist, the six feed rows, the app's `Article` fields, category/related/search behavior, idempotency, and that unrelated rows and user references stay unchanged.

Production status: on 2026-10-26 these six rows (ids 1–6) were inserted once into the production D1 database `prism-api` behind `https://prism.bdev.io` by explicit user approval, and are therefore visible to every client. They are retained until a separate approval decides otherwise; do not remove them or re-run the seed against production without such approval.
