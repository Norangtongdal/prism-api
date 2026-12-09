export type ThoughtFlowAnswer = { kind: "choice" | "custom"; value: string; clue?: number };
export type ThoughtStepAnswer = { keywords: string[]; text: string; clue?: string | null };
export type ThoughtFlowAnswers = {
  step1: ThoughtFlowAnswer;
  step2: ThoughtStepAnswer;
  step3: ThoughtStepAnswer;
};
export type ThoughtFlowData = { answers: ThoughtFlowAnswers; draft: string };
export type ThoughtNextRequest = {
  issue_id: number;
  step: 2 | 3;
  answers: { step1: ThoughtFlowAnswer; step2?: ThoughtStepAnswer };
};
export type ThoughtNextOutput = { question: string; keywords: [string, string, string]; clues: [string, string, string]; description?: string; clue_description?: string };

export const THOUGHT_STEP1_UNSURE = "아직 잘 모르겠어요";
export const THOUGHT_UNSURE = "아직 모르겠어요";
const MAX_CHOICE_CHARS = 32;
const MAX_CUSTOM_CHARS = 80;
const MAX_ANSWER_CHARS = 500;
const MAX_DRAFT_CHARS = 1000;
const MAX_CLUE_CHARS = 64;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: string): boolean {
  return Object.keys(value).sort().join(",") === expected;
}

function boundedText(value: unknown, max: number, allowEmpty = false): value is string {
  return typeof value === "string" && Array.from(value.trim()).length <= max && (allowEmpty || value.trim().length > 0);
}

function validStep1(value: unknown, allowedIssues: readonly string[] | null): value is ThoughtFlowAnswer {
  if (!object(value) || (Object.keys(value).sort().join(",") !== "clue,kind,value" && !exactKeys(value, "kind,value"))
    || !boundedText(value.value, MAX_CUSTOM_CHARS)) return false;
  if (value.kind === "custom") return Object.hasOwn(value, "clue") ? false : true;
  if (value.kind !== "choice" || !boundedText(value.value, MAX_CHOICE_CHARS)) return false;
  if (Object.hasOwn(value, "clue")) {
    // Only the "아직 잘 모르겠어요" branch offers routing clues.
    if (!(value.value === THOUGHT_STEP1_UNSURE || value.value === THOUGHT_UNSURE)) return false;
    if (!Number.isSafeInteger(value.clue) || Number(value.clue) < 0 || Number(value.clue) > 2) return false;
  }
  return value.value === THOUGHT_STEP1_UNSURE || value.value === THOUGHT_UNSURE
    || allowedIssues === null || allowedIssues.includes(value.value);
}

function normalizeStep1(value: ThoughtFlowAnswer): ThoughtFlowAnswer {
  const base = { kind: value.kind, value: value.value.trim() };
  return Object.hasOwn(value, "clue") ? { ...base, clue: Number(value.clue) } : base;
}

function validStepAnswer(value: unknown, allowClue: boolean): value is ThoughtStepAnswer {
  if (!object(value) || (allowClue
    ? !exactKeys(value, "keywords,text") && !exactKeys(value, "clue,keywords,text")
    : !exactKeys(value, "keywords,text"))) return false;
  if (!Array.isArray(value.keywords) || value.keywords.length > 3
    || !value.keywords.every(item => boundedText(item, MAX_CHOICE_CHARS))
    || new Set(value.keywords).size !== value.keywords.length
    || !boundedText(value.text, MAX_ANSWER_CHARS, true)) return false;
  const unsure = value.keywords.includes(THOUGHT_UNSURE);
  if (unsure && value.keywords.length !== 1) return false;
  if (allowClue && Object.hasOwn(value, "clue")) {
    if (value.clue !== null && !boundedText(value.clue, MAX_CLUE_CHARS)) return false;
    if (value.clue !== null && !unsure) return false;
  } else if (Object.hasOwn(value, "clue")) {
    return false;
  }
  return true;
}

function normalizeStepAnswer(value: ThoughtStepAnswer): ThoughtStepAnswer {
  return {
    keywords: value.keywords.map(item => item.trim()),
    text: value.text.trim(),
    ...(Object.hasOwn(value, "clue") ? { clue: value.clue?.trim() ?? null } : {}),
  };
}

export function validateThoughtNextRequest(value: unknown): ThoughtNextRequest | null {
  if (!object(value) || !exactKeys(value, "answers,issue_id,step")
    || !Number.isSafeInteger(value.issue_id) || Number(value.issue_id) <= 0
    || (value.step !== 2 && value.step !== 3) || !object(value.answers)) return null;
  const answers = value.answers;
  if (value.step === 2) {
    if (!exactKeys(answers, "step1") || !validStep1(answers.step1, null)) return null;
    return { issue_id: Number(value.issue_id), step: 2, answers: { step1: normalizeStep1(answers.step1) } };
  }
  if (!exactKeys(answers, "step1,step2") || !validStep1(answers.step1, null)
    || !validStepAnswer(answers.step2, true)
    || (!answers.step2.keywords.length && !answers.step2.text.trim() && !answers.step2.clue)) return null;
  return {
    issue_id: Number(value.issue_id),
    step: 3,
    answers: {
      step1: normalizeStep1(answers.step1),
      step2: normalizeStepAnswer(answers.step2),
    },
  };
}

