// 내 생각 정리 초안 양식 (시연 웹 public/draft.js). The app picks at random
// among the forms allowed by the answers; the server returns the same form it
// used so "다시 만들기" can ask for a different one. A template draft is the
// guaranteed fallback when the AI is slow or fails.
import { THOUGHT_STEP1_UNSURE, THOUGHT_UNSURE, type ThoughtFlowAnswers } from "./thought-flow";

export type DraftForm = 1 | 2 | 3 | 4 | 5;

export const DRAFT_FORMS: Record<DraftForm, { name: string; rule: string }> = {
  1: {
    name: "관심 → 생각 → 중요한 점",
    rule: "습니다체, 2~3문장. 1문장: 「저는 (1단계 쟁점)이 가장 신경 쓰였습니다.」 2문장: 2단계 답을 바탕으로 한 생각. 3문장: 3단계 키워드 중 중요하게 본 점(「특히 …」).",
  },
  2: {
    name: "결론 먼저",
    rule: "해요체, 2문장. 「저는」으로 시작하지 않음. 첫 문장이 곧 주장이고 3단계 키워드를 첫 문장에 넣음. 둘째 문장에 2단계 답을 이유나 조건으로 덧붙임.",
  },
  3: {
    name: "궁금한 점으로 끝내기",
    rule: "습니다체, 2문장. 첫 문장은 「…는 아직 판단하기 어렵습니다」 흐름. 마지막 문장을 「…는지 궁금합니다」로 끝냄. 궁금한 내용은 사용자가 고른 단서·키워드에서만 가져옴.",
  },
  4: {
    name: "무엇보다 → 그러려면",
    rule: "해요체, 2문장. 첫 문장에서 2단계 답을 「무엇보다」로 강조. 둘째 문장을 「그러려면」으로 시작해 3단계 키워드 2개 이상을 이음.",
  },
  5: {
    name: "한 문장 요약",
    rule: "습니다체, 딱 1문장, 80자 안쪽. 짧고 분명하게 핵심 주장만.",
  },
};

export const isDraftForm = (value: unknown): value is DraftForm =>
  value === 1 || value === 2 || value === 3 || value === 4 || value === 5;

function step1Unsure(answers: ThoughtFlowAnswers): boolean {
  return answers.step1.value === THOUGHT_STEP1_UNSURE || answers.step1.value === THOUGHT_UNSURE;
}

function keywords(answers: ThoughtFlowAnswers, step: 2 | 3): string[] {
  const answer = step === 2 ? answers.step2 : answers.step3;
  return answer.keywords.filter(item => item !== THOUGHT_UNSURE && item !== THOUGHT_STEP1_UNSURE);
}

/** Forms the answer shape allows: 2·3단계를 다 고름 → ①②④⑤ / 중간에
 *  모르겠어요·단서 → ①③ / 키워드 1개 이하 → ④ 빼기. */
export function allowedDraftForms(answers: ThoughtFlowAnswers): DraftForm[] {
  const unsure = step1Unsure(answers)
    || answers.step2.keywords.includes(THOUGHT_UNSURE)
    || answers.step3.keywords.includes(THOUGHT_UNSURE);
  let forms: DraftForm[] = unsure ? [1, 3] : [1, 2, 4, 5];
  const kws = keywords(answers, 3);
  if (!unsure && !kws.length && !answers.step3.text.trim()) forms = [1, 5];
  if (kws.length <= 1) forms = forms.filter(form => form !== 4);
  return forms.length ? forms : [1];
}

export function pickDraftForm(answers: ThoughtFlowAnswers, avoid?: number): DraftForm {
  const forms = allowedDraftForms(answers);
  const pool = forms.length > 1 && avoid !== undefined ? forms.filter(form => form !== avoid) : forms;
  return pool[Math.floor(Math.random() * pool.length)] ?? forms[0];
}

export function resolveDraftForm(answers: ThoughtFlowAnswers, requested: unknown): DraftForm {
  const forms = allowedDraftForms(answers);
  return isDraftForm(requested) && forms.includes(requested) ? requested : pickDraftForm(answers);
}

