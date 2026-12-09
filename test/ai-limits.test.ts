import { afterEach, describe, expect, it, vi } from "vitest";
import { BRIEFING_LIMITS } from "../src/core/briefing";
import { OPINION_MAP_LIMITS } from "../src/core/opinion-map";
import { generateCommentAI, generateIssueBriefingAI, generateOpinionMapAI, generateSummary, maxTokensFor, type AIRequestKind } from "../src/adapters/openrouter";
import type { Env } from "../src/types";

const config = { OPENROUTER_API_KEY: "test-key", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "", DB: {} as D1Database } as Env;

// Captures the request body the adapter sends. The provider answers 400 so each call returns immediately.
async function capture(run: () => Promise<unknown>): Promise<any> {
  let body: any;
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response("{}", { status: 400 });
  }));
  await run();
  return body;
}

afterEach(() => vi.unstubAllGlobals());

// The JSON schema is the limit the model is told about; the validators are the limit that is enforced.
// A schema looser than its validator makes the model produce output that is rejected after being billed.
describe("JSON schema limits never exceed the validator limits", () => {
  it("issue_briefing", async () => {
    const body = await capture(() => generateIssueBriefingAI(config, "{}", [1], [], 20_000));
    const schema = body.response_format.json_schema.schema.properties;
    const perspective = schema.perspectives.items.properties;
    expect(schema.summary.maxLength).toBe(BRIEFING_LIMITS.summary);
    expect(schema.body.items.maxLength).toBe(BRIEFING_LIMITS.body);
    expect(schema.unconfirmed.items.maxLength).toBe(BRIEFING_LIMITS.unconfirmed);
    expect(schema.concerns.items.maxLength).toBe(BRIEFING_LIMITS.concern);
    expect(perspective.name.maxLength).toBe(BRIEFING_LIMITS.name);
    expect(perspective.keyword.maxLength).toBe(BRIEFING_LIMITS.keyword);
    expect(perspective.claim.maxLength).toBe(BRIEFING_LIMITS.claim);
    expect(perspective.evidence.maxLength).toBe(BRIEFING_LIMITS.evidence);
    expect(perspective.alternative.anyOf[0].maxLength).toBe(BRIEFING_LIMITS.alternative);
    const impact = schema.impacts.items.properties;
    expect(schema.question.maxLength).toBe(BRIEFING_LIMITS.question);
    expect(schema.facts.items.maxLength).toBe(BRIEFING_LIMITS.fact);
    expect(schema.fact_titles.items.maxLength).toBe(BRIEFING_LIMITS.factTitle);
    expect(schema.related_reasons.items.maxLength).toBe(BRIEFING_LIMITS.relatedReason);
    expect(impact.situation.maxLength).toBe(BRIEFING_LIMITS.impactSituation);
    for (const key of ["change", "worry", "unknown"]) expect(impact[key].maxLength).toBe(BRIEFING_LIMITS.impactSentence);
    expect(schema.thought_start.properties.question.maxLength).toBe(BRIEFING_LIMITS.thoughtStartQuestion);
    expect(schema.thought_start.properties.issues.items.maxLength).toBe(BRIEFING_LIMITS.thoughtStartIssue);
    // The briefing validator only accepts 해요체 sentences ("...요."), so the prompt must ask for it.
    expect(body.messages[0].content).toContain("해요체");
    expect(body.messages[0].content).toContain("not 다체 or 합니다체");
  });

  it("opinion_map", async () => {
    const body = await capture(() => generateOpinionMapAI(config, "{}", [1], 20_000));
    const schema = body.response_format.json_schema.schema.properties;
    const group = schema.groups.items.properties;
    const pair = schema.intersections.items.properties;
    expect(group.name).toMatchObject({ minLength: OPINION_MAP_LIMITS.nameMin, maxLength: OPINION_MAP_LIMITS.nameMax });
    expect(group.core_claim.maxLength).toBe(OPINION_MAP_LIMITS.coreClaim);
    expect(group.reasons.items.maxLength).toBe(OPINION_MAP_LIMITS.reason);
    expect(pair.common_points.items.maxLength).toBe(OPINION_MAP_LIMITS.commonPoint);
    expect(pair.divergence.maxLength).toBe(OPINION_MAP_LIMITS.divergence);
  });

  it("comment_questions bounds each question at 120 characters", async () => {
    const body = await capture(() => generateCommentAI(config, "경제: 제목", "comment_questions", 20_000));
    expect(body.response_format.json_schema.schema.properties.questions.items.maxLength).toBe(120);
  });
});

// A truncated reply is invalid JSON, so a cap below the schema's maximum output fails the whole call.
describe("output token caps", () => {
  it("are sent as max_tokens", async () => {
    expect((await capture(() => generateCommentAI(config, "x", "comment_questions", 20_000))).max_tokens).toBe(maxTokensFor("comment_questions"));
    expect((await capture(() => generateSummary(config, "x", "issue", 20_000))).max_tokens).toBe(maxTokensFor("issue"));
  });

  it("leave room for the longest allowed output (~1.5 tokens per Korean character)", () => {
    const longestChars: Partial<Record<AIRequestKind, number>> = {
      comment_check: 1000 + 40,          // echoes a comment of up to 1,000 characters
      comment_rewrite: 1000 + 40,
      comment_questions: 3 * 120 + 3 * 12 + 6 * (12 + 120) + 120, // schema maximum plus JSON punctuation
      comment_draft: 1000 + 40,          // validator ceiling; the prompt asks for 2-3 sentences
      thought_draft: 220 + 40,
    };
    for (const [kind, chars] of Object.entries(longestChars) as [AIRequestKind, number][]) {
      // comment_draft is allowed to be shorter in practice, so it is checked against 1/2 of its ceiling.
      const needed = kind === "comment_draft" ? Math.ceil(chars * 0.75) : Math.ceil(chars * 1.5);
      expect(maxTokensFor(kind), kind).toBeGreaterThanOrEqual(needed);
    }
    expect(maxTokensFor("issue_change_note")).toBeGreaterThanOrEqual(256); // 120 characters at most
  });
});
