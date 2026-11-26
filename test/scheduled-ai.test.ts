/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { ARTICLE_AI_RECENCY_WINDOW_SECONDS, generatePendingSummaries } from "../src/adapters/summaries";
import { generatePendingRewrites } from "../src/adapters/article-rewrites";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }
beforeAll(() => initializeSchema(env.DB));
afterEach(() => vi.unstubAllGlobals());

const AI_CRON = "10-50/10 * * * *";
const RECENT_MARKER = "최근 수집 기사 표식 문장입니다.";
const STALE_MARKER = "오래된 수집 기사 표식 문장입니다.";

const BODY_RECENT = [
  "가상의 시의회가 예산 심의 일정을 확정했습니다.",
  RECENT_MARKER,
  "상임위는 복지 예산을 우선 검토하기로 했습니다.",
  "시 관계자는 세부 항목을 다음 주에 공개하겠다고 밝혔습니다.",
].join("\n\n");
const BODY_STALE = [
  "가상의 시의회가 예산 심의 일정을 확정했습니다.",
  STALE_MARKER,
  "상임위는 복지 예산을 우선 검토하기로 했습니다.",
].join("\n\n");

const REPORT = {
  summary: "가상의 시의회가 예산 심의 일정을 확정한 내용을 다룬 기사입니다.",
  key_points: ["예산 심의 일정이 확정됐습니다.", "공청회는 다음 달로 예정됐습니다."],
  context: "지방 재정 심의 절차의 일반적인 흐름을 배경으로 설명합니다.",
  unconfirmed: ["최종 예산 규모는 본회의 전까지 확정되지 않았습니다."],
};

const REWRITTEN = [
  "가상의 지방의회가 내년 예산안을 살피는 일정을 정했습니다.",
  "상임위원회는 복지 항목을 먼저 들여다보기로 했고, 집행부는 세부 내역을 다음 주에 내놓겠다고 했습니다.",
];

type ProviderCall = { url: string; kind: string; input: string };

// Routes every provider request by its strict schema name and records what was
// sent, so a test can prove which article reached a prompt.
function providerMock(calls: ProviderCall[]) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = JSON.parse(String(init?.body)) as {
      messages?: Array<{ content: string }>;
      response_format?: { json_schema?: { name: string } };
    };
    const kind = request.response_format?.json_schema?.name ?? "summary";
    calls.push({ url: String(input), kind, input: (request.messages ?? []).map(message => message.content).join("\n") });
    if (kind === "article_report") {
      return Response.json({ model: "test/report", usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify(REPORT) } }] });
    }
    if (kind === "article_rewrite") {
      return Response.json({ model: "test/rewrite", usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify({ body: REWRITTEN }) } }] });
    }
    return Response.json({ model: "test/cheap", usage: { cost: 0.001 }, choices: [{ message: { content: '{"summary":"검증된 요약"}' } }] });
  });
}

async function insertArticle(url: string, body: string, bodyFetchedAt: number): Promise<number> {
  const row = await env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at)
    VALUES(?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(url, "가상의 시의회 예산 심의", "Daum", "정치", "2026-11-26T09:00:00Z", bodyFetchedAt, body, bodyFetchedAt)
    .first<{ id: number }>();
  return row!.id;
}

async function cleanupArticles(ids: number[]): Promise<void> {
  for (const id of ids) {
    await env.DB.prepare("DELETE FROM summary_backoff WHERE target_id=?").bind(id).run();
    await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(id).run();
  }
}

