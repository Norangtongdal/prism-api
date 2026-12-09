// Team-authored 내 생각 정리 flows (DEC-261202-authored-thought-flow) and the
// quality rules for AI-generated steps. An authored flow is served as is by
// /v1/ai/thought-next; AI is used only for issues without one.
import { THOUGHT_STEP1_UNSURE, THOUGHT_UNSURE, type ThoughtNextOutput, type ThoughtNextRequest } from "./thought-flow";

export type AuthoredStep3 = { question: string; keywords: [string, string, string] };
export type AuthoredStep2 = {
  question: string;
  keywords: [string, string, string];
  clues: [string, string, string];
  /** Optional per-clue context lines, in the same order as `clues`. */
  clue_descs?: [string, string, string];
  /** Step 3 for each keyword, each clue and "아직 모르겠어요". */
  next: Record<string, AuthoredStep3>;
};
/** Step-1 "아직 잘 모르겠어요" clue: `issue` routes to one of `issues`, and
 *  `desc` is shown in the step 2/3 context box. */
export type AuthoredStep1Clue = { label: string; issue: string; desc?: string };
export type AuthoredThoughtFlow = {
  question: string;
  issues: [string, string, string, string];
  step1_clues?: AuthoredStep1Clue[];
  /** Step 2 for each step-1 issue and "아직 잘 모르겠어요" (also used for free text). */
  step2: Record<string, AuthoredStep2>;
  /** Clues offered with step 3's "아직 모르겠어요". */
  step3_clues: [string, string, string];
};

const MAX_QUESTION = 120;
const MAX_LABEL = 32;
const MAX_CLUE = 64;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && Array.from(value.trim()).length <= max;
}

function triple(value: unknown, max: number): value is [string, string, string] {
  return Array.isArray(value) && value.length === 3 && value.every(item => text(item, max))
    && new Set(value.map(item => (item as string).trim())).size === 3
    && value.every(item => ![THOUGHT_UNSURE, THOUGHT_STEP1_UNSURE].includes((item as string).trim()));
}

function question(value: unknown): value is string {
  return text(value, MAX_QUESTION) && value.trim().endsWith("?");
}

function step3(value: unknown): AuthoredStep3 | null {
  if (!object(value) || Object.keys(value).sort().join(",") !== "keywords,question") return null;
  if (!question(value.question) || !triple(value.keywords, MAX_LABEL)) return null;
  return { question: value.question.trim(), keywords: value.keywords.map(item => item.trim()) as AuthoredStep3["keywords"] };
}

function step2(value: unknown): AuthoredStep2 | null {
  if (!object(value)) return null;
  const keys = Object.keys(value).sort().join(",");
  if (keys !== "clues,keywords,next,question" && keys !== "clue_descs,clues,keywords,next,question") return null;
  if (!question(value.question) || !triple(value.keywords, MAX_LABEL) || !triple(value.clues, MAX_CLUE) || !object(value.next)) return null;
  if (keys.startsWith("clue_descs") && (!Array.isArray(value.clue_descs) || value.clue_descs.length !== 3
    || !value.clue_descs.every(item => text(item, 160)))) return null;
  const keywords = value.keywords.map(item => item.trim()) as AuthoredStep2["keywords"];
  const clues = value.clues.map(item => item.trim()) as AuthoredStep2["clues"];
  const clueDescs = Array.isArray(value.clue_descs)
    ? value.clue_descs.map(item => (item as string).trim()) as [string, string, string]
    : undefined;
  const required = [...keywords, ...clues, THOUGHT_UNSURE];
  const next: Record<string, AuthoredStep3> = {};
  for (const [key, raw] of Object.entries(value.next)) {
    if (!required.includes(key.trim())) return null;
    const parsed = step3(raw);
    if (!parsed) return null;
    next[key.trim()] = parsed;
  }
  if (!required.every(key => next[key])) return null;
  return { question: value.question.trim(), keywords, clues, next, ...(clueDescs ? { clue_descs: clueDescs } : {}) };
}

