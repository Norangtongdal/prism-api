/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { ARTICLE_AI_RECENCY_WINDOW_SECONDS, ISSUE_AI_RECENCY_WINDOW_SECONDS, generatePendingChangeNotes, generatePendingSummaries } from "../src/adapters/summaries";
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

function briefingPayload(sourceId: number): string {
  return JSON.stringify({
    summary: "검증된 이슈 요약",
    body: ["지자체가 주말 통행 제한을 검토하고 있습니다."],
    unconfirmed: ["시행 구간은 아직 확인되지 않았습니다."],
    perspectives: [{ name: "대중교통 이용자", keyword: "이동 편의", claim: "대체 이동 수단을 먼저 보강해야 합니다.",
      evidence: "현재 자료는 배차 현황을 보여줍니다.", alternative: null, source_ref: sourceId }],
    concerns: ["상권 영향"],
    related_refs: [],
    question: "통행 제한은 누구에게 영향을 줄까요?",
    thought_start: { question: "통행 제한에서 가장 신경 쓰이는 점은 무엇인가요?", issues: ["이동 경로", "상권 영향", "운행 계획", "지원 방안"] },
    facts: ["지자체가 통행 제한을 검토하고 있어요.", "현재 자료에는 시행 구간이 공개되지 않았어요."],
    impacts: [
      { situation: "대중교통 이용자", change: "대체 이동이 늘 수 있어요.", worry: "혼잡이 커질 수 있어요.", unknown: "운행 계획은 아직 정해지지 않았어요." },
      { situation: "상인", change: "방문 경로가 바뀔 수 있어요.", worry: "매출이 줄 수 있어요.", unknown: "지원 방안은 아직 정해지지 않았어요." },
      { situation: "운전자", change: "이동 경로가 달라질 수 있어요.", worry: "이동 시간이 길어질 수 있어요.", unknown: "대상 구간은 아직 정해지지 않았어요." },
    ],
    applies_to: "대한민국 20대도 이동 경로에 따라 영향을 받을 수 있어요.",
  });
}

// Routes every provider request by its strict schema name and records what was
// sent, so a test can prove which article or issue reached a prompt.
function providerMock(calls: ProviderCall[], options: { sourceRef?: number; retryFirstSummary?: boolean } = {}) {
  const attemptedSummaries = new Set<string>();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = JSON.parse(String(init?.body)) as {
      messages?: Array<{ content: string }>;
      response_format?: { json_schema?: { name: string } };
    };
    const kind = request.response_format?.json_schema?.name ?? "summary";
    calls.push({ url: String(input), kind, input: (request.messages ?? []).map(message => message.content).join("\n") });
    if (kind === "summary" && options.retryFirstSummary) {
      const prompt = request.messages![1].content;
      if (!attemptedSummaries.has(prompt)) {
        attemptedSummaries.add(prompt);
        return new Response("", { status: 503, headers: { "Retry-After": "0" } });
      }
    }
    if (kind === "article_report") {
      return Response.json({ model: "test/report", usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify(REPORT) } }] });
    }
    if (kind === "article_rewrite") {
      return Response.json({ model: "test/rewrite", usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify({ body: REWRITTEN }) } }] });
    }
    if (kind === "issue_briefing") {
      const sourceRef = options.sourceRef ?? JSON.parse(request.messages![1].content.split("\n", 2)[1]).sources[0].id;
      return Response.json({ model: "test/structured", usage: { cost: 0.001 }, choices: [{ message: { content: briefingPayload(sourceRef) } }] });
    }
    if (kind === "public_impacts") {
      return Response.json({ model: "test/public", usage: { cost: 0.001 }, choices: [{ message: { content: '{"impacts":[],"impact_evidence":[],"anchors":[]}' } }] });
    }
    if (kind === "issue_change_note") {
      return Response.json({ model: "test/cheap", usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify({ change_note: "시민 의견 수렴 일정 내용을 추가했어요" }) } }] });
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

