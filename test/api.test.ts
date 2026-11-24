/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { hashPassword, verifyPassword } from "../src/core/security";
import worker from "../src/index";
import { pruneExpiredAuthData } from "../src/adapters/auth";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

type HashLimiter = Env["PASSWORD_HASH_LIMITER"];
const testLimiter = (success = true): HashLimiter => ({
  limit: vi.fn(async () => ({ success })),
}) as unknown as HashLimiter;

async function dispatch(request: Request, limiter = testLimiter()): Promise<Response> {
  return worker.fetch!(request, { ...env, PASSWORD_HASH_LIMITER: limiter });
}

function call(path: string, init?: RequestInit, limiter?: HashLimiter): Promise<Response> {
  return dispatch(new Request(`https://example.com${path}`, init), limiter);
}

async function signup(email: string): Promise<string> {
  const response = await call("/v1/auth/register", {
    method: "POST",
    headers: { "CF-Connecting-IP": email },
    body: JSON.stringify({ email, password: "strong-passphrase-1" }),
  });
  expect(response.status).toBe(200);
  return (await response.json() as { token: string }).token;
}

beforeAll(() => initializeSchema(env.DB));

describe("Prism Worker API and authentication", () => {
  it("requires authentication for adaptive thought AI and rejects malformed payloads", async () => {
    expect((await call("/v1/ai/thought-next", {
      method: "POST", body: JSON.stringify({ issue_id: 1, step: 2, answers: { step1: { kind: "choice", value: "x" } } }),
    })).status).toBe(401);
    const token = await signup("thought-flow-api@example.org");
    const invalid = await call("/v1/ai/thought-draft", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ answers: { step1: {}, step2: {}, step3: {} } }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_input" });
  });

  it("benchmarks OWASP scrypt in workerd", async () => {
    const started = performance.now();
    const stored = await hashPassword("benchmark-passphrase", crypto.getRandomValues(new Uint8Array(16)));
    const elapsed = performance.now() - started;
    console.info(`scrypt N=32768 r=8 p=3 keylen=32 maxmem=67108864 elapsed_ms=${elapsed.toFixed(1)}`);
    expect(stored).toMatch(/^scrypt\$ln=15,r=8,p=3\$/);
    expect(elapsed).toBeLessThan(5000);
  });

  it("verifies scrypt hashes and rejects unknown cost parameters", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const stored = await hashPassword("correct-horse-battery", salt);
    expect(await verifyPassword("correct-horse-battery", stored)).toBe(true);
    expect(await verifyPassword("wrong-password", stored)).toBe(false);
    const unapproved = stored.replace("ln=15,r=8,p=3", "ln=31,r=8,p=3");
    expect(await verifyPassword("correct-horse-battery", unapproved)).toBe(false);
  });

  it("serves health headers and fixed categories", async () => {
    const health = await call("/health");
    expect(health.status).toBe(200);
    expect(health.headers.get("Cache-Control")).toBe("no-store");
    expect(health.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await (await call("/v1/categories")).json()).toEqual({ items: ["정치", "사회", "경제", "국제", "환경", "과학·기술", "교육", "문화"] });
    // MVP G (8-14): the latest published version is public, non-secret config.
    expect(await (await call("/v1/app/version")).json()).toEqual({ latest: env.LATEST_APP_VERSION?.trim() || null });
    expect((await call("/v1/app/version", { method: "POST" })).status).toBe(404);
  });

  it("keeps unmapped Figma categories selectable for persisted interests", async () => {
    const token = await signup("unmapped-interest@example.org");
    const headers = { Authorization: `Bearer ${token}` };
    const saved = await call("/v1/me/interests", {
      method: "PUT", headers, body: JSON.stringify({ items: ["환경", "교육"] }),
    });
    expect(saved.status).toBe(200);
    const savedItems = (await saved.json() as { items: string[] }).items.sort();
    expect(savedItems).toEqual(["교육", "환경"]);
    expect((await call("/v1/articles?category=%ED%99%98%EA%B2%BD")).status).toBe(200);
  });

  it("restricts CORS and answers preflight", async () => {
    const allowed = await call("/health", { method: "OPTIONS", headers: { Origin: "http://localhost:1420" } });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:1420");
    expect((await call("/health", { method: "OPTIONS", headers: { Origin: "https://evil.example" } })).status).toBe(403);
  });

  it("registers, logs in, rejects duplicate emails and revokes sessions", async () => {
    const email = "worker@example.org";
    const payload = JSON.stringify({ email, password: "strong-passphrase-1" });
    const registerLimiter = testLimiter();
    const created = await call("/v1/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "test-register" },
      body: payload,
    }, registerLimiter);
    expect(created.status).toBe(200);
    expect(registerLimiter.limit).toHaveBeenCalledTimes(2);
    const token = (await created.json() as { token: string }).token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await env.DB.prepare("SELECT token_hash FROM sessions").first<{ token_hash: string }>();
    expect(stored?.token_hash).not.toBe(token);

    const duplicateLimiter = testLimiter();
    const duplicate = await call("/v1/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "duplicate-test" },
      body: payload,
    }, duplicateLimiter);
    expect(duplicate.status).toBe(409);
    expect(duplicateLimiter.limit).toHaveBeenCalledTimes(1);

    const loggedIn = await call("/v1/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": "login-test" },
      body: payload,
    });
    expect(loggedIn.status).toBe(200);
    const unknown = await call("/v1/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": "unknown-user-test" },
      body: JSON.stringify({ email: "missing@example.org", password: "strong-passphrase-1" }),
    });
    expect(unknown.status).toBe(401);

    const auth = { Authorization: `Bearer ${token}` };
    expect((await call("/v1/me/saved", { headers: auth })).status).toBe(200);
    expect((await call("/v1/auth/logout", { method: "POST" })).status).toBe(401);
    expect((await call("/v1/auth/logout", { method: "POST", headers: auth })).status).toBe(200);
    expect((await call("/v1/me/saved", { headers: auth })).status).toBe(401);
  });

  it("rejects malformed Bearer values before hashing", async () => {
    const token = "A".repeat(43);
    for (const value of [`Bearer ${token}=`, `Bearer ${token}x`, "Bearer short", `Bearer ${token} extra`]) {
      expect((await call("/v1/me/saved", { headers: { Authorization: value } })).status).toBe(401);
    }
  });

  it("enforces shared per-IP limits and resets after 900 seconds", async () => {
    const ip = "ip-window-test";
    const attempt = (path: string) => call(path, {
      method: "POST",
      headers: { "CF-Connecting-IP": ip },
      body: "{}",
    });
    for (let index = 0; index < 15; index++) {
      expect((await attempt(index % 2 ? "/v1/auth/login" : "/v1/auth/register")).status).toBe(400);
    }
    expect((await attempt("/v1/auth/login")).status).toBe(429);

    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT OR REPLACE INTO auth_attempts(ip,window_start,count) VALUES(?,?,15)")
      .bind("ip-window-reset", now - 900).run();
    const reset = await call("/v1/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": "ip-window-reset" },
      body: "{}",
    });
    expect(reset.status).toBe(400);
    const row = await env.DB.prepare("SELECT count FROM auth_attempts WHERE ip=?")
      .bind("ip-window-reset").first<{ count: number }>();
    expect(row?.count).toBe(1);
  });

  it("rejects per-IP-limited requests before consuming account hash budget", async () => {
    const ip = "ip-before-account-test";
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT OR REPLACE INTO auth_attempts(ip,window_start,count) VALUES(?,?,15)")
      .bind(ip, now).run();
    const limiter = testLimiter();
    const response = await call("/v1/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": ip },
      body: JSON.stringify({ email: "budget@example.org", password: "strong-passphrase-1" }),
    }, limiter);
    expect(response.status).toBe(429);
    expect(limiter.limit).not.toHaveBeenCalled();
  });

  it("fails closed when this account's password-hash budget is exhausted", async () => {
    const limiter = testLimiter(false);
    const response = await call("/v1/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": "account-limit-test" },
      body: JSON.stringify({ email: "budget@example.org", password: "strong-passphrase-1" }),
    }, limiter);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "rate_limited" });
    const key = (limiter.limit as ReturnType<typeof vi.fn>).mock.calls[0][0].key as string;
    expect(key).toMatch(/^account:[A-Za-z0-9_-]{43}$/);
    expect(key).not.toContain("budget@example.org");
  });

  it("uses distinct opaque KDF limiter keys per normalized account", async () => {
    const keys: string[] = [];
    const limiter = { limit: vi.fn(async ({ key }: { key: string }) => { keys.push(key); return { success: true }; }) } as unknown as HashLimiter;
    for (const email of ["first@example.org", "second@example.org"]) {
      await call("/v1/auth/login", { method: "POST", headers: { "CF-Connecting-IP": `actor-${email}` }, body: JSON.stringify({ email, password: "strong-passphrase-1" }) }, limiter);
    }
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });

  it("does not let one account exhaust another account's KDF allowance", async () => {
    const counts = new Map<string, number>();
    const limiter = { limit: vi.fn(async ({ key }: { key: string }) => {
      const count = counts.get(key) ?? 0;
      counts.set(key, count + 1);
      return { success: count < 1 };
    }) } as unknown as HashLimiter;
    const loginAs = (ip: string, email: string) => call("/v1/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": ip },
      body: JSON.stringify({ email, password: "strong-passphrase-1" }),
    }, limiter);
    expect((await loginAs("actor-a-1", "actor-a@example.org")).status).toBe(401);
    expect((await loginAs("actor-a-2", "actor-a@example.org")).status).toBe(429);
    expect((await loginAs("actor-b-1", "actor-b@example.org")).status).toBe(401);
  });

  it("normalizes account email before deriving the KDF limit key", async () => {
    const keys: string[] = [];
    const limiter = { limit: vi.fn(async ({ key }: { key: string }) => { keys.push(key); return { success: true }; }) } as unknown as HashLimiter;
    for (const email of [" normalized@example.org ", "NORMALIZED@example.org"]) {
      await call("/v1/auth/login", { method: "POST", headers: { "CF-Connecting-IP": `normalized-${keys.length}` }, body: JSON.stringify({ email, password: "strong-passphrase-1" }) }, limiter);
    }
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("fails closed on account limiter errors for registration and login", async () => {
    for (const path of ["/v1/auth/register", "/v1/auth/login"]) {
      const limiter = { limit: vi.fn(async () => { throw new Error("unavailable"); }) } as unknown as HashLimiter;
      const response = await call(path, {
        method: "POST",
        headers: { "CF-Connecting-IP": `limiter-failure-${path}` },
        body: JSON.stringify({ email: `limiter-${path.endsWith("register") ? "register" : "login"}@example.org`, password: "strong-passphrase-1" }),
      }, limiter);
      expect(response.status).toBe(429);
      expect(await response.json()).toEqual({ error: "rate_limited" });
      expect(limiter.limit).toHaveBeenCalledTimes(1);
    }
  });

  it("prunes expired sessions and stale authentication attempts", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO users(email,password_hash,created_at) VALUES(?,?,?)").bind("cleanup@example.org", "unused", now).run();
    const user = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind("cleanup@example.org").first<{ id: number }>();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind("expired-token", user!.id, now - 1),
      env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind("active-token", user!.id, now + 60),
      env.DB.prepare("INSERT INTO auth_attempts(ip,window_start,count) VALUES(?,?,1)").bind("stale-attempt", now - 900),
      env.DB.prepare("INSERT INTO auth_attempts(ip,window_start,count) VALUES(?,?,1)").bind("fresh-attempt", now - 899),
    ]);
    expect(await pruneExpiredAuthData(env.DB, now)).toEqual({ sessions: 1, attempts: 1 });
  });

  it("runs cleanup on cron and emits one payload-free structured summary", async () => {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO users(email,password_hash,created_at) VALUES(?,?,?)").bind("cron-cleanup@example.org", "unused", now).run();
    const user = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind("cron-cleanup@example.org").first<{ id: number }>();
    await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind("cron-expired-token", user!.id, now - 1).run();
    await env.DB.prepare("INSERT INTO auth_attempts(ip,window_start,count) VALUES(?,?,1)").bind("cron-stale-ip", now - 900).run();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new Response(null, { status: String(input).endsWith("/robots.txt") ? 404 : 503 })));
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const pending: Promise<unknown>[] = [];
    try {
      await worker.scheduled!({} as ScheduledController, { ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, {
        waitUntil: (task: Promise<unknown>) => pending.push(task),
      } as unknown as ExecutionContext);
      await Promise.all(pending);
      expect(await env.DB.prepare("SELECT token_hash FROM sessions WHERE token_hash='cron-expired-token'").first()).toBeNull();
      expect(await env.DB.prepare("SELECT ip FROM auth_attempts WHERE ip='cron-stale-ip'").first()).toBeNull();
      const record = JSON.parse(String(log.mock.calls[0][0])) as Record<string, unknown>;
      expect(record).toMatchObject({ event: "scheduled_run", status: "ok", sessionsPruned: 1, authAttemptsPruned: 1 });
      expect(Object.keys(record.categories as object)).toHaveLength(6);
      expect(JSON.stringify(record)).not.toContain("cron-cleanup@example.org");
      expect(JSON.stringify(record)).not.toContain("cron-expired-token");
    } finally {
      log.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("uses migration indexes for the hot category and private-record queries", async () => {
    const plans = await Promise.all([
      env.DB.prepare("EXPLAIN QUERY PLAN SELECT id FROM articles WHERE category=? AND (?='' OR instr(lower(title),lower(?))>0) ORDER BY fetched_at DESC,id DESC LIMIT 20").bind("정치", "", "").all<{ detail: string }>(),
      env.DB.prepare("EXPLAIN QUERY PLAN SELECT id FROM articles WHERE ( ?='' OR instr(lower(title),lower(?))>0) ORDER BY fetched_at DESC,id DESC LIMIT 20").bind("", "").all<{ detail: string }>(),
      env.DB.prepare("EXPLAIN QUERY PLAN SELECT id FROM comments WHERE article_id=? ORDER BY id DESC LIMIT 100").bind(1).all<{ detail: string }>(),
      env.DB.prepare("EXPLAIN QUERY PLAN SELECT id FROM thoughts WHERE user_id=? ORDER BY id DESC LIMIT 100").bind(1).all<{ detail: string }>(),
      env.DB.prepare("EXPLAIN QUERY PLAN SELECT cluster_key FROM issue_generation_issues WHERE generation_id=? ORDER BY updated_at DESC,issue_id DESC").bind("legacy").all<{ detail: string }>(),
      env.DB.prepare("EXPLAIN QUERY PLAN DELETE FROM sessions WHERE expires_at<=?").bind(0).all<{ detail: string }>(),
      env.DB.prepare("EXPLAIN QUERY PLAN SELECT token_hash FROM sessions WHERE user_id=?").bind(1).all<{ detail: string }>(),
      env.DB.prepare("EXPLAIN QUERY PLAN DELETE FROM auth_attempts WHERE window_start<=?").bind(0).all<{ detail: string }>(),
    ]);
    const detail = plans.flatMap(plan => plan.results.map(row => row.detail)).join(" ");
    expect(detail).toContain("idx_articles_category_fetched_id");
    expect(detail).toContain("idx_articles_fetched_id");
    expect(detail).toContain("idx_comments_article_id_id");
    expect(detail).toContain("idx_thoughts_user_id_id");
    expect(detail).toContain("idx_issue_generation_issues_generation_updated");
    expect(detail).toContain("idx_sessions_expires_at");
    expect(detail).toContain("idx_sessions_user_id");
    expect(detail).toContain("idx_auth_attempts_window_start");
  });

  it("accepts exactly 8192 bytes and rejects 8193 bytes", async () => {
    const payload = JSON.stringify({ email: "body-cap@example.org", password: "strong-passphrase-1" });
    const exact = payload + " ".repeat(8192 - new TextEncoder().encode(payload).length);
    expect(new TextEncoder().encode(exact).length).toBe(8192);
    const accepted = await call("/v1/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "exact-body-test", "Content-Length": "8192" },
      body: exact,
    });
    expect(accepted.status).toBe(200);

    const rejected = await call("/v1/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "over-body-test", "Content-Length": "8193" },
      body: exact + " ",
    });
    expect(rejected.status).toBe(400);
  });

  it("accepts bounded JSON with no Content-Length and rejects oversized streams", async () => {
    const json = JSON.stringify({ email: "no-length@example.org", password: "strong-passphrase-1" });
    const bytes = new TextEncoder().encode(json);
    const request = new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "no-length-test" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    });
    expect(request.headers.get("Content-Length")).toBeNull();
    expect((await dispatch(request)).status).toBe(200);

    const tooLarge = new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "oversized-stream-test" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(8193));
          controller.close();
        },
      }),
    });
    expect((await dispatch(tooLarge)).status).toBe(400);
  });

  it("returns 404 for wrong methods on known paths", async () => {
    expect((await call("/v1/articles", { method: "POST" })).status).toBe(404);
    expect((await call("/missing")).status).toBe(404);
  });


describe("Search articles", () => {
  it("returns matching articles for q and empty for no match", async () => {
    const unique = `search-hit-${Date.now()}`;
    await env.DB.prepare(`INSERT INTO articles (id,url,title,provider,category,published_at,fetched_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(900001, `https://example.com/${unique}`, `${unique} article`, "Test", "환경", "2026-10-27T10:00:00Z", Math.floor(Date.now()/1000)).run();
    const hit = await call(`/v1/articles?q=${encodeURIComponent(unique)}`);
    expect(hit.status).toBe(200);
    const hitBody = await hit.json() as { items: { title: string }[] };
    expect(hitBody.items.length).toBeGreaterThan(0);
    expect(hitBody.items[0].title).toContain(unique);

    const empty = await call(`/v1/articles?q=${encodeURIComponent("no-such-term-xyz-999")}`);
    expect(empty.status).toBe(200);
    const emptyBody = await empty.json() as { items: unknown[] };
    expect(emptyBody.items).toHaveLength(0);
  });
});

});
