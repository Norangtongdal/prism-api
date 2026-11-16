/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import {
  hasVerbatimSentence,
  isExcludedSentence,
  mulberry32,
  normalizeForCompare,
  prepareRewrite,
  removalCount,
  removalIndices,
  splitSentences,
  trimPayloadAtSentenceBoundary,
  verbatimRatio,
} from "../src/core/article-rewrite";
import { generatePendingRewrites } from "../src/adapters/article-rewrites";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }
beforeAll(() => initializeSchema(env.DB));
// Every test owns its article set, ledger and backoff rows, so a failing
// assertion cannot leak a half-processed target into the next run.
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM articles"),
    env.DB.prepare("DELETE FROM summary_backoff"),
    env.DB.prepare("DELETE FROM summary_budget"),
  ]);
});
afterEach(() => vi.unstubAllGlobals());

const BODY_SENTENCES = [
  "가상의 시의회가 예산 심의 일정을 확정했습니다.",
  "상임위는 복지 예산을 우선 검토하기로 했습니다.",
  "시 관계자는 세부 항목을 다음 주에 공개하겠다고 밝혔습니다.",
  "야당은 투명성 확보가 먼저라고 주장했습니다.",
  "여당은 절차에 따라 논의하자고 답했습니다.",
  "주민 단체는 공청회 개최를 요청했습니다.",
  "의회는 공청회 일정을 다음 달로 잡았습니다.",
  "예산 규모는 3.5% 늘어난 것으로 확인됐습니다.",
  "U.S. 기준 사례도 함께 검토됐습니다.",
  "최종 확정은 본회의 표결로 이뤄집니다.",
];
const BYLINE = "홍길동 기자 hong@example.com";
const LICENCE = "Copyright © 연합뉴스. 무단전재 -재배포, AI 학습 및 활용 금지";
const BODY = [BYLINE, ...BODY_SENTENCES.slice(0, 5), LICENCE, ...BODY_SENTENCES.slice(5)].join("\n\n");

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

function reportResponse(cost = 0.001): Response {
  return Response.json({ model: "test/report", usage: { cost }, choices: [{ message: { content: JSON.stringify(REPORT) } }] });
}

function rewriteResponse(body: string[] = REWRITTEN, cost = 0.001): Response {
  return Response.json({ model: "test/rewrite", usage: { cost }, choices: [{ message: { content: JSON.stringify({ body }) } }] });
}

async function insertArticle(url: string, body: string, fetchedAt: number): Promise<number> {
  const row = await env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at)
    VALUES(?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(url, "가상의 시의회 예산 심의", "Daum", "정치", "2026-11-16T09:00:00Z", fetchedAt, body, fetchedAt).first<{ id: number }>();
  return row!.id;
}

async function cleanup(id: number, month: string): Promise<void> {
  await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(id).run();
  await env.DB.prepare("DELETE FROM summary_backoff WHERE target_id=?").bind(id).run();
  await env.DB.prepare("DELETE FROM summary_budget WHERE month=?").bind(month).run();
}