async function currentGenerationId(): Promise<string> {
  const row = await env.DB.prepare("SELECT generation_id FROM issue_generation_state WHERE singleton=1")
    .first<{ generation_id: string }>();
  if (row) return row.generation_id;
  await env.DB.prepare("INSERT OR IGNORE INTO issue_generations(generation_id,created_at) VALUES('legacy',0)").run();
  await env.DB.prepare("INSERT INTO issue_generation_state(singleton,generation_id) VALUES(1,'legacy')").run();
  return "legacy";
}

async function insertIssue(generationId: string, issueId: number, clusterKey: string, title: string, articleId: number, now: number): Promise<void> {
  await env.DB.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?)`).bind(generationId, issueId, clusterKey, title, "정치", now, now).run();
  await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES(?,?,?)")
    .bind(generationId, clusterKey, articleId).run();
}

async function cleanupIssue(generationId: string, clusterKey: string, issueId: number, articleId: number): Promise<void> {
  await env.DB.prepare("DELETE FROM issue_change_notes WHERE issue_id=?").bind(issueId).run();
  await env.DB.prepare("DELETE FROM issue_generation_articles WHERE generation_id=? AND cluster_key=?").bind(generationId, clusterKey).run();
  await env.DB.prepare("DELETE FROM issue_generation_issues WHERE generation_id=? AND cluster_key=?").bind(generationId, clusterKey).run();
  await cleanupArticles([articleId]);
}

function aiEnv(): Env {
  return { ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" };
}

describe("AI-only scheduled cron", () => {
  it("bounds saturated AI dispatch at 20 physical sends including article retries", async () => {
    const now = Date.parse("2031-04-15T12:00:00Z") / 1000;
    // Freeze selection and the ledger month, but let the zero-delay retry timer fire.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now * 1000);
    const generation = await currentGenerationId();
    const ids: number[] = [];
    const calls: ProviderCall[] = [];
    vi.stubGlobal("fetch", providerMock(calls, { retryFirstSummary: true }));
    try {
      for (let i = 0; i < 4; i++) {
        ids.push(await insertArticle(`https://v.daum.net/v/ai-bound-${i}`, `${BODY_RECENT}\n\n기사 번호는 ${i}입니다.`, now - i));
        if (i < 3) await insertIssue(generation, 992100 + i, `ai-bound-${i}`, `수집 이슈 ${i}`, ids[i], now - i);
        if (i < 2) {
          await env.DB.prepare(`INSERT INTO team_issues(id,title,category,summary,body,thought_chips_json,created_at,updated_at,status)
            VALUES(?,?,'정치','팀 요약','팀 본문','{}',?,?,'published')`).bind(992200 + i, `팀 이슈 ${i}`, now - i, now - i).run();
          await env.DB.prepare(`INSERT INTO team_issue_sources(issue_id,position,article_id,provider,title,published_at,url,attribution)
            SELECT ?,1,id,provider,title,published_at,url,provider FROM articles WHERE id=?`).bind(992200 + i, ids[i]).run();
        }
      }
      const scheduled: Promise<unknown>[] = [];
      await worker.scheduled!({ cron: AI_CRON } as ScheduledController, aiEnv(),
        { waitUntil: (p: Promise<unknown>) => scheduled.push(p) } as unknown as ExecutionContext);
      await Promise.all(scheduled);

      expect(calls).toHaveLength(20);
      expect(calls.every(call => call.url.startsWith("https://openrouter.ai/"))).toBe(true);
      const kinds = calls.map(call => call.kind);
      for (const [kind, count] of Object.entries({
        summary: 4, issue_briefing: 3, public_impacts: 3, article_report: 4, article_rewrite: 4, issue_change_note: 2,
      })) expect(kinds.filter(value => value === kind), kind).toHaveLength(count);

      const summaries = await env.DB.prepare("SELECT summary FROM articles WHERE id IN (?,?,?,?) ORDER BY body_fetched_at DESC")
        .bind(...ids).all<{ summary: string | null }>();
      expect(summaries.results.map(row => row.summary)).toEqual(["검증된 요약", "검증된 요약", null, null]);
      const crawled = await env.DB.prepare(`SELECT briefing_data IS NOT NULL ready FROM issue_generation_issues
        WHERE generation_id=? AND issue_id BETWEEN 992100 AND 992102 ORDER BY issue_id`).bind(generation).all<{ ready: number }>();
      expect(crawled.results.map(row => row.ready)).toEqual([1, 1, 0]);
      const team = await env.DB.prepare(`SELECT briefing_data IS NOT NULL ready FROM team_issues
        WHERE id IN (992200,992201) ORDER BY id`).all<{ ready: number }>();
      expect(team.results.map(row => row.ready)).toEqual([1, 0]);
      // 18 billed successes at 1,000 micros plus two conservative 20,000-micro first attempts.
      expect(await env.DB.prepare("SELECT spent_micros,reserved_micros FROM summary_budget WHERE month='2031-04'").first())
        .toEqual({ spent_micros: 58_000, reserved_micros: 0 });
    } finally {
      await env.DB.prepare("DELETE FROM team_issues WHERE id IN (992200,992201)").run();
      for (let i = 0; i < Math.min(ids.length, 3); i++) await cleanupIssue(generation, `ai-bound-${i}`, 992100 + i, ids[i]);
      await cleanupArticles(ids.slice(3));
      vi.useRealTimers();
    }
  });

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

