/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { generatePendingSummaries, reserveSummaryBudget, settleSummaryBudget } from "../src/adapters/summaries";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }
beforeAll(() => initializeSchema(env.DB));
afterEach(() => vi.unstubAllGlobals());

function mockedSummary(cost = 0.001): Response {
  return Response.json({ model: "test/cheap", usage: { cost }, choices: [{ message: { content: '{"summary":"검증된 요약"}' } }] });
}

function mockedBriefing(sourceId: number, cost = 0.001): Response {
  return Response.json({ model: "test/structured", usage: { cost }, choices: [{ message: { content: JSON.stringify({
    summary: "검증된 이슈 요약", body: ["지자체가 주말 통행 제한을 검토하고 있습니다."], unconfirmed: ["시행 구간은 아직 확인되지 않았습니다."],
    perspectives: [{ name: "대중교통 이용자", keyword: "이동 편의", claim: "대체 이동 수단을 먼저 보강해야 합니다.", evidence: "현재 자료는 배차 현황을 보여줍니다.", alternative: null, source_ref: sourceId }], related_refs: [],
  }) } }] });
}

describe("summary generation and public fields", () => {
  const now = Math.floor(Date.parse("2026-10-27T12:00:00Z") / 1000);

  it("reserves atomically, creates bounded article summaries, and never exposes body text", async () => {
    const bodyText = "private article body must not leave D1";
    const articleRow = await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?) RETURNING id")
      .bind("https://v.daum.net/v/999", "기사 제목", "Daum", "정치", "2026-10-27T12:00:00Z", now, bodyText, now).first<{ id: number }>();
    await env.DB.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at)
      VALUES('legacy',999,'summary-issue','요약 이슈','정치',?,?)`).bind(now, now).run();
    await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES('legacy','summary-issue',?)")
      .bind(articleRow!.id).run();
    const calls = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).provider.max_price.request).toBeLessThanOrEqual(0.04);
      const request = JSON.parse(String(init?.body)) as { response_format: { json_schema: { name: string } } };
      return request.response_format.json_schema.name === "issue_briefing" ? mockedBriefing(articleRow!.id) : mockedSummary();
    });
    vi.stubGlobal("fetch", calls);
    await generatePendingSummaries({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "test/fallback" }, now);
    expect(calls).toHaveBeenCalledTimes(2);
    const response = await worker.fetch!(new Request("https://example.com/v1/articles"), env);
    const json = await response.text();
    expect(json).toContain('"summary":"검증된 요약"');
    expect(json).toContain('"ai_generated":true');
    expect(json).toContain('"summary_model":"test/cheap"');
    expect(json).not.toContain(bodyText);
    const issueResponse = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const issueJson = await issueResponse.text();
    expect(issueJson).toContain('"summary":"검증된 요약"');
    expect(issueJson).toContain('"ai_generated":true');
    expect(issueJson).toContain('"briefing":{"body":["지자체가 주말 통행 제한을 검토하고 있습니다."],"unconfirmed":["시행 구간은 아직 확인되지 않았습니다."]');
    expect(issueJson).toContain('"keyword":"이동 편의"');
    expect(issueJson).not.toContain(bodyText);
  });

  it("stops before provider calls at the cap and when an earlier call consumes the remaining budget", async () => {
    const key = "2026-10";
    for (const suffix of [1001, 1002]) {
      await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?)")
        .bind(`https://v.daum.net/v/${suffix}`, `cap test ${suffix}`, "Daum", "정치", "2026-10-27T12:00:00Z", now, `body ${suffix}`, now).run();
    }
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros) VALUES(?,?,0)").bind(key, 20_000_000).run();
    const calls = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).provider.max_price.request).toBe(0.02);
      return mockedSummary();
    });
    vi.stubGlobal("fetch", calls);
    const config = { ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" };
    await generatePendingSummaries(config, now);
    expect(calls).not.toHaveBeenCalled();
    await env.DB.prepare("UPDATE summary_budget SET spent_micros=19_980_000 WHERE month=?").bind(key).run();
    await generatePendingSummaries(config, now);
    expect(calls).toHaveBeenCalledTimes(1);
    const row = await env.DB.prepare("SELECT spent_micros,reserved_micros FROM summary_budget WHERE month=?").bind(key).first<{ spent_micros: number; reserved_micros: number }>();
    expect(row).toMatchObject({ spent_micros: 19_981_000, reserved_micros: 0 });
  });

  it("serializes provider reservations and prevents concurrent calls exceeding the cap", async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros) VALUES('2026-11',0,0)").run();
    const reservationTime = Math.floor(Date.parse("2026-11-05T12:00:00Z") / 1000);
    const reservations = await Promise.all([reserveSummaryBudget(env.DB, "2026-11", reservationTime), reserveSummaryBudget(env.DB, "2026-11", reservationTime)]);
    expect(reservations.filter(Boolean)).toHaveLength(1);
    expect(reservations.filter(Boolean)[0]).toMatchObject({ amount: 40_000 });
    const row = await env.DB.prepare("SELECT spent_micros,reserved_micros FROM summary_budget WHERE month='2026-11'").first<{ spent_micros: number; reserved_micros: number }>();
    expect(row).toMatchObject({ spent_micros: 0, reserved_micros: 40_000 });
  });

  it("recovers an expired reservation by charging its full reserved amount", async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros,reserved_at) VALUES('2026-12',0,0,NULL)").run();
    const staleAt = Math.floor(Date.parse("2026-12-05T12:00:00Z") / 1000);
    const stale = await reserveSummaryBudget(env.DB, "2026-12", staleAt);
    const recovered = await reserveSummaryBudget(env.DB, "2026-12", staleAt + 121);
    expect(recovered).toMatchObject({ amount: 40_000 });
    expect(recovered?.id).not.toBe(stale?.id);
    await settleSummaryBudget(env.DB, stale!, 50_000);
    const row = await env.DB.prepare("SELECT spent_micros,reserved_micros FROM summary_budget WHERE month='2026-12'").first<{ spent_micros: number; reserved_micros: number }>();
    expect(row).toMatchObject({ spent_micros: 40_000, reserved_micros: 40_000 });
  });

  it("settles untrusted over-reservation usage fail-closed at the configured cap", async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros) VALUES('2026-12',0,0)").run();
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("https://v.daum.net/v/1301", "over-cap test", "Daum", "정치", "2026-12-05T12:00:00Z", now, "over-cap body", now).run();
    vi.stubGlobal("fetch", vi.fn(async () => mockedSummary(25)));
    await generatePendingSummaries({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, Math.floor(Date.parse("2026-12-05T12:00:00Z") / 1000));
    const row = await env.DB.prepare("SELECT spent_micros,reserved_micros FROM summary_budget WHERE month='2026-12'").first<{ spent_micros: number; reserved_micros: number }>();
    expect(row?.spent_micros).toBeGreaterThan(20_000_000);
    expect(row?.reserved_micros).toBe(0);
    const callsBefore = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length;
    await generatePendingSummaries({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, Math.floor(Date.parse("2026-12-05T12:00:00Z") / 1000));
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(callsBefore);
  });

  it("keeps structured Briefing sections hidden when the shared budget is exhausted", async () => {
    const runAt = Math.floor(Date.parse("2027-01-05T12:00:00Z") / 1000);
    const article = await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?) RETURNING id")
      .bind("https://v.daum.net/v/briefing-cap", "briefing cap source", "Daum", "사회", "2027-01-05", runAt, "private briefing source body", runAt).first<{id:number}>();
    await env.DB.prepare("INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at) VALUES('legacy',?,?,?,?,?,?)")
      .bind(1801, "briefing-cap", "Briefing cap issue", "사회", runAt, runAt).run();
    await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES('legacy','briefing-cap',?)").bind(article!.id).run();
    const month = "2027-01";
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros) VALUES(?,?,0)").bind(month, 20_000_000).run();
    const provider = vi.spyOn(globalThis, "fetch");
    await generatePendingSummaries({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, runAt);
    expect(provider).not.toHaveBeenCalled();
    const response = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const payload = await response.text();
    const item = (JSON.parse(payload) as {items:Array<{id:number;briefing:unknown}>}).items.find(value => value.id === 1801);
    expect(item?.briefing).toBeNull();
    expect(payload).not.toContain("private briefing source body");
    provider.mockRestore();
  });

  it("adds AI metadata to issue cards without exposing any source body", async () => {
    const articleId = await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?) RETURNING id")
      .bind("https://v.daum.net/v/1201", "issue card", "Daum", "정치", "2026-10-27T12:00:00Z", now, "private article body", now).first<{ id: number }>();
    await env.DB.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model)
      VALUES('legacy',1201,'summary-test','issue card','정치',?,?,?,?)`)
      .bind(now, now, "이슈 요약", "test/cheap").run();
    await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES('legacy','summary-test',?)")
      .bind(articleId!.id).run();
    const response = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const payload = await response.json() as { items: Array<{ summary: string; ai_generated: boolean; summary_model: string; articles: Array<Record<string, unknown>> }> };
    expect(payload.items.some(item => item.summary === "이슈 요약" && item.ai_generated && item.summary_model === "test/cheap")).toBe(true);
    expect(JSON.stringify(payload)).not.toContain("private article body");
  });
});
