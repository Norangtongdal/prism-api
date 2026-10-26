/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { hashPassword, verifyPassword } from "../src/core/security";
import worker from "../src/index";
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

beforeAll(() => initializeSchema(env.DB));

describe("Prism Worker API and authentication", () => {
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
    expect(await (await call("/v1/categories")).json()).toEqual({ items: ["정치", "경제", "사회", "국제", "IT과학", "문화", "생활", "스포츠"] });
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

  it("rejects per-IP-limited requests before consuming global hash budget", async () => {
    const ip = "ip-before-global-test";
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

  it("returns 429 when the global password-hash budget is exhausted", async () => {
    const limiter = testLimiter(false);
    const response = await call("/v1/auth/login", {
      method: "POST",
      headers: { "CF-Connecting-IP": "global-limit-test" },
      body: JSON.stringify({ email: "budget@example.org", password: "strong-passphrase-1" }),
    }, limiter);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "rate_limited" });
    expect(limiter.limit).toHaveBeenCalledWith({ key: "password-hash-executions" });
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
});