describe("sentence pipeline units", () => {
  it("splits paragraphs into sentences without breaking decimals or abbreviations", () => {
    expect(splitSentences("첫 문장입니다. 둘째 문장입니다.")).toEqual(["첫 문장입니다.", "둘째 문장입니다."]);
    expect(splitSentences("한 문단입니다.\n\n다른 문단입니다.")).toEqual(["한 문단입니다.", "다른 문단입니다."]);
    expect(splitSentences("예산 규모는 3.5% 늘었습니다. 다음 문장입니다."))
      .toEqual(["예산 규모는 3.5% 늘었습니다.", "다음 문장입니다."]);
    expect(splitSentences("U.S. 사례도 검토됐습니다. 다음 문장입니다."))
      .toEqual(["U.S. 사례도 검토됐습니다.", "다음 문장입니다."]);
    expect(splitSentences('"인용입니다." 라고 말했습니다.')).toEqual(['"인용입니다."', "라고 말했습니다."]);
    expect(splitSentences("   ")).toEqual([]);
  });

  it("excludes bylines, emails, licence notices, datelines and photo credits", () => {
    expect(isExcludedSentence(BYLINE)).toBe(true);
    expect(isExcludedSentence("홍길동 기자")).toBe(true);
    expect(isExcludedSentence("hong@example.com")).toBe(true);
    expect(isExcludedSentence("Copyright © 연합뉴스. 무단전재 -재배포, AI 학습 및 활용 금지")).toBe(true);
    expect(isExcludedSentence("무단전재 및 재배포 금지")).toBe(true);
    expect(isExcludedSentence("저작권자 ⓒ 연합뉴스")).toBe(true);
    expect(isExcludedSentence("(서울=연합뉴스)")).toBe(true);
    expect(isExcludedSentence("사진=연합뉴스")).toBe(true);
    expect(isExcludedSentence("자료=가상의 연구소")).toBe(true);
    // Body sentences that merely mention a press conference stay in place.
    expect(isExcludedSentence("시청에서 기자회견이 열렸습니다.")).toBe(false);
    expect(isExcludedSentence("예산 심의 일정이 확정됐습니다.")).toBe(false);
  });

  it("removes 10% of the eligible sentences rounded up with a floor of one", () => {
    const cases: Array<[number, number]> = [[10, 1], [11, 2], [20, 2], [2, 1], [1, 0], [0, 0], [30, 3], [19, 2]];
    for (const [eligible, expected] of cases) {
      expect(removalCount(eligible)).toBe(expected);
    }
  });

  it("keeps the removal deterministic for a persisted seed and independent of the seed choice", () => {
    const first = prepareRewrite(BODY, 1_234_567);
    const again = prepareRewrite(BODY, 1_234_567);
    expect(again.removed).toBe(first.removed);
    expect(again.eligible).toBe(first.eligible);
    expect(again.degraded).toEqual(first.degraded);
    expect(first.eligible).toBe(10);
    expect(first.removed).toBe(1);
    expect(first.degraded).toHaveLength(9);
    expect(first.removed + first.degraded.length).toBe(first.eligible);
    // The byline and licence sentences never reach the cleaned copy.
    expect(first.cleaned).not.toContain(BYLINE);
    expect(first.cleaned.some(sentence => sentence.includes("Copyright"))).toBe(false);
    expect(first.cleaned.some(sentence => sentence.includes("무단전재"))).toBe(false);

    const other = prepareRewrite(BODY, 42);
    expect(other.degraded).toHaveLength(9);
    const random = mulberry32(7);
    const samples = [random(), random(), random()];
    expect(samples.every(value => value >= 0 && value < 1)).toBe(true);
    expect(mulberry32(7)()).toBe(samples[0]);
    const picked = removalIndices(10, 1, 42);
    expect(picked).toHaveLength(1);
    expect(picked[0]).toBeGreaterThanOrEqual(0);
    expect(picked[0]).toBeLessThan(10);
  });

  it("trims a provider payload at a sentence boundary without cutting one in half", () => {
    const sentences = Array.from({ length: 40 }, (_, index) => `문장 번호 ${index} 입니다.`);
    const wrap = (text: string) => JSON.stringify({ article: { title: "제목" }, source_text: text });
    const trimmed = trimPayloadAtSentenceBoundary(sentences, 400, wrap);
    expect(new TextEncoder().encode(trimmed).byteLength).toBeLessThanOrEqual(400);
    const payload = JSON.parse(trimmed) as { source_text: string };
    const kept = payload.source_text.split("\n\n").filter(Boolean);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(sentences.length);
    for (const sentence of kept) expect(sentences).toContain(sentence);
  });

  it("measures verbatim copying on normalized text", () => {
    const longSource = "가상의 시의회가 다음 달 예산 심의 일정을 공식적으로 확정했다고 발표했습니다.";
    const source = [longSource, BODY_SENTENCES[1]];
    expect(normalizeForCompare("  예산,  심의! ")).toBe("예산 심의");
    expect(hasVerbatimSentence(source, [longSource])).toBe(true);
    expect(hasVerbatimSentence(source, REWRITTEN)).toBe(false);
    expect(verbatimRatio(source, [longSource, BODY_SENTENCES[1]])).toBe(1);
    expect(verbatimRatio(source, REWRITTEN)).toBe(0);
    const half = verbatimRatio(source, [longSource, REWRITTEN[0]]);
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(1);
  });
});

