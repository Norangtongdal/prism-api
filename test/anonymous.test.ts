/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

// A device key is app-generated: 16–64 characters of [A-Za-z0-9_-].
const DEVICE_A = "device-7f3a9c2e41b84d5f";
const DEVICE_B = "device-2b6d0e8c55a14f39";

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), {
    ...env,
    PASSWORD_HASH_LIMITER: { limit: async () => ({ success: true }) },
  });
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function issueWithArticle(): Promise<{ issueId: number; articleId: number }> {
  const suffix = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
    .bind(`https://example.com/anon-${suffix}`, "익명 계정 이슈", "test", "사회", "today", 1).run();
  const article = await env.DB.prepare("SELECT id FROM articles ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(`anon-${suffix}`, "익명 계정 이슈", "사회", 1, 1).run();
  const row = await env.DB.prepare("SELECT id FROM issues ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)")
    .bind(row!.id, article!.id).run();
  return { issueId: row!.id, articleId: article!.id };
}

async function anonymous(deviceId: string, nickname: string): Promise<string> {
  const response = await call("/v1/auth/anonymous", {
    method: "POST",
    headers: { "CF-Connecting-IP": deviceId },
    body: JSON.stringify({ device_id: deviceId, nickname }),
  });
  expect(response.status).toBe(200);
  return (await response.json() as { token: string }).token;
}

beforeAll(() => initializeSchema(env.DB));

// The anonymous endpoint shares the auth attempt window with login. These tests
// issue many sign-ins from one address, so reset the window per test instead of
// weakening the real 15-per-900s contract.
beforeEach(async () => {
  await env.DB.prepare("DELETE FROM auth_attempts").run();
});

afterEach(() => vi.unstubAllGlobals());

describe("anonymous device identity", () => {
  it("creates an anonymous account with a token that reads its own profile", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const profile = await call("/v1/me/profile", { headers: auth(token) });
    expect(profile.status).toBe(200);
    expect(await profile.json()).toEqual({ nickname: "별빛" });

    const row = await env.DB.prepare("SELECT is_anonymous,device_key,email FROM users WHERE device_key=?")
      .bind(DEVICE_A).first<{ is_anonymous: number; device_key: string; email: string }>();
    expect(row?.is_anonymous).toBe(1);
    expect(row?.device_key).toBe(DEVICE_A);
    // The synthetic address is non-routable and never the device key itself.
    expect(row?.email).toMatch(/^anon\+[0-9a-f-]{36}@local\.invalid$/u);
    expect(row?.email).not.toContain(DEVICE_A);
  });

  it("returns the same user with a new token when the device re-registers", async () => {
    const first = await anonymous(DEVICE_B, "고요");
    const second = await anonymous(DEVICE_B, "고요");
    expect(second).not.toBe(first);

    const ids = await env.DB.prepare("SELECT COUNT(*) total FROM users WHERE device_key=?").bind(DEVICE_B)
      .first<{ total: number }>();
    expect(ids?.total).toBe(1);

    // The newer nickname wins and both tokens resolve to the same account.
    const renamed = await anonymous(DEVICE_B, "새이름");
    expect(await (await call("/v1/me/profile", { headers: auth(renamed) })).json()).toEqual({ nickname: "새이름" });
    expect(await (await call("/v1/me/profile", { headers: auth(first) })).json()).toEqual({ nickname: "새이름" });
  });

  it("rejects an unknown device id", async () => {
    for (const device_id of ["", "short", "has space here 1234", "a".repeat(65), "device!with#symbols", 7]) {
      const response = await call("/v1/auth/anonymous", {
        method: "POST", body: JSON.stringify({ device_id, nickname: "별빛" }),
      });
      expect(response.status, JSON.stringify(device_id)).toBe(400);
    }
  });

  it("rejects a nickname outside 2–10 code points", async () => {
    for (const nickname of ["", " ", "가", "가".repeat(11), "줄\n바꿈", "zero\u200Bwidth", 7]) {
      const response = await call("/v1/auth/anonymous", {
        method: "POST", body: JSON.stringify({ device_id: DEVICE_A, nickname }),
      });
      expect(response.status, JSON.stringify(nickname)).toBe(400);
    }
  });

  it("accepts the inclusive nickname bounds", async () => {
    for (const nickname of ["둘!", "가".repeat(10), "가족👨‍👩‍👧"]) {
      const response = await call("/v1/auth/anonymous", {
        method: "POST", body: JSON.stringify({ device_id: DEVICE_A, nickname }),
      });
      expect(response.status, JSON.stringify(nickname)).toBe(200);
    }
  });

  it("posts and deletes its own comment through the existing Bearer contract", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    const posted = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(token), body: JSON.stringify({ body: "익명으로 남긴 첫 댓글" }),
    });
    expect(posted.status).toBe(201);
    const comment = await posted.json() as { id: number; nickname: string; mine: boolean };
    expect(comment.nickname).toBe("별빛");
    expect(comment.mine).toBe(true);

    // Another device cannot delete it, and a bad token is still rejected.
    const otherToken = await anonymous(DEVICE_B, "고요");
    expect((await call(`/v1/comments/${comment.id}`, { method: "DELETE", headers: auth(otherToken) })).status).toBe(404);
    expect((await call(`/v1/comments/${comment.id}`, { method: "DELETE", headers: auth("x".repeat(43)) })).status).toBe(401);

    const deleted = await call(`/v1/comments/${comment.id}`, { method: "DELETE", headers: auth(token) });
    expect(deleted.status).toBe(200);
  });

  it("keeps separate users for separate devices", async () => {
    const one = await anonymous("device-1111111111111111", "하나");
    const two = await anonymous("device-2222222222222222", "둘!");
    const oneId = await env.DB.prepare("SELECT user_id FROM sessions WHERE expires_at>? AND user_id IN (SELECT id FROM users WHERE device_key=?)")
      .bind(0, "device-1111111111111111").first<{ user_id: number }>();
    const twoId = await env.DB.prepare("SELECT user_id FROM sessions WHERE expires_at>? AND user_id IN (SELECT id FROM users WHERE device_key=?)")
      .bind(0, "device-2222222222222222").first<{ user_id: number }>();
    expect(oneId?.user_id).not.toBe(twoId?.user_id);
    expect(one).not.toBe(two);
  });
});
