/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import { handle } from "../src/entry/router";
import { authoredNext, thoughtNextQualityIssue, validateAuthoredFlow, type AuthoredThoughtFlow } from "../src/core/thought-authored";
import type { ThoughtNextRequest } from "../src/core/thought-flow";
import flowFixture from "./fixtures/authored-thought-flow.json";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

const adminToken = "test-admin-token-with-sufficient-entropy";
const flow = flowFixture as unknown as AuthoredThoughtFlow;

async function call(path: string, init: RequestInit = {}, bearer: string | null = null): Promise<Response> {
  const headers = new Headers(init.headers);
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
  return handle(new Request(`https://api.example.org${path}`, { ...init, headers }), {
    ...env, ADMIN_TOKEN: adminToken, PASSWORD_HASH_LIMITER: { limit: async () => ({ success: true }) },
  } as Env);
}

const teamIssue = (thought_flow: unknown) => ({
  category: "교육",
  title: "AI 부정행위와 시험의 신뢰",
  summary: "시험 중 AI 부정행위가 드러났어요.",
  body: "세무사 시험 수석 합격자가 부정행위를 자백했어요.",
  image_url: null,
  image_attribution: null,
  thought_chips: { important: [], opposing_concerns: [] },
  thought_flow,
  sources: [{
    provider: "테스트", title: "부정행위 기사", published_at: "2026-11-23T09:00:00Z",
    url: `https://source.example.org/${crypto.randomUUID()}`, attribution: "테스트",
  }],
  status: "published",
});

const request = (step: 2 | 3, step1: ThoughtNextRequest["answers"]["step1"], step2?: ThoughtNextRequest["answers"]["step2"]): ThoughtNextRequest =>
  ({ issue_id: 1, step, answers: step2 ? { step1, step2 } : { step1 } } as ThoughtNextRequest);

beforeAll(() => initializeSchema(env.DB));

describe("authored thought flow", () => {
  it("accepts the booth flow and rejects a flow with a missing branch", () => {
    expect(validateAuthoredFlow(flowFixture)).not.toBeNull();
    const broken = structuredClone(flowFixture) as Record<string, any>;
    delete broken.step2["아직 잘 모르겠어요"];
    expect(validateAuthoredFlow(broken)).toBeNull();
    const reserved = structuredClone(flowFixture) as Record<string, any>;
    reserved.issues[0] = "아직 모르겠어요";
    expect(validateAuthoredFlow(reserved)).toBeNull();
  });

  it("routes step 2 by the step-1 choice and free text to the unsure branch", () => {
    const supervision = authoredNext(flow, request(2, { kind: "choice", value: "기존 감독으로 부정행위를 막지 못한 점" }));
    expect(supervision.question).toBe("비슷한 부정행위를 줄이기 위해, 어떤 대응을 먼저 검토하면 좋을까요?");
    expect(supervision.clues).toEqual(["방법별 적발 효과", "운영 비용과 인력", "응시자가 겪는 불편"]);
    const custom = authoredNext(flow, request(2, { kind: "custom", value: "감독관이 너무 적어요" }));
    expect(custom.question).toBe("어떤 내용을 조금 더 살펴보고 싶나요?");
  });

  it("routes step 3 by keyword, by clue under unsure, and by text alone", () => {
    const step1 = { kind: "choice" as const, value: "기존 감독으로 부정행위를 막지 못한 점" };
    const byKeyword = authoredNext(flow, request(3, step1, { keywords: ["시험 중 감독 강화"], text: "", clue: null }));
    expect(byKeyword.keywords).toEqual(["실제 적발 효과", "촬영 범위와 영상 관리", "응시자의 집중에 미칠 영향"]);
    expect(byKeyword.clues).toEqual(flow.step3_clues);
    const byClue = authoredNext(flow, request(3, step1, { keywords: ["아직 모르겠어요"], text: "", clue: "운영 비용과 인력" }));
    expect(byClue.question).toBe("운영 비용과 인력을 따질 때, 무엇을 중요하게 봐야 할까요?");
    const byText = authoredNext(flow, request(3, step1, { keywords: [], text: "잘 모르겠어요", clue: null }));
    expect(byText.question).toBe("어떤 정보를 알면 대응 방식을 비교하기 쉬울까요?");
  });
});