describe("issue AI recency window", () => {
  it("excludes old issues from briefings and change notes", async () => {
    const now = Math.floor(Date.parse("2029-07-01T12:00:00Z") / 1000);
    const generationId = await currentGenerationId();
    const recent = await insertArticle("https://v.daum.net/v/issue-recent-source", BODY_RECENT, now - 120);
    const stale = await insertArticle(
      "https://v.daum.net/v/issue-stale-source",
      BODY_STALE,
      now - ISSUE_AI_RECENCY_WINDOW_SECONDS - 60,
    );
    // Article summaries are already present, so only the issue-level stages run.
    await env.DB.prepare("UPDATE articles SET summary='preload' WHERE id IN (?,?)").bind(recent, stale).run();
    await insertIssue(generationId, 991101, "ai-window-recent", "최근 수집 이슈", recent, now);
    await insertIssue(generationId, 991102, "ai-window-old", "오래된 수집 이슈", stale, now);
    const calls: ProviderCall[] = [];
    vi.stubGlobal("fetch", providerMock(calls, { sourceRef: recent }));
    try {
      await generatePendingSummaries(aiEnv(), now);
      const briefing = await generatePendingChangeNotes(aiEnv(), now);

      const issues = await env.DB.prepare("SELECT issue_id,summary,briefing_data FROM issue_generation_issues WHERE issue_id IN (991101,991102)")
        .all<{ issue_id: number; summary: string | null; briefing_data: string | null }>();
      const byId = new Map(issues.results.map(row => [row.issue_id, row]));
      expect(byId.get(991101)).toMatchObject({ summary: "검증된 이슈 요약" });
      expect(byId.get(991101)?.briefing_data).toContain("지자체가 주말 통행 제한을 검토하고 있습니다.");
      expect(byId.get(991102)).toMatchObject({ summary: null, briefing_data: null });

      expect(briefing).toEqual({ generated: 1, skipped: 0 });
      const notes = await env.DB.prepare("SELECT issue_id,change_note FROM issue_change_notes WHERE issue_id IN (991101,991102)")
        .all<{ issue_id: number; change_note: string }>();
      expect(notes.results).toEqual([{ issue_id: 991101, change_note: "시민 의견 수렴 일정 내용을 추가했어요" }]);

      const briefingPrompts = calls.filter(call => call.kind === "issue_briefing").map(call => call.input).join("\n");
      expect(briefingPrompts).toContain("최근 수집 이슈");
      expect(briefingPrompts).not.toContain("오래된 수집 이슈");
    } finally {
      await cleanupIssue(generationId, "ai-window-recent", 991101, recent);
      await cleanupIssue(generationId, "ai-window-old", 991102, stale);
    }
  });
});
