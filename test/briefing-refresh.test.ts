/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { BRIEFING_REFRESH_ISSUE_IDS, refreshFrozenBriefings } from "../src/adapters/briefing-refresh";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }
beforeAll(() => initializeSchema(env.DB));
afterEach(() => vi.unstubAllGlobals());

const oldBriefing = JSON.stringify({
  body: ["이전 계약으로 만든 본문이에요."], unconfirmed: [], perspectives: [], concerns: [], related: [],
  question: "지금은 어떤 관리와 평가 방식이 필요해요?",
  facts: ["국세청이 발표한 사실이에요.", "공단이 발표한 사실이에요."],
  impacts: [
    { situation: "제안 관세율", change: "달라질 수 있어요.", worry: "부담이 커질 수 있어요.", unknown: "아직 몰라요." },
    { situation: "25% 인상 가능성", change: "달라질 수 있어요.", worry: "부담이 커질 수 있어요.", unknown: "아직 몰라요." },
    { situation: "AI·반도체주 급락", change: "달라질 수 있어요.", worry: "부담이 커질 수 있어요.", unknown: "아직 몰라요." },
  ],
  applies_to: "대한민국의 20대도 영향을 받을 수 있어요.",
  thought_start: { question: "가장 신경 쓰이는 점은 무엇인가요?", issues: ["관리", "평가", "일정", "지원"] },
});

function newBriefing(): Response {
  return Response.json({ model: "test/structured", usage: { cost: 0.002 }, choices: [{ message: { content: JSON.stringify({
    summary: "새로 만든 요약이에요.",
    body: ["이전 계약으로 만든 본문이에요."],
    unconfirmed: [],
    perspectives: [],
    concerns: [],
    related_refs: [],
    question: "어떤 관리와 평가 방식이 필요할까요?",
    thought_start: { question: "가장 신경 쓰이는 점은 무엇인가요?", issues: ["관리", "평가", "일정", "지원"] },
    facts: [
      "수석 합격자가 부정행위를 했다고 자백했고, 다른 시험에서도 부정행위가 잇따라 적발됐어요.",
      "정부는 감독과 탐지 장비를 늘리고, 최근 시험 결과도 다시 살펴보기로 했어요.",
    ],
    impacts: [
      { situation: "수험생", change: "준비 방식이 달라질 수 있어요.", worry: "재응시까지 기간이 부족할 수 있어요.", unknown: "재검토 대상은 아직 정해지지 않았어요." },
      { situation: "대학생", change: "응시 일정이 바뀔 수 있어요.", worry: "준비 시간이 부족할 수 있어요.", unknown: "일정 변경 여부는 아직 정해지지 않았어요." },
      { situation: "이미 합격한 사람", change: "결과를 다시 확인받을 수 있어요.", worry: "자격 효력이 흔들릴 수 있어요.", unknown: "재검증 범위는 아직 정해지지 않았어요." },
    ],
    applies_to: "대한민국의 20대도 상황에 따라 영향을 받을 수 있어요.",
  }) } }] });
}

async function seedIssue(issueId: number, pool: "live" | "archived", title: string): Promise<number> {
  const article = await env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at)
    VALUES(?,?,?,?,?,?,?,?) RETURNING id`)
    .bind(`https://v.daum.net/v/refresh-${issueId}`, `${title} 출처`, "Daum", "사회", "2026-11-26T00:00:00Z", 1795000000, "공개된 출처 본문이에요.", 1795000000)
    .first<{ id: number }>();
  if (pool === "live") {
    await env.DB.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
      VALUES('legacy',?,?,?,'사회',?,?,?,?,?)`)
      .bind(issueId, `refresh-${issueId}`, title, 1795000000, 1795000000, "기존 이슈 요약이에요.", "old/model", oldBriefing).run();
    await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES('legacy',?,?)")
      .bind(`refresh-${issueId}`, article!.id).run();
  } else {
    await env.DB.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
      VALUES(?,?,?,'사회',?,?,?,?,?)`)
      .bind(issueId, `refresh-${issueId}`, title, 1795000000, 1795000000, "아카이브 요약이에요.", "old/model", oldBriefing).run();
    await env.DB.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueId, article!.id).run();
  }
  return article!.id;
}

const config = () => ({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "" } as Env);