describe("AI step quality rules", () => {
  const prior = request(3, { kind: "choice", value: "시험의 공정성" }, { keywords: ["평가 기준"], text: "", clue: null });
  const good = { question: "어떤 방식으로 확인하면 좋을까요?", keywords: ["답안 설명", "과제 평가", "구술 확인"], clues: ["실제 사례", "다른 나라 제도", "비용"] } as const;

  it("passes a natural, non-repeating step", () => {
    expect(thoughtNextQualityIssue({ ...good, keywords: [...good.keywords], clues: [...good.clues] } as never, prior)).toBeNull();
  });

  it.each([
    [{ question: "무엇을 살펴봐야 해요?" }, "question_ending"],
    [{ question: `${"가".repeat(60)}까요?` }, "question_length"],
    [{ question: "역시 공정성이 먼저일까요?" }, "leading_word"],
    [{ keywords: ["아직 모르겠어요", "과제 평가", "구술 확인"] }, "reserved_label"],
    [{ keywords: ["평가 기준 강화", "과제 평가", "구술 확인"] }, "repeats_prior"],
    [{ keywords: ["과제", "과제 평가", "구술 확인"] }, "keyword_overlap"],
  ])("rejects %o as %s", (patch, reason) => {
    expect(thoughtNextQualityIssue({ ...good, ...patch } as never, prior)).toBe(reason);
  });
});