function aiEnv(): Env {
  return { ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" };
}

describe("AI-only scheduled cron", () => {
  it("runs the AI stages without crawling, clustering or pruning and records an ai run", async () => {
    vi.useFakeTimers();
    const now = Math.floor(Date.parse("2030-01-15T12:00:00Z") / 1000);
    vi.setSystemTime(now * 1000);
    const recent = await insertArticle("https://v.daum.net/v/ai-cron-recent", BODY_RECENT, now - 120);
    // Never inside the article recency window, and past the 30-day retention:
    // an AI-only run must leave its body untouched.
    const expired = await insertArticle("https://v.daum.net/v/ai-cron-expired", "만료된 본문입니다. 둘째 문장입니다.", now - 32 * 86_400);
    const calls: ProviderCall[] = [];
    const fetchMock = providerMock(calls);
    vi.stubGlobal("fetch", fetchMock);
    const scheduled: Promise<unknown>[] = [];
    const countClusters = async () =>
      (await env.DB.prepare("SELECT COUNT(*) count FROM issue_generation_state WHERE singleton=1").first<{ count: number }>())?.count ?? 0;
    const clustersBefore = await countClusters();
    try {
      worker.scheduled!(
        { cron: AI_CRON } as ScheduledController,
        aiEnv(),
        { waitUntil: (promise: Promise<unknown>) => scheduled.push(promise) } as unknown as ExecutionContext,
      );
      await Promise.all(scheduled);

      // No crawl: nothing but provider traffic leaves the Worker.
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every(call => call.url.startsWith("https://openrouter.ai/"))).toBe(true);

      const row = await env.DB.prepare("SELECT summary,rewrite_report,rewrite_body FROM articles WHERE id=?")
        .bind(recent).first<{ summary: string | null; rewrite_report: string | null; rewrite_body: string | null }>();
      expect(row?.summary).toBe("검증된 요약");
      expect(row?.rewrite_report).not.toBeNull();
      expect(row?.rewrite_body).toBe(REWRITTEN.join("\n\n"));

      const expiredBody = await env.DB.prepare("SELECT body FROM articles WHERE id=?").bind(expired)
        .first<{ body: string | null }>();
      expect(expiredBody?.body).toBe("만료된 본문입니다. 둘째 문장입니다.");

      // Clustering is left to the hourly run (shared test state can already
      // hold a generation, so compare before and after).
      expect(await countClusters()).toBe(clustersBefore);

      const run = await env.DB.prepare("SELECT status,summary_json FROM scheduled_run_summaries ORDER BY id DESC LIMIT 1")
        .first<{ status: string; summary_json: string }>();
      expect(run?.status).toBe("ok");
      expect(JSON.parse(run!.summary_json)).toMatchObject({
        event: "scheduled_run",
        kind: "ai",
        status: "ok",
        clusters: 0,
        bodyRowsPruned: 0,
        sessionsPruned: 0,
        categories: {},
        summaries: { generated: 1, skipped: 0 },
        rewrites: { reports: 1, rewrites: 1, skipped: 0 },
      });
    } finally {
      await cleanupArticles([recent, expired]);
      vi.useRealTimers();
    }
  });
});

describe("article AI recency window", () => {
  it("selects article summaries, reports and rewrites only inside the window", async () => {
    const now = Math.floor(Date.parse("2029-06-01T12:00:00Z") / 1000);
    const recent = await insertArticle("https://v.daum.net/v/recency-recent", BODY_RECENT, now - 60);
    const stale = await insertArticle(
      "https://v.daum.net/v/recency-stale",
      BODY_STALE,
      now - ARTICLE_AI_RECENCY_WINDOW_SECONDS - 1,
    );
    const calls: ProviderCall[] = [];
    vi.stubGlobal("fetch", providerMock(calls));
    try {
      await generatePendingSummaries(aiEnv(), now);
      await generatePendingRewrites(aiEnv(), now);

      const rows = await env.DB.prepare("SELECT id,summary,rewrite_report,rewrite_body FROM articles WHERE id IN (?,?)")
        .bind(recent, stale)
        .all<{ id: number; summary: string | null; rewrite_report: string | null; rewrite_body: string | null }>();
      const byId = new Map(rows.results.map(row => [row.id, row]));
      expect(byId.get(recent)).toMatchObject({
        summary: "검증된 요약",
        rewrite_body: REWRITTEN.join("\n\n"),
      });
      expect(byId.get(recent)?.rewrite_report).not.toBeNull();
      expect(byId.get(stale)).toMatchObject({ summary: null, rewrite_report: null, rewrite_body: null });

      const prompts = calls.map(call => call.input).join("\n");
      expect(prompts).toContain(RECENT_MARKER);
      expect(prompts).not.toContain(STALE_MARKER);
    } finally {
      await cleanupArticles([recent, stale]);
    }
  });
});