describe("one-time frozen briefing refresh", () => {
  it("freezes exactly twenty ids", () => {
    expect(BRIEFING_REFRESH_ISSUE_IDS).toHaveLength(20);
    expect(new Set(BRIEFING_REFRESH_ISSUE_IDS).size).toBe(20);
    expect(BRIEFING_REFRESH_ISSUE_IDS.every(id => Number.isSafeInteger(id) && id > 0)).toBe(true);
  });

  it("rewrites only the listed briefings and only the briefing columns", async () => {
    const liveId = 2101;
    const archivedId = 2102;
    const untouchedId = 2103;
    await seedIssue(liveId, "live", "새 계약 대상 이슈");
    await seedIssue(archivedId, "archived", "새 계약 대상 아카이브");
    await seedIssue(untouchedId, "live", "대상이 아닌 이슈");

    const calls = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { response_format: { json_schema: { name: string } } };
      expect(request.response_format.json_schema.name).toBe("issue_briefing");
      return newBriefing();
    });
    vi.stubGlobal("fetch", calls);

    const result = await refreshFrozenBriefings(config(), 1795100000, [liveId, archivedId, 999_999]);

    expect(calls).toHaveBeenCalledTimes(2);
    expect(result.rows.map(row => [row.issue_id, row.outcome])).toEqual([
      [liveId, "generated"], [archivedId, "generated"], [999_999, "absent"],
    ]);
    expect(result.generated).toBe(2);
    expect(result.costMicros).toBe(4_000);

    const live = await env.DB.prepare("SELECT summary,summary_model,briefing_data FROM issue_generation_issues WHERE issue_id=?")
      .bind(liveId).first<{ summary: string; summary_model: string; briefing_data: string }>();
    expect(live).toMatchObject({ summary: "기존 이슈 요약이에요.", summary_model: "old/model" });
    expect(JSON.parse(live!.briefing_data)).toMatchObject({
      question: "어떤 관리와 평가 방식이 필요할까요?",
      impacts: expect.arrayContaining([expect.objectContaining({ situation: "수험생" })]),
    });

    const archived = await env.DB.prepare("SELECT summary,summary_model,briefing_data FROM archived_issues WHERE issue_id=?")
      .bind(archivedId).first<{ summary: string; summary_model: string; briefing_data: string }>();
    expect(archived).toMatchObject({ summary: "아카이브 요약이에요.", summary_model: "old/model" });
    expect(JSON.parse(archived!.briefing_data).question).toBe("어떤 관리와 평가 방식이 필요할까요?");

    const untouched = await env.DB.prepare("SELECT briefing_data FROM issue_generation_issues WHERE issue_id=?").bind(untouchedId)
      .first<{ briefing_data: string }>();
    expect(untouched!.briefing_data).toBe(oldBriefing);

    const spent = await env.DB.prepare("SELECT spent_micros FROM summary_budget WHERE month='2026-11'").first<{ spent_micros: number }>();
    expect(spent!.spent_micros).toBe(4_000);
  });

  it("skips a row that already meets the contract without a provider call", async () => {
    const issueId = 2301;
    await seedIssue(issueId, "live", "이미 새 계약인 이슈");
    const conformant = JSON.parse(oldBriefing) as Record<string, unknown>;
    conformant.question = "어떤 관리와 평가 방식이 필요할까요?";
    conformant.facts = [
      "수석 합격자가 부정행위를 했다고 자백했고, 다른 시험에서도 적발됐어요.",
      "정부는 감독 장비를 늘리기로 했어요.",
    ];
    conformant.impacts = [
      { situation: "수험생", change: "준비 방식이 달라질 수 있어요.", worry: "재응시 기간이 부족할 수 있어요.", unknown: "대상은 아직 정해지지 않았어요." },
      { situation: "대학생", change: "일정이 바뀔 수 있어요.", worry: "준비 시간이 부족할 수 있어요.", unknown: "변경 여부는 아직 정해지지 않았어요." },
      { situation: "이미 합격한 사람", change: "결과를 다시 확인받을 수 있어요.", worry: "자격이 흔들릴 수 있어요.", unknown: "범위는 아직 정해지지 않았어요." },
    ];
    await env.DB.prepare("UPDATE issue_generation_issues SET briefing_data=? WHERE issue_id=?").bind(JSON.stringify(conformant), issueId).run();
    const calls = vi.fn();
    vi.stubGlobal("fetch", calls);

    const result = await refreshFrozenBriefings(config(), 1795300000, [issueId]);

    expect(calls).not.toHaveBeenCalled();
    expect(result.rows).toEqual([{ issue_id: issueId, outcome: "skipped", cost_micros: 0, reason: "already_conformant" }]);
    const row = await env.DB.prepare("SELECT briefing_data FROM issue_generation_issues WHERE issue_id=?").bind(issueId).first<{ briefing_data: string }>();
    expect(JSON.parse(row!.briefing_data).question).toBe("어떤 관리와 평가 방식이 필요할까요?");
  });

  it("keeps the previous cache when the provider output fails the new contract", async () => {
    const issueId = 2201;
    await seedIssue(issueId, "live", "실패 대상 이슈");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      model: "test/structured", usage: { cost: 0.002 },
      choices: [{ message: { content: JSON.stringify({
        summary: "요약", body: ["본문이에요."], unconfirmed: [], perspectives: [], concerns: [], related_refs: [],
        question: "어떤 관리 방식이 필요할까요?",
        thought_start: { question: "무엇이 궁금한가요?", issues: ["하나", "둘", "셋", "넷"] },
        facts: ["사실이에요."],
        impacts: [{ situation: "정부", change: "달라질 수 있어요.", worry: "걱정돼요.", unknown: "몰라요." }],
        applies_to: "영향을 받을 수 있어요.",
      }) } }],
    })));

    const result = await refreshFrozenBriefings(config(), 1795200000, [issueId]);

    expect(result.rows).toEqual([{ issue_id: issueId, outcome: "skipped", cost_micros: 2_000, reason: "validator:facts" }]);
    const row = await env.DB.prepare("SELECT briefing_data FROM issue_generation_issues WHERE issue_id=?").bind(issueId)
      .first<{ briefing_data: string }>();
    expect(row!.briefing_data).toBe(oldBriefing);
  });
});
