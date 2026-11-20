/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { m07Phrases, nextPhrases } from "../src/adapters/comments_ai";
import type { Env } from "../src/types";
import worker from "../src/index";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), {
    ...env,
    PASSWORD_HASH_LIMITER: { limit: async () => ({ success: true }) },
  });
}

// A device key is app-generated: 16–64 characters of [A-Za-z0-9_-].
const DEVICE = "device-5c1e8a7d90f24b36";
let token = "";

beforeAll(async () => {
  await initializeSchema(env.DB);
  const response = await call("/v1/auth/anonymous", {
    method: "POST",
    headers: { "CF-Connecting-IP": DEVICE },
    body: JSON.stringify({ device_id: DEVICE, nickname: "제안" }),
  });
  token = (await response.json() as { token: string }).token;
});

const suggest = (articleId: number) => call("/v1/ai/suggestions", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  body: JSON.stringify({ article_id: articleId }),
});

// Each test uses a unique title: the suggestion cache is keyed by category and title.
async function articleForIssue(title: string): Promise<number> {
  const suffix = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
    .bind(`https://example.com/suggest-${suffix}`, title, "test", "사회", "today", 1).run();
  const article = await env.DB.prepare("SELECT id FROM articles ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(`suggest-${suffix}`, title, "사회", 1, 1).run();
  const issue = await env.DB.prepare("SELECT id FROM issues ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)").bind(issue!.id, article!.id).run();
  return article!.id;
}

const aiOutput = {
  questions: ["버스 배차를 늘리면 누가 가장 큰 도움을 받을까요?"],
  phrases: ["왜냐하면", "다만", "만약"],
  m07: [{ label: "생각 말하기", text: "저는 배차 간격이 가장 중요하다고 생각해요." }],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete env.OPENROUTER_API_KEY;
});

describe("comment suggestions", () => {
  it("returns issue-specific questions, connector phrases, and M07 items from one provider call", async () => {
    env.OPENROUTER_API_KEY = "test-key";
    const articleId = await articleForIssue(`제안 성공 ${crypto.randomUUID()}`);
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({
      model: env.OPENROUTER_MODEL, usage: { cost: 0.0001 }, choices: [{ message: { content: JSON.stringify(aiOutput) } }],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await suggest(articleId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ...aiOutput, fallback: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(sent.response_format.json_schema.schema.required).toEqual(["questions", "phrases", "m07"]);
  });

  it("returns no questions and generic connectors and M07 with fallback true when the provider fails", async () => {
    env.OPENROUTER_API_KEY = "test-key";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const articleId = await articleForIssue(`제안 실패 ${crypto.randomUUID()}`);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("provider error", { status: 500 })));

    const response = await suggest(articleId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true, questions: [], phrases: ["왜냐하면", "다만", "만약"], m07: m07Phrases(), fallback: true,
    });
  });

  it("does not cache a failed result, so the next request calls the provider again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const title = `제안 재시도 ${crypto.randomUUID()}`;
    const articleId = await articleForIssue(title);

    // First attempt: no provider key, so the request fails without a provider call.
    const failed = await suggest(articleId);
    expect(await failed.json()).toMatchObject({ questions: [], fallback: true });

    // Second attempt on the same issue: the provider now succeeds and must be called.
    env.OPENROUTER_API_KEY = "test-key";
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({
      model: env.OPENROUTER_MODEL, usage: { cost: 0.0001 }, choices: [{ message: { content: JSON.stringify(aiOutput) } }],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const retried = await suggest(await articleForIssue(title));
    expect(await retried.json()).toEqual({ ok: true, ...aiOutput, fallback: false });
    expect(fetchMock).toHaveBeenCalled();
  });

  it("rejects a provider reply with the wrong phrase count and uses the fallback", async () => {
    env.OPENROUTER_API_KEY = "test-key";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const articleId = await articleForIssue(`제안 형식 ${crypto.randomUUID()}`);
    const malformed = { ...aiOutput, phrases: ["왜냐하면", "다만"] };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      model: env.OPENROUTER_MODEL, usage: { cost: 0.0001 }, choices: [{ message: { content: JSON.stringify(malformed) } }],
    })));

    const response = await suggest(articleId);
    expect(await response.json()).toMatchObject({ questions: [], fallback: true, phrases: nextPhrases() });
  });
});
