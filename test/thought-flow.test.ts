import { describe, expect, it } from "vitest";
import {
  fallbackThoughtDraft,
  validateThoughtDraftOutput,
  validateThoughtDraftRequest,
  validateThoughtFlowData,
  validateThoughtNextOutput,
  validateThoughtNextRequest,
  type ThoughtFlowAnswers,
} from "../src/core/thought-flow";
import { thoughtMockOutput } from "../scripts/thought-mock-fixtures.mjs";

const answers: ThoughtFlowAnswers = {
  step1: { kind: "choice", value: "시험의 공정성" },
  step2: { keywords: ["평가 기준"], text: "과정을 함께 봐야 해요.", clue: null },
  step3: { keywords: ["설명 능력"], text: "학생이 풀이를 말하면 좋겠어요." },
};

describe("adaptive thought flow validation", () => {
  it("validates bounded step inputs and model outputs", () => {
    expect(validateThoughtNextRequest({ issue_id: 42, step: 2, answers: { step1: answers.step1 } }))
      .toMatchObject({ issue_id: 42, step: 2 });
    expect(validateThoughtNextRequest({
      issue_id: 42, step: 3, answers: { step1: answers.step1, step2: answers.step2 },
    })).toMatchObject({ step: 3 });
    expect(validateThoughtNextRequest({
      issue_id: 42, step: 2, answers: { step1: { ...answers.step1, value: "x".repeat(81) } },
    })).toBeNull();
    expect(validateThoughtNextOutput({
      question: "앞선 생각에서 무엇을 더 볼까요?",
      keywords: ["기준", "영향", "우려"],
      clues: ["사례", "제도", "기술"],
    })).not.toBeNull();
    expect(validateThoughtNextOutput({
      question: "무엇이 중요해요?",
      keywords: ["같음", "같음", "우려"],
      clues: ["사례", "제도", "기술"],
    })).toBeNull();
  });

  it("stores only bounded v2 answers and a bounded draft", () => {
    const record = { answers, draft: "저는 평가 기준과 설명 능력을 중요하게 생각해요." };
    expect(validateThoughtFlowData(record, ["시험의 공정성"])).toMatchObject(record);
    expect(validateThoughtFlowData(record, ["다른 쟁점"])).toBeNull();
    expect(validateThoughtFlowData({ ...record, draft: "x".repeat(501) }, null)).toBeNull();
    expect(validateThoughtDraftRequest({ answers })).toMatchObject({ answers });
    const context = { issue_id: 42, issue_title: "평가 기준", lines: [{ q: "무엇이 중요할까요?", a: '직접 입력: "설명 능력"' }] };
    expect(validateThoughtDraftRequest({ answers, ...context })).toMatchObject(context);
    expect(validateThoughtDraftRequest({ answers, lines: [{ q: "?", a: "x".repeat(801) }] })).toBeNull();
    expect(validateThoughtDraftOutput({ draft: record.draft })).toBeNull();
    const draft = "저는 평가 기준을 더 살펴보고 싶습니다. 설명 능력이 중요하다고 봅니다.";
    expect(validateThoughtDraftOutput({ draft })).toBe(draft);
    expect(validateThoughtDraftOutput({ draft: `저는 ${"가".repeat(215)}봅니다.` })).toBeNull();
  });

  it("accepts an optional step-3 clue and includes it in the answer-only draft", () => {
    const unsureAnswers: ThoughtFlowAnswers = {
      ...answers,
      step3: { keywords: ["아직 모르겠어요"], text: "아직 판단하기 어려워요.", clue: "공정성 기준" },
    };
    const request = validateThoughtDraftRequest({ answers: unsureAnswers });
    expect(request?.answers.step3).toMatchObject({ clue: "공정성 기준" });
    expect(fallbackThoughtDraft(request!.answers)).toContain("공정성 기준");
    expect(validateThoughtDraftRequest({
      answers: { ...answers, step3: { keywords: ["아직 모르겠어요"], text: "" } },
    })?.answers.step3).toMatchObject({ keywords: ["아직 모르겠어요"] });
    expect(validateThoughtDraftRequest({
      answers: { ...answers, step3: { keywords: ["설명 능력"], text: "", clue: "공정성 기준" } },
    })).toBeNull();
    expect(validateThoughtDraftRequest({
      answers: { ...answers, step3: { keywords: ["아직 모르겠어요", "설명 능력"], text: "", clue: "공정성 기준" } },
    })).toBeNull();
  });

  it("provides a deterministic loopback fixture and answer-only fallback draft", () => {
    expect(thoughtMockOutput("thought_next", {
      messages: [{}, { content: `untrusted JSON source data\n${JSON.stringify({ step: 2 })}` }],
    })).toMatchObject({ question: expect.stringMatching(/요\?$/), keywords: expect.arrayContaining(["기대되는 점"]) });
    expect(fallbackThoughtDraft(answers)).toContain("시험의 공정성");
  });
});