// ── 조사 붙이기 (시연 웹 draft.js) ─────────────────────────────────
function lastHangul(word: string): number {
  const trimmed = word.replace(/[\s'"“”‘’」』)\].,!?]+$/gu, "");
  const code = trimmed.charCodeAt(trimmed.length - 1);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28;
  if (/[0-9]$/u.test(trimmed)) return [1, 1, 0, 1, 0, 0, 1, 1, 1, 0][Number(trimmed.slice(-1))] ? 1 : 0;
  return 0;
}

const josa = (word: string, withBatchim: string, without: string): string =>
  word + (lastHangul(word) ? withBatchim : without);

const quote = (value: string): string => `‘${value}’`;
const pick = <T,>(items: T[]): T => items[Math.floor(Math.random() * items.length)];

/** 예비 문장틀. Uses only the user's answers; no article content is required. */
export function templateDraft(answers: ThoughtFlowAnswers, form: DraftForm): string {
  const step1 = step1Unsure(answers) ? "" : answers.step1.value.trim();
  const step2 = keywords(answers, 2).find(item => item.length > 0) ?? answers.step2.clue?.trim()
    ?? answers.step2.text.trim();
  const step3 = keywords(answers, 3);
  const kw = step3.length ? step3.map(quote).join(", ") : null;
  const want = answers.step3.clue?.trim() || answers.step2.clue?.trim() || step3[0] || step2;
  const s1 = step1 || (step2 ? quote(step2) : "이번 이슈");
  const s2 = step2 || null;
  const out: string[] = [];
  if (form === 1) {
    out.push(pick([`저는 ${josa(quote(s1), "이", "가")} 가장 신경 쓰였습니다.`, `이번 이슈에서는 ${josa(quote(s1), "이", "가")} 가장 마음에 걸렸습니다.`]));
    if (s2) out.push(pick([`그래서 ${quote(s2)}에 대해 생각해 봤습니다.`, `${josa(quote(s2), "을", "를")} 중요하게 봐야 한다고 생각합니다.`]));
    if (step3.length > 1) out.push(`특히 ${kw} 같은 점이 중요하다고 봅니다.`);
    else if (step3.length) out.push(`특히 ${josa(quote(step3[0]), "이", "가")} 중요하다고 봅니다.`);
    else if (answers.step3.keywords.includes(THOUGHT_UNSURE)) out.push("어떤 점을 중요하게 봐야 할지는 아직 모르겠습니다.");
  } else if (form === 2) {
    const head = step3[0] || s2 || s1;
    out.push(pick([`${josa(quote(head), "이", "가")} 가장 중요하다고 생각해요.`, `${quote(head)}부터 살펴봐야 한다고 생각해요.`]));
    if (s2 && head !== s2) out.push(`${josa(quote(s2), "을", "를")} 생각하면 이 점부터 갖춰야 할 것 같아요.`);
    if (step3.length > 1) out.push(`${step3.slice(1).map(quote).join(", ")}도 함께 봤으면 해요.`);
  } else if (form === 3) {
    out.push(pick([`${quote(s2 || s1)}에 대해서는 아직 판단하기 어렵습니다.`, `저는 ${quote(s1)}에 대한 생각을 아직 정하지 못했습니다.`]));
    if (want) out.push(`${josa(quote(want), "을", "를")} 더 알면 판단에 도움이 될지 궁금합니다.`);
    else out.push("판단하려면 무엇을 더 알아야 하는지 궁금합니다.");
  } else if (form === 4) {
    out.push(pick([`${quote(s1)}에서는 무엇보다 ${josa(quote(s2 || s1), "이", "가")} 중요하다고 봐요.`, `무엇보다 ${josa(quote(s2 || s1), "이", "가")} 중요하다고 생각해요.`]));
    if (kw) out.push(`그러려면 ${kw} 같은 점을 함께 살펴봐야 할 것 같아요.`);
  } else {
    const head = step3[0] || s2 || s1;
    out.push(head !== (s2 || s1)
      ? `${quote(s2 || s1)}에서는 ${josa(quote(head), "이", "가")} 가장 중요하다고 생각합니다.`
      : `${josa(quote(head), "이", "가")} 가장 중요하다고 생각합니다.`);
  }
  const end = (value: string) => (/[.!?。！？…"”']$/u.test(value) ? value : `${value}.`);
  if (answers.step1.kind === "custom" && answers.step1.value.trim()) out.push(end(answers.step1.value.trim()));
  if (answers.step2.text.trim()) out.push(end(answers.step2.text.trim()));
  if (answers.step3.text.trim()) out.push(end(answers.step3.text.trim()));
  return out.join(" ");
}