describe("authored flow through the API", () => {
  it("stores the flow, overrides step 1 publicly, and serves steps without AI", async () => {
    expect((await call("/admin/api/issues", { method: "POST", body: JSON.stringify(teamIssue({ question: "질문?" })) }, adminToken)).status).toBe(400);
    const created = await call("/admin/api/issues", { method: "POST", body: JSON.stringify(teamIssue(flowFixture)) }, adminToken);
    expect(created.status).toBe(201);
    const item = (await created.json() as { item: { id: number; thought_flow: AuthoredThoughtFlow | null } }).item;
    expect(item.thought_flow?.issues).toEqual(flow.issues);

    const detail = await (await call(`/v1/issues/${item.id}`)).json() as { briefing: { thought_start: { question: string; issues: string[] } } };
    expect(detail.briefing.thought_start).toEqual({ question: flow.question, issues: flow.issues });

    const device = `authored-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const session = await call("/v1/auth/anonymous", { method: "POST", body: JSON.stringify({ device_id: device, nickname: `흐${device.slice(-5)}` }) });
    const userToken = (await session.json() as { token: string }).token;
    const next = await call("/v1/ai/thought-next", {
      method: "POST",
      body: JSON.stringify({ issue_id: item.id, step: 2, answers: { step1: { kind: "choice", value: flow.issues[1] } } }),
    }, userToken);
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({ step: 2, source: "authored", fallback: false, question: "비슷한 부정행위를 줄이기 위해, 어떤 대응을 먼저 검토하면 좋을까요?" });
    const wrongChoice = await call("/v1/ai/thought-next", {
      method: "POST",
      body: JSON.stringify({ issue_id: item.id, step: 2, answers: { step1: { kind: "choice", value: "다른 쟁점" } } }),
    }, userToken);
    expect(wrongChoice.status).toBe(400);

    // An older admin client omits the field: the stored flow is kept.
    const { thought_flow: _omitted, ...withoutFlow } = teamIssue(null);
    const kept = await call(`/admin/api/issues/${item.id}`, { method: "PUT", body: JSON.stringify({ ...withoutFlow, title: "제목만 고침" }) }, adminToken);
    expect(kept.status).toBe(200);
    const keptDetail = await (await call(`/v1/issues/${item.id}`)).json() as { title: string; briefing: { thought_start: { issues: string[] } | null } };
    expect(keptDetail.title).toBe("제목만 고침");
    expect(keptDetail.briefing.thought_start?.issues).toEqual(flow.issues);

    // Clearing the flow (explicit null) returns the issue to AI-generated steps.
    const cleared = await call(`/admin/api/issues/${item.id}`, { method: "PUT", body: JSON.stringify({ ...teamIssue(null), sources: teamIssue(null).sources }) }, adminToken);
    expect(cleared.status).toBe(200);
    const after = await (await call(`/v1/issues/${item.id}`)).json() as { briefing: { thought_start: unknown } };
    expect(after.briefing.thought_start).toBeNull();
  });
});

describe("own-words helpers", () => {
  it("accepts a question with hint words and rejects sentence hints", async () => {
    const { validateThoughtWhyOutput, polishKeepsUserWords } = await import("../src/core/thought-authored");
    expect(validateThoughtWhyOutput({ question: "왜 그 점이 먼저라고 생각했나요?", hints: ["내 경험", "주변 사람", "공정함"] })).not.toBeNull();
    expect(validateThoughtWhyOutput({ question: "왜 그렇게 생각했나요?", hints: ["경험이 있어요", "주변 사람", "공정함"] })).toBeNull();
    expect(validateThoughtWhyOutput({ question: "왜 그렇게 생각해야 해요?", hints: ["경험", "주변 사람", "공정함"] })).toBeNull();
    expect(validateThoughtWhyOutput({ question: "왜 그렇게 생각했나요?", hints: ["경험", "경험", "공정함"] })).toBeNull();
    expect(polishKeepsUserWords("감독관 이 너무 적어서 걱정 돼요", "감독관이 너무 적어서 걱정돼요.")).toBe(true);
    expect(polishKeepsUserWords("감독이 부족해요", "시험 제도 전반을 바꾸고 처벌도 강화해야 한다고 생각해요. 해외 사례도 참고해야 해요.")).toBe(false);
    // Spacing-only fixes (띄어쓰기) keep the user's words.
    expect(polishKeepsUserWords("학생들이 공부를안하고 AI만쓰면 실력이안늘어요", "학생들이 공부를 안 하고 AI만 쓰면 실력이 안 늘어요.")).toBe(true);
    expect(polishKeepsUserWords("시험감독을강화하는게맞다고생각해요 왜냐면부정행위가많아서요", "시험 감독을 강화하는 게 맞다고 생각해요. 왜냐면 부정행위가 많아서요.")).toBe(true);
  });

  it("serves the fallback prompt and keeps text unchanged without a provider", async () => {
    const device = `own-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const session = await call("/v1/auth/anonymous", { method: "POST", body: JSON.stringify({ device_id: device, nickname: `말${device.slice(-5)}` }) });
    const userToken = (await session.json() as { token: string }).token;
    const answers = {
      step1: { kind: "choice", value: "시험의 공정성" },
      step2: { keywords: ["평가 기준"], text: "", clue: null },
      step3: { keywords: ["설명 능력"], text: "" },
    };
    const why = await call("/v1/ai/thought-why", { method: "POST", body: JSON.stringify({ answers }) }, userToken);
    expect(why.status).toBe(200);
    expect(await why.json()).toEqual({ question: "왜 그렇게 생각하게 됐나요?", hints: ["내 경험", "걱정되는 점", "기대하는 점"], fallback: true });
    const polish = await call("/v1/ai/thought-polish", { method: "POST", body: JSON.stringify({ text: " 감독이 부족해요 " }) }, userToken);
    expect(await polish.json()).toEqual({ text: "감독이 부족해요", changed: false, fallback: true });
    expect((await call("/v1/ai/thought-polish", { method: "POST", body: JSON.stringify({ text: "" }) }, userToken)).status).toBe(400);
    expect((await call("/v1/ai/thought-why", { method: "POST", body: JSON.stringify({ answers }) })).status).toBe(401);
  });
});