/** A complete authored flow, or null. Every branch must lead to a step 3. */
export function validateAuthoredFlow(value: unknown): AuthoredThoughtFlow | null {
  if (!object(value)) return null;
  const keys = Object.keys(value).sort().join(",");
  if (keys !== "issues,question,step2,step3_clues" && keys !== "issues,question,step1_clues,step2,step3_clues") return null;
  if (!question(value.question) || !Array.isArray(value.issues) || value.issues.length !== 4
    || !value.issues.every(item => text(item, MAX_LABEL))
    || new Set(value.issues.map(item => (item as string).trim())).size !== 4
    || value.issues.some(item => [THOUGHT_UNSURE, THOUGHT_STEP1_UNSURE].includes((item as string).trim()))
    || !triple(value.step3_clues, MAX_CLUE) || !object(value.step2)) return null;
  const issues = value.issues.map(item => (item as string).trim()) as AuthoredThoughtFlow["issues"];
  let step1Clues: AuthoredStep1Clue[] | undefined;
  if (keys.includes("step1_clues")) {
    if (!Array.isArray(value.step1_clues) || value.step1_clues.length < 1 || value.step1_clues.length > 6) return null;
    const labels = new Set<string>();
    step1Clues = [];
    for (const raw of value.step1_clues) {
      if (!object(raw) || (Object.keys(raw).sort().join(",") !== "issue,label" && Object.keys(raw).sort().join(",") !== "desc,issue,label")) return null;
      if (!text(raw.label, MAX_CLUE) || !text(raw.issue, MAX_LABEL) || !issues.includes(raw.issue.trim() as never)) return null;
      if (raw.desc !== undefined && !text(raw.desc, 160)) return null;
      const label = raw.label.trim();
      if (labels.has(label)) return null;
      labels.add(label);
      step1Clues.push({ label, issue: raw.issue.trim(), ...(raw.desc !== undefined ? { desc: (raw.desc as string).trim() } : {}) });
    }
  }
  const required = [...issues, THOUGHT_STEP1_UNSURE];
  const steps: Record<string, AuthoredStep2> = {};
  for (const [key, raw] of Object.entries(value.step2)) {
    if (!required.includes(key.trim())) return null;
    const parsed = step2(raw);
    if (!parsed) return null;
    steps[key.trim()] = parsed;
  }
  if (!required.every(key => steps[key])) return null;
  return {
    question: value.question.trim(),
    issues,
    ...(step1Clues ? { step1_clues: step1Clues } : {}),
    step2: steps,
    step3_clues: value.step3_clues.map(item => (item as string).trim()) as AuthoredThoughtFlow["step3_clues"],
  };
}

export function parseAuthoredFlow(raw: string | null): AuthoredThoughtFlow | null {
  if (!raw) return null;
  try { return validateAuthoredFlow(JSON.parse(raw)); } catch { return null; }
}

/** The authored step for a thought-next request. Free text and unsure follow the unsure branch. */
export function authoredNext(flow: AuthoredThoughtFlow, request: ThoughtNextRequest): ThoughtNextOutput {
  const first = request.answers.step1;
  const clue = first.kind === "choice" && Number.isSafeInteger(first.clue) && flow.step1_clues
    ? flow.step1_clues[Number(first.clue)] ?? null : null;
  const key2 = clue ? clue.issue
    : first.kind === "choice" && flow.step2[first.value] ? first.value : THOUGHT_STEP1_UNSURE;
  const s2 = flow.step2[key2];
  const description = clue?.desc;
  if (request.step === 2) return { question: s2.question, keywords: s2.keywords, clues: s2.clues, ...(description ? { description } : {}) };
  const answer = request.answers.step2;
  const unsure = !answer || answer.keywords.includes(THOUGHT_UNSURE) || answer.keywords.length === 0;
  const talked = unsure && answer?.clue && s2.next[answer.clue] ? answer.clue : null;
  const picked = talked ?? (unsure ? THOUGHT_UNSURE
    : (s2.keywords.find(keyword => answer!.keywords.includes(keyword)) ?? THOUGHT_UNSURE));
  const s3 = s2.next[picked];
  const clueDescription = talked && s2.clue_descs ? s2.clue_descs[s2.clues.indexOf(talked)] : undefined;
  return { question: s3.question, keywords: s3.keywords, clues: flow.step3_clues,
    ...(description ? { description } : {}), ...(clueDescription ? { clue_description: clueDescription } : {}) };
}

// ── AI quality rules ─────────────────────────────────────────────

export const AI_QUESTION_MAX = 60;
const NATURAL_ENDING = /(까요|나요|가요)\?$/u;
const LEADING_WORDS = ["당연히", "역시", "분명히", "마땅히", "물론"];

function squash(value: string): string { return value.replace(/\s+/gu, ""); }

function overlaps(a: string, b: string): boolean {
  const x = squash(a);
  const y = squash(b);
  return x.length > 0 && y.length > 0 && (x.includes(y) || y.includes(x));
}

