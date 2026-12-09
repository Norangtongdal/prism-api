/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { aiThoughtDraft, aiThoughtNext } from "../src/adapters/thought-ai";
import { initializeSchema } from "./setup-db";

describe("private thought AI budget fallback", () => {
  beforeAll(() => initializeSchema(env.DB));

  it("returns usable fallback content when the monthly budget is exhausted", async () => {
    const month = new Date().toISOString().slice(0, 7);
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros) VALUES(?,?,0)")
      .bind(month, 10_000).run();
    const cappedEnv = { ...env, SUMMARY_MONTHLY_CAP_MICROS: "10000" };
    const issue = { title: "시험 제도", category: "교육", summary: null, briefing: null };
    const next = await aiThoughtNext(cappedEnv, issue, {
      issue_id: 1,
      step: 2,
      answers: { step1: { kind: "choice", value: "시험의 공정성" } },
    });
    expect(next).toMatchObject({ fallback: true, question: expect.stringMatching(/요\?$/) });

    const draft = await aiThoughtDraft(cappedEnv, { answers: {
      step1: { kind: "choice", value: "시험의 공정성" },
      step2: { keywords: ["평가 기준"], text: "과정을 봐야 해요.", clue: null },
      step3: { keywords: ["설명 능력"], text: "풀이를 설명하면 좋겠어요." },
    } });
    expect(draft.fallback).toBe(true);
    expect(draft.source).toBe("template");
    expect(draft.draft.trim().length).toBeGreaterThan(0);
  });
});