export function validateThoughtNextOutput(value: unknown): ThoughtNextOutput | null {
  if (!object(value) || !exactKeys(value, "clues,keywords,question")
    || !boundedText(value.question, 200)
    || !value.question.trim().endsWith("요?")
    || (value.question.match(/\?/gu) ?? []).length !== 1
    || !Array.isArray(value.keywords) || value.keywords.length !== 3
    || !value.keywords.every(item => boundedText(item, MAX_CHOICE_CHARS))
    || new Set(value.keywords).size !== 3
    || !Array.isArray(value.clues) || value.clues.length !== 3
    || !value.clues.every(item => boundedText(item, MAX_CLUE_CHARS))
    || new Set(value.clues).size !== 3) return null;
  return {
    question: value.question.trim(),
    keywords: value.keywords.map(item => item.trim()) as ThoughtNextOutput["keywords"],
    clues: value.clues.map(item => item.trim()) as ThoughtNextOutput["clues"],
  };
}

/** The draft only has to be the user's own short prose: the demo's five forms
 *  mix 해요체 and 습니다체 and may open with a keyword, so the old
 *  "저는 … 니다" rule is no longer applied. */
export function validateThoughtDraftOutput(value: unknown): string | null {
  if (!object(value) || !exactKeys(value, "draft") || !boundedText(value.draft, MAX_DRAFT_CHARS)) return null;
  return value.draft.trim();
}

export function validateThoughtFlowData(value: unknown, allowedIssues: readonly string[] | null): ThoughtFlowData | null {
  if (!object(value) || !exactKeys(value, "answers,draft") || !object(value.answers)
    || !exactKeys(value.answers, "step1,step2,step3")
    || !validStep1(value.answers.step1, allowedIssues)
    || !validStepAnswer(value.answers.step2, true)
    || !validStepAnswer(value.answers.step3, true)
    || !boundedText(value.draft, MAX_DRAFT_CHARS)) return null;
  const step2 = normalizeStepAnswer(value.answers.step2);
  const step3 = normalizeStepAnswer(value.answers.step3);
  if (!step2.keywords.length && !step2.text && !step2.clue) return null;
  if (!step3.keywords.length && !step3.text) return null;
  return {
    answers: {
      step1: normalizeStep1(value.answers.step1),
      step2,
      step3,
    },
    draft: value.draft.trim(),
  };
}

export function parseThoughtFlowData(value: string | null): ThoughtFlowData | null {
  if (!value || value.length > 16_384) return null;
  try {
    const raw: unknown = JSON.parse(value);
    return object(raw) && object(raw.answers) && object(raw.answers.step1)
      ? validateThoughtFlowData(raw, null)
      : null;
  } catch {
    return null;
  }
}

export function fallbackThoughtNext(step: 2 | 3): ThoughtNextOutput {
  return step === 2
    ? {
      question: "선택한 쟁점에서 무엇을 더 생각해 보고 싶나요?",
      keywords: ["중요한 영향", "기대되는 점", "걱정되는 점"],
      clues: ["관련 기술 살펴보기", "현재 기준 알아보기", "다른 사례 찾아보기"],
    }
    : {
      // Distinct from the step-2 defaults so step 3 never repeats them.
      question: "그 점을 판단하려면 무엇이 더 필요할까요?",
      keywords: ["판단할 기준", "확인하고 싶은 자료", "더 들어볼 목소리"],
      clues: ["실제 사례와 통계", "당사자들의 이야기", "다른 나라의 사례"],
    };
}

export function fallbackThoughtDraft(answers: ThoughtFlowAnswers): string {
  const values = [
    answers.step1.value,
    ...answers.step2.keywords.filter(item => item !== THOUGHT_UNSURE),
    answers.step2.clue ?? "",
    answers.step2.text,
    ...answers.step3.keywords.filter(item => item !== THOUGHT_UNSURE),
    answers.step3.clue ?? "",
    answers.step3.text,
  ].map(item => item.trim()).filter(Boolean);
  const joined = values.join(" ");
  return Array.from(joined).slice(0, MAX_DRAFT_CHARS).join("");
}

export type ThoughtDraftRequest = { answers: ThoughtFlowAnswers; issue_id?: number; issue_title?: string; lines?: { q: string; a: string }[]; form?: number };

export function validateThoughtDraftRequest(value: unknown): ThoughtDraftRequest | null {
  if (!object(value) || Object.keys(value).some(k => !["answers", "issue_id", "issue_title", "lines", "form"].includes(k)) || !object(value.answers)
    || !exactKeys(value.answers, "step1,step2,step3")
    || !validStep1(value.answers.step1, null)
    || !validStepAnswer(value.answers.step2, true)
    || !validStepAnswer(value.answers.step3, true)) return null;
  const thought = validateThoughtFlowData({ answers: value.answers, draft: "임시 초안이에요." }, null);
  if (!thought) return null;
  const request: ThoughtDraftRequest = { answers: thought.answers };
  if (value.form !== undefined) {
    if (value.form !== 1 && value.form !== 2 && value.form !== 3 && value.form !== 4 && value.form !== 5) return null;
    request.form = value.form;
  }
  if (value.issue_id !== undefined) {
    if (typeof value.issue_id !== "number" || !Number.isSafeInteger(value.issue_id) || value.issue_id <= 0) return null;
    request.issue_id = value.issue_id;
  }
  if (value.issue_title !== undefined) {
    if (!boundedText(value.issue_title, 400)) return null;
    request.issue_title = value.issue_title.trim();
  }
  if (value.lines !== undefined) {
    if (!Array.isArray(value.lines) || !value.lines.length || value.lines.length > 4) return null;
    request.lines = [];
    for (const line of value.lines) {
      if (!object(line) || !exactKeys(line, "a,q") || !boundedText(line.q, 200) || !boundedText(line.a, 800)) return null;
      request.lines.push({ q: line.q.trim(), a: line.a.trim() });
    }
  }
  return request;
}