/** The first broken quality rule for an AI step, or null when it passes. */
export function thoughtNextQualityIssue(output: ThoughtNextOutput, request: ThoughtNextRequest): string | null {
  const q = output.question.trim();
  if (Array.from(q).length > AI_QUESTION_MAX) return "question_length";
  if (!NATURAL_ENDING.test(q)) return "question_ending";
  if (LEADING_WORDS.some(word => q.includes(word))) return "leading_word";
  const labels = [...output.keywords, ...output.clues];
  if (labels.some(label => [THOUGHT_UNSURE, THOUGHT_STEP1_UNSURE, "직접 입력"].some(reserved => overlaps(label, reserved)))) return "reserved_label";
  if (labels.some(label => LEADING_WORDS.some(word => label.includes(word)))) return "leading_word";
  for (let i = 0; i < output.keywords.length; i += 1) {
    for (let j = i + 1; j < output.keywords.length; j += 1) {
      if (overlaps(output.keywords[i], output.keywords[j])) return "keyword_overlap";
    }
  }
  const prior = [
    request.answers.step1.value,
    ...(request.answers.step2?.keywords ?? []),
    ...(request.answers.step2?.clue ? [request.answers.step2.clue] : []),
  ].filter(value => ![THOUGHT_UNSURE, THOUGHT_STEP1_UNSURE].includes(value));
  if (output.keywords.some(keyword => prior.some(previous => overlaps(keyword, previous)))) return "repeats_prior";
  return null;
}

/** Booth flow excerpt (Notion 「내 생각 정리」 분기표) used as the AI's model example. */
export const THOUGHT_FLOW_EXAMPLE = [
  "Example issue: AI 부정행위와 시험의 신뢰.",
  "step1 '기존 감독으로 부정행위를 막지 못한 점' → step2 question '비슷한 부정행위를 줄이기 위해, 어떤 대응을 먼저 검토하면 좋을까요?' keywords ['시험 전 기기 검사 강화','시험 중 감독 강화','시험 후 답안·성적 분석'] clues ['방법별 적발 효과','운영 비용과 인력','응시자가 겪는 불편'].",
  "step2 '시험 중 감독 강화' → step3 question 'CCTV나 감독 인력을 늘리는 방안을 판단할 때, 무엇을 중요하게 봐야 할까요?' keywords ['실제 적발 효과','촬영 범위와 영상 관리','응시자의 집중에 미칠 영향'].",
  "step1 'AI 시대에 시험이 평가해야 할 능력' → step2 question 'AI가 답을 만들어낼 수 있는 시대에도, 시험에서 중요하게 확인해야 할 능력은 무엇일까요?' keywords ['스스로 알고 있는 기초 지식','답에 이르는 사고 과정','실제 상황에서 지식을 활용하는 능력'].",
  "step1 '아직 잘 모르겠어요' → step2 question '어떤 내용을 조금 더 살펴보고 싶나요?' keywords ['부정행위가 어떻게 가능했는지','제시된 대책이 효과가 있을지','사람마다 어떤 영향을 받는지'].",
  "Notice: each step narrows to a new, more concrete angle; options point in different directions; no option repeats the previous answer; no option presumes a right answer.",
].join(" ");

// ── 자기 언어 초안 (DEC-261202-own-words-draft) ──────────────────────

export type ThoughtWhyOutput = { question: string; hints: [string, string, string] };
const HINT_MAX = 12;
const SENTENCE_LIKE = /[.!?。…]|요$|다$/u;

/** The "왜냐하면" prompt: one natural question and three hint *words* (not sentences). */
export function validateThoughtWhyOutput(value: unknown): ThoughtWhyOutput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (Object.keys(data).sort().join(",") !== "hints,question") return null;
  if (typeof data.question !== "string" || !Array.isArray(data.hints) || data.hints.length !== 3) return null;
  const question = data.question.trim();
  if (!question || Array.from(question).length > AI_QUESTION_MAX || !NATURAL_ENDING.test(question)) return null;
  if (LEADING_WORDS.some(word => question.includes(word))) return null;
  const hints = data.hints.map(item => typeof item === "string" ? item.trim() : "");
  if (hints.some(hint => !hint || Array.from(hint).length > HINT_MAX || SENTENCE_LIKE.test(hint))) return null;
  if (new Set(hints.map(squash)).size !== 3) return null;
  return { question, hints: hints as ThoughtWhyOutput["hints"] };
}

export function fallbackThoughtWhy(): ThoughtWhyOutput {
  return { question: "왜 그렇게 생각하게 됐나요?", hints: ["내 경험", "걱정되는 점", "기대하는 점"] };
}

function words(value: string): string[] {
  return value.split(/\s+/u).map(word => word.replace(/[^\p{L}\p{N}]/gu, "")).filter(word => word.length > 0);
}

/** A polish may fix spelling and connectives only: most of the user's words
 *  must survive, and it may not grow into a longer, new argument. */
export function polishKeepsUserWords(original: string, polished: string): boolean {
  const source = words(original);
  const result = polished.trim();
  if (!result || source.length === 0) return false;
  if (Array.from(result).length > Math.ceil(Array.from(original.trim()).length * 1.3) + 10) return false;
  // Spacing fixes (띄어쓰기) are allowed, so compare with all spaces removed.
  const squashed = squash(result);
  const kept = source.filter(word => squashed.includes(word.slice(0, Math.max(1, Math.ceil(word.length * 0.6))))).length;
  return kept / source.length >= 0.7;
}
