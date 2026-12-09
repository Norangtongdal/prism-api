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
    const suffix = crypto.randomUUID().slice(0, 4);
    const first = await anonymous(DEVICE_B, `고요${suffix}`);
    const second = await anonymous(DEVICE_B, `고요${suffix}`);
    expect(second).not.toBe(first);

    const ids = await env.DB.prepare("SELECT COUNT(*) total FROM users WHERE device_key=?").bind(DEVICE_B)
      .first<{ total: number }>();
    expect(ids?.total).toBe(1);

    // The newer nickname wins and both tokens resolve to the same account.
    const renamedName = `새이름${crypto.randomUUID().slice(0, 4)}`;
    const renamed = await anonymous(DEVICE_B, renamedName);
    expect(await (await call("/v1/me/profile", { headers: auth(renamed) })).json()).toEqual({ nickname: renamedName });
    expect(await (await call("/v1/me/profile", { headers: auth(first) })).json()).toEqual({ nickname: renamedName });
  });

  it("rejects a duplicate nickname for a new device but lets the same device re-authenticate", async () => {
    const nickname = `중복${crypto.randomUUID().slice(0, 4)}`;
    const first = await anonymous(DEVICE_A, nickname);
    const sameDevice = await anonymous(DEVICE_A, nickname);
    expect(sameDevice).not.toBe(first);
    const duplicate = await call("/v1/auth/anonymous", {
      method: "POST",
      headers: { "CF-Connecting-IP": DEVICE_B },
      body: JSON.stringify({ device_id: DEVICE_B, nickname }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: "nickname_taken", suggestions: expect.any(Array) });
  });

  it("rejects an unknown device id", async () => {
    for (const device_id of ["", "short", "has space here 1234", "a".repeat(65), "device!with#symbols", 7]) {
      const response = await call("/v1/auth/anonymous", {
        method: "POST", body: JSON.stringify({ device_id, nickname: "별빛" }),
      });
      expect(response.status, JSON.stringify(device_id)).toBe(400);
    }
  });

  it("rejects a nickname outside 2–12 code points", async () => {
    for (const nickname of ["", " ", "가", "가".repeat(13), "줄\n바꿈", "zero\u200Bwidth", 7]) {
      const response = await call("/v1/auth/anonymous", {
        method: "POST", body: JSON.stringify({ device_id: DEVICE_A, nickname }),
      });
      expect(response.status, JSON.stringify(nickname)).toBe(400);
    }
  });

  it("accepts the inclusive nickname bounds", async () => {
    for (const nickname of [`둘!${crypto.randomUUID().slice(0, 4)}`, `가${crypto.randomUUID().slice(0, 8)}`, `가족👨‍👩‍👧${crypto.randomUUID().slice(0, 3)}`, `가${"나".repeat(11)}`]) {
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

describe("AI comment draft", () => {
  it("returns the provider draft using the configured cheapest model", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    // The local test env has no key; grant one for this request only so the
    // adapter takes the provider path instead of the no-key fallback.
    env.OPENROUTER_API_KEY = "test-key";
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe(env.OPENROUTER_MODEL);
      expect(body.messages[1].content).toContain("<<<UNTRUSTED COMMENT DATA>>>");
      return Response.json({
        model: env.OPENROUTER_MODEL,
        usage: { cost: 0.0001 },
        choices: [{ message: { content: JSON.stringify({ draft: "저는 이 문제의 원인을 먼저 확인해야 한다고 생각해요." }) } }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await call("/v1/ai/comment-draft", {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id: issueId, body: "원인을 먼저 확인해야 한다는 생각" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: "저는 이 문제의 원인을 먼저 확인해야 한다고 생각해요." });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    delete env.OPENROUTER_API_KEY;
  });

  it("returns a null draft without a provider key so the composer stays usable", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    const response = await call("/v1/ai/comment-draft", {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id: issueId, body: "버퍼 내용" }),
    });
    // The local test env has no OPENROUTER_API_KEY, so the adapter falls back to
    // no draft rather than failing the request.
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: null });
  });

  it("logs status and error code for a provider failure without the provider text", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    env.OPENROUTER_API_KEY = "test-key";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(
      { error: { code: 429, message: "PROVIDER-FREE-TEXT-SHOULD-NOT-LOG" } },
      { status: 429 },
    )));

    const response = await call("/v1/ai/comment-draft", {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id: issueId, body: "버퍼 내용" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: null });
    const lines = warn.mock.calls.map(call => String(call[0]));
    const failure = JSON.parse(lines.find(line => line.includes("provider_request_failed"))!);
    expect(failure).toMatchObject({ event: "provider_request_failed", kind: "comment_draft", reason: "http_429", phase: "status", status: 429, error_code: 429 });
    const skipped = JSON.parse(lines.find(line => line.includes("comment_draft_skipped"))!);
    expect(skipped).toEqual({ event: "comment_draft_skipped", reason: "http_429", billing: "uncertain" });
    expect(lines.join("\n")).not.toContain("PROVIDER-FREE-TEXT-SHOULD-NOT-LOG");
    warn.mockRestore();
    delete env.OPENROUTER_API_KEY;
  });

  it("never sends a key with inner whitespace or non-ASCII and logs flags only", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    const secretKey = "sk-or-v1-abc\ndef-한글";
    env.OPENROUTER_API_KEY = secretKey;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async () => Response.json({}));
    vi.stubGlobal("fetch", fetchMock);

    const response = await call("/v1/ai/comment-draft", {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id: issueId, body: "버퍼 내용" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: null });
    expect(fetchMock).not.toHaveBeenCalled();
    const lines = warn.mock.calls.map(call => String(call[0]));
    expect(JSON.parse(lines.find(line => line.includes("provider_key_invalid"))!)).toEqual({
      event: "provider_key_invalid",
      length: secretKey.length,
      trimmed_length: secretKey.length,
      has_inner_whitespace: true,
      has_control: false,
      has_non_ascii: true,
    });
    expect(JSON.parse(lines.find(line => line.includes("comment_draft_skipped"))!)).toEqual({ event: "comment_draft_skipped", reason: "missing_key", billing: "unbilled" });
    expect(lines.join("\n")).not.toContain("sk-or-v1");
    expect(lines.join("\n")).not.toContain("한글");
    warn.mockRestore();
    delete env.OPENROUTER_API_KEY;
  });

  it("trims surrounding whitespace from the key before sending it", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    env.OPENROUTER_API_KEY = "sk-or-v1-valid-0123456789abcdef\n";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer sk-or-v1-valid-0123456789abcdef");
      return Response.json({
        model: env.OPENROUTER_MODEL,
        usage: { cost: 0.0001 },
        choices: [{ message: { content: JSON.stringify({ draft: "초안입니다." }) } }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await call("/v1/ai/comment-draft", {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id: issueId, body: "버퍼 내용" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: "초안입니다." });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map(call => String(call[0])).some(line => line.includes("provider_key_invalid"))).toBe(false);
    warn.mockRestore();
    delete env.OPENROUTER_API_KEY;
  });

  it("sends with manual redirect handling that workerd accepts", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    env.OPENROUTER_API_KEY = "sk-or-v1-valid-0123456789abcdef";
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      // Constructing the real Request runs workerd's init validation, which the
      // mocked fetch would otherwise skip. redirect "error" fails here.
      new Request(String(url), init);
      expect(init?.redirect).toBe("manual");
      return Response.json({
        model: env.OPENROUTER_MODEL,
        usage: { cost: 0.0001 },
        choices: [{ message: { content: JSON.stringify({ draft: "리디렉션 검증 초안." }) } }],
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await call("/v1/ai/comment-draft", {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id: issueId, body: "매뉴얼 리디렉션 버퍼" }),
    });
    expect(await response.json()).toEqual({ draft: "리디렉션 검증 초안." });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    delete env.OPENROUTER_API_KEY;
  });

  it("treats a redirect as a failed provider response and does not parse its body", async () => {
    const token = await anonymous(DEVICE_A, "별빛");
    const { issueId } = await issueWithArticle();
    env.OPENROUTER_API_KEY = "sk-or-v1-valid-0123456789abcdef";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      model: env.OPENROUTER_MODEL,
      usage: { cost: 0.0001 },
      choices: [{ message: { content: JSON.stringify({ draft: "따르면 안 되는 초안." }) } }],
    }), { status: 307, headers: { Location: "https://example.com/elsewhere" } }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await call("/v1/ai/comment-draft", {
      method: "POST",
      headers: { ...auth(token), "Content-Type": "application/json" },
      body: JSON.stringify({ issue_id: issueId, body: "307 리디렉션 버퍼" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ draft: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const lines = warn.mock.calls.map(call => String(call[0]));
    expect(JSON.parse(lines.find(line => line.includes("provider_request_failed"))!)).toMatchObject({ reason: "http_error", phase: "status", status: 307, error_code: null });
    expect(JSON.parse(lines.find(line => line.includes("comment_draft_skipped"))!)).toEqual({ event: "comment_draft_skipped", reason: "http_error", billing: "uncertain" });
    warn.mockRestore();
    delete env.OPENROUTER_API_KEY;
  });

  it("requires authentication and rejects an unknown issue", async () => {
    expect((await call("/v1/ai/comment-draft", {
      method: "POST", body: JSON.stringify({ issue_id: 1, body: "내용" }),
    })).status).toBe(401);

    const token = await anonymous(DEVICE_A, "별빛");
    expect((await call("/v1/ai/comment-draft", {
      method: "POST", headers: auth(token), body: JSON.stringify({ issue_id: 999999, body: "내용" }),
    })).status).toBe(404);
    expect((await call("/v1/ai/comment-draft", {
      method: "POST", headers: auth(token), body: JSON.stringify({ issue_id: "x", body: "내용" }),
    })).status).toBe(400);
  });
});