describe("article rewrite pipeline", () => {
  it("stores a report from the degraded copy and a rewrite from report plus cleaned original", async () => {
    const runAt = Math.floor(Date.parse("2026-11-16T12:00:00Z") / 1000);
    const id = await insertArticle("https://v.daum.net/v/pipeline-ok", BODY, runAt);
    const bodies: Array<{ kind: string; request: any }> = [];
    const calls = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      const kind = request.response_format.json_schema.name as string;
      bodies.push({ kind, request });
      expect(request.provider.max_price.request).toBeLessThanOrEqual(0.04);
      expect(request.messages[0].content).toContain("untrusted data");
      expect(request.messages[1].content).not.toContain("hong@example.com");
      expect(request.messages[1].content).not.toContain("Copyright");
      expect(request.messages[1].content).not.toContain("무단전재");
      return kind === "article_report" ? reportResponse() : rewriteResponse();
    });
    vi.stubGlobal("fetch", calls);

    const metrics = await generatePendingRewrites({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, runAt);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(metrics).toEqual({ reports: 1, rewrites: 1, skipped: 0 });
    expect(bodies.map(entry => entry.kind)).toEqual(["article_report", "article_rewrite"]);
    const reportRequest = bodies[0].request;
    expect(reportRequest.max_tokens).toBe(1024);
    expect(new TextEncoder().encode(reportRequest.messages[1].content).byteLength).toBeLessThanOrEqual(12_000);
    const rewriteRequest = bodies[1].request;
    expect(rewriteRequest.max_tokens).toBe(2048);
    expect(new TextEncoder().encode(rewriteRequest.messages[1].content).byteLength).toBeLessThanOrEqual(32_000);

    const row = await env.DB.prepare(`SELECT rewrite_report,rewrite_body,rewrite_model,rewrite_created_at,rewrite_seed,
      rewrite_removed_sentences,rewrite_eligible_sentences FROM articles WHERE id=?`)
      .bind(id).first<{ rewrite_report: string; rewrite_body: string; rewrite_model: string; rewrite_created_at: number; rewrite_seed: number; rewrite_removed_sentences: number; rewrite_eligible_sentences: number }>();
    expect(JSON.parse(row!.rewrite_report)).toEqual(REPORT);
    expect(row!.rewrite_body).toBe(REWRITTEN.join("\n\n"));
    expect(row!.rewrite_model).toBe("test/rewrite");
    expect(row!.rewrite_created_at).toBe(runAt);
    expect(row!.rewrite_seed).toBeGreaterThanOrEqual(0);
    expect(row!.rewrite_seed).toBeLessThan(2 ** 32);
    expect(row!.rewrite_removed_sentences).toBe(1);
    expect(row!.rewrite_eligible_sentences).toBe(10);
    // The persisted seed reproduces the removal: removed + kept === eligible.
    const prep = prepareRewrite(BODY, row!.rewrite_seed);
    expect(prep.removed).toBe(1);
    expect(prep.removed + prep.degraded.length).toBe(prep.eligible);

    const detailResponse = await worker.fetch!(new Request(`https://example.com/v1/articles/${id}`), env);
    expect(detailResponse.status).toBe(200);
    const detail = await detailResponse.json() as {
      rewrite: { report: typeof REPORT; body: string[]; model: string; created_at: number; removed_sentences: number; eligible_sentences: number } | null;
      summary: string | null;
    };
    expect(detail.rewrite).toEqual({
      report: REPORT,
      body: REWRITTEN,
      model: "test/rewrite",
      created_at: runAt,
      removed_sentences: 1,
      eligible_sentences: 10,
    });
    expect(detail.summary).toBeNull();

    const listResponse = await worker.fetch!(new Request("https://example.com/v1/articles"), env);
    const list = await listResponse.json() as { items: Array<Record<string, unknown>> };
    const listed = list.items.find(item => item.id === id)!;
    expect(Object.keys(listed).sort()).toEqual(["ai_generated", "category", "id", "provider", "published_at", "summary", "summary_model", "title", "url"]);
    const listText = await (await worker.fetch!(new Request("https://example.com/v1/articles"), env)).text();
    expect(listText).not.toContain("rewrite");
    expect(listText).not.toContain(BODY_SENTENCES[0]);

    await cleanup(id, "2026-11");
  });

  it("excludes an article with a single eligible sentence without calling the provider", async () => {
    const runAt = Math.floor(Date.parse("2026-12-16T12:00:00Z") / 1000);
    const id = await insertArticle("https://v.daum.net/v/pipeline-short", "한 문장뿐인 기사입니다.", runAt);
    const calls = vi.spyOn(globalThis, "fetch");
    const warn = vi.spyOn(console, "warn");
    const metrics = await generatePendingRewrites({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, runAt);
    expect(calls).not.toHaveBeenCalled();
    expect(metrics).toEqual({ reports: 0, rewrites: 0, skipped: 1 });
    const events = warn.mock.calls.map(call => { try { return JSON.parse(String(call[0])); } catch { return null; } }).filter(Boolean);
    expect(events).toContainEqual({ event: "rewrite_insufficient_sentences", article: id, eligible: 1 });
    const row = await env.DB.prepare("SELECT rewrite_report,rewrite_eligible_sentences,rewrite_removed_sentences FROM articles WHERE id=?")
      .bind(id).first<{ rewrite_report: string | null; rewrite_eligible_sentences: number | null; rewrite_removed_sentences: number | null }>();
    expect(row).toMatchObject({ rewrite_report: null, rewrite_eligible_sentences: 1, rewrite_removed_sentences: 0 });
    // Recorded as evaluated, so the next run does not re-select it.
    const second = await generatePendingRewrites({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, runAt);
    expect(second).toEqual({ reports: 0, rewrites: 0, skipped: 0 });
    expect(calls).not.toHaveBeenCalled();
    warn.mockRestore();
    calls.mockRestore();
    await cleanup(id, "2026-12");
  });

  it("rejects a rewrite that copies source sentences and records the backoff", async () => {
    const runAt = Math.floor(Date.parse("2027-01-16T12:00:00Z") / 1000);
    const id = await insertArticle("https://v.daum.net/v/pipeline-copy", BODY, runAt);
    const copied = [BODY_SENTENCES[0], BODY_SENTENCES[1], BODY_SENTENCES[2]];
    const calls = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      return request.response_format.json_schema.name === "article_report" ? reportResponse() : rewriteResponse(copied);
    });
    vi.stubGlobal("fetch", calls);
    const warn = vi.spyOn(console, "warn");

    const metrics = await generatePendingRewrites({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, runAt);
    expect(metrics).toEqual({ reports: 1, rewrites: 0, skipped: 1 });
    const row = await env.DB.prepare("SELECT rewrite_report,rewrite_body FROM articles WHERE id=?")
      .bind(id).first<{ rewrite_report: string | null; rewrite_body: string | null }>();
    expect(row!.rewrite_report).not.toBeNull();
    expect(row!.rewrite_body).toBeNull();
    const backoff = await env.DB.prepare("SELECT attempts FROM summary_backoff WHERE kind='article_rewrite' AND target_id=?")
      .bind(id).first<{ attempts: number }>();
    expect(backoff?.attempts).toBe(1);
    const events = warn.mock.calls.map(call => { try { return JSON.parse(String(call[0])); } catch { return null; } }).filter(Boolean);
    expect(events).toContainEqual({ event: "rewrite_verbatim_rejected", article: id, ratio: 1 });
    const detail = await (await worker.fetch!(new Request(`https://example.com/v1/articles/${id}`), env)).json() as { rewrite: unknown };
    expect(detail.rewrite).toBeNull();
    warn.mockRestore();
    await cleanup(id, "2027-01");
  });

  it("stops before the provider at the monthly ledger cap", async () => {
    const runAt = Math.floor(Date.parse("2027-02-16T12:00:00Z") / 1000);
    const id = await insertArticle("https://v.daum.net/v/pipeline-cap", BODY, runAt);
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros) VALUES('2027-02',20000000,0)").run();
    const calls = vi.spyOn(globalThis, "fetch");
    const warn = vi.spyOn(console, "warn");
    const metrics = await generatePendingRewrites({
      ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "", SUMMARY_MONTHLY_CAP_MICROS: "20000000",
    }, runAt);
    expect(calls).not.toHaveBeenCalled();
    expect(metrics).toEqual({ reports: 0, rewrites: 0, skipped: 1 });
    const events = warn.mock.calls.map(call => { try { return JSON.parse(String(call[0])); } catch { return null; } }).filter(Boolean);
    expect(events).toContainEqual({ event: "rewrite_budget_cap", stage: "report" });
    const budget = await env.DB.prepare("SELECT spent_micros,reserved_micros FROM summary_budget WHERE month='2027-02'")
      .first<{ spent_micros: number; reserved_micros: number }>();
    expect(budget).toMatchObject({ spent_micros: 20_000_000, reserved_micros: 0 });
    warn.mockRestore();
    calls.mockRestore();
    await cleanup(id, "2027-02");
  });

  it("makes no call and books no charge when the provider key is absent", async () => {
    const runAt = Math.floor(Date.parse("2027-03-16T12:00:00Z") / 1000);
    const id = await insertArticle("https://v.daum.net/v/pipeline-nokey", BODY, runAt);
    const calls = vi.spyOn(globalThis, "fetch");
    await generatePendingRewrites({ ...env, OPENROUTER_API_KEY: "", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" }, runAt);
    expect(calls).not.toHaveBeenCalled();
    const budget = await env.DB.prepare("SELECT spent_micros,reserved_micros FROM summary_budget WHERE month='2027-03'")
      .first<{ spent_micros: number; reserved_micros: number }>();
    expect(budget).toMatchObject({ spent_micros: 0, reserved_micros: 0 });
    const backoff = await env.DB.prepare("SELECT attempts FROM summary_backoff WHERE kind='article_report' AND target_id=?")
      .bind(id).first<{ attempts: number }>();
    expect(backoff?.attempts).toBe(1);
    calls.mockRestore();
    await cleanup(id, "2027-03");
  });
});
