import type { ThoughtNextRequest, ThoughtFlowAnswers, ThoughtDraftRequest } from "../core/thought-flow";
import { fallbackThoughtNext } from "../core/thought-flow";
import { DRAFT_FORMS, resolveDraftForm, templateDraft } from "../core/draft-forms";
import { fallbackThoughtWhy, polishKeepsUserWords, thoughtNextQualityIssue, type ThoughtWhyOutput } from "../core/thought-authored";
import { utcMonth } from "../core/summaries";
import { configuredCapMicros, reserveSummaryBudget, settleSummaryBudget } from "./summaries";
import { generateThoughtDraftAI, generateThoughtNextAI, generateThoughtPolishAI, generateThoughtWhyAI, settleCharge } from "./openrouter";
import type { Env } from "../types";

type IssueThoughtContext = {
  title: string;
  category: string;
  summary: string | null;
  briefing: {
    question: string | null;
    facts: string[] | null;
    impacts: Array<{ situation: string; change: string; worry: string; unknown: string }> | null;
  } | null;
};

async function reserve(env: Env, now: number) {
  return reserveSummaryBudget(env.DB, utcMonth(now), now, configuredCapMicros(env));
}

const THOUGHT_NEXT_ATTEMPTS = 2;

/** AI step 2/3. An output that breaks a quality rule is regenerated once; a
 *  second failure (or any provider/budget failure) returns the default step. */
export async function aiThoughtNext(
  env: Env,
  issue: IssueThoughtContext,
  request: ThoughtNextRequest,
): Promise<{ question: string; keywords: string[]; clues: string[]; fallback: boolean }> {
  const defaultOutput = fallbackThoughtNext(request.step);
  const input = JSON.stringify({
    issue,
    step: request.step,
    prior_answers: request.answers,
  });
  for (let attempt = 1; attempt <= THOUGHT_NEXT_ATTEMPTS; attempt += 1) {
    const now = Math.floor(Date.now() / 1000);
    const reservation = await reserve(env, now);
    if (!reservation) {
      console.warn(JSON.stringify({ event: "thought_next_skipped", step: request.step, reason: "budget_cap" }));
      return { ...defaultOutput, fallback: true };
    }
    try {
      const generated = await generateThoughtNextAI(env, input, reservation.amount);
      await settleSummaryBudget(env.DB, reservation, generated.ok ? generated.costMicros : settleCharge(generated));
      if (generated.ok) {
        const issueFound = thoughtNextQualityIssue(generated.output, request);
        if (!issueFound) return { ...generated.output, fallback: false };
        console.warn(JSON.stringify({ event: "thought_next_rejected", step: request.step, attempt, reason: issueFound }));
        continue;
      }
      console.warn(JSON.stringify({
        event: "thought_next_skipped",
        step: request.step,
        reason: generated.kind,
        stage_reason: generated.stageReason ?? null,
        billing: generated.billing,
      }));
    } catch {
      await settleSummaryBudget(env.DB, reservation, null);
      console.warn(JSON.stringify({ event: "thought_next_skipped", step: request.step, reason: "provider_exception" }));
    }
    break;
  }
  return { ...defaultOutput, fallback: true };
}

export async function aiThoughtDraft(
  env: Env,
  { answers, issue_title, lines, form: requestedForm }: ThoughtDraftRequest,
): Promise<{ draft: string; source: "ai" | "template"; form: number; fallback: boolean }> {
  // The demo picks a random allowed form and "다시 만들기" asks for a different
  // one. The server resolves the same form so its template fallback and the
  // returned form agree with what the app shows.
  const form = resolveDraftForm(answers, requestedForm);
  const template = templateDraft(answers, form);
  const { name, rule } = DRAFT_FORMS[form];
  const now = Math.floor(Date.now() / 1000);
  const reservation = await reserve(env, now);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "thought_draft_skipped", reason: "budget_cap" }));
    return { draft: template, source: "template", form, fallback: true };
  }
  try {
    const input = lines
      ? lines.map(({ q, a }, i) => `${i + 1}. 질문: ${q}\n   답: ${a}`).join("\n")
      : JSON.stringify({ answers });
    const generated = await generateThoughtDraftAI(
      env,
      `${issue_title ? `[이슈] ${issue_title}\n\n` : ""}[사용자 답변]\n${input}`,
      reservation.amount,
      `이번에 쓸 양식: ${name}\n양식 규칙: ${rule}\n사용자가 고르거나 쓴 내용만 쓴다. 다른 이슈의 예시 문장이나 내용은 가져오지 않는다.`,
    );
    await settleSummaryBudget(env.DB, reservation, generated.ok ? generated.costMicros : settleCharge(generated));
    if (generated.ok) return { draft: generated.output.draft, source: "ai", form, fallback: false };
    console.warn(JSON.stringify({
      event: "thought_draft_skipped",
      reason: generated.kind,
      stage_reason: generated.stageReason ?? null,
      billing: generated.billing,
    }));
  } catch {
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "thought_draft_skipped", reason: "provider_exception" }));
  }
  return { draft: template, source: "template", form, fallback: true };
}

/** "왜냐하면" prompt: one question and three hint words. Retried once on a
 *  provider-valid but rule-breaking output (validated in the adapter). */
export async function aiThoughtWhy(env: Env, answers: ThoughtFlowAnswers): Promise<ThoughtWhyOutput & { fallback: boolean }> {
  const input = JSON.stringify({ answers });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const reservation = await reserve(env, Math.floor(Date.now() / 1000));
    if (!reservation) break;
    try {
      const generated = await generateThoughtWhyAI(env, input, reservation.amount);
      await settleSummaryBudget(env.DB, reservation, generated.ok ? generated.costMicros : settleCharge(generated));
      if (generated.ok) return { ...generated.output, fallback: false };
      console.warn(JSON.stringify({ event: "thought_why_skipped", attempt, reason: generated.kind, stage_reason: generated.stageReason ?? null }));
      if (generated.stageReason !== "validator:thought_why") break;
    } catch {
      await settleSummaryBudget(env.DB, reservation, null);
      break;
    }
  }
  return { ...fallbackThoughtWhy(), fallback: true };
}

/** Optional 다듬기: spelling/connectives only. Output that drops the user's
 *  words or grows into a new argument is discarded and the original returned. */
export async function aiThoughtPolish(env: Env, text: string): Promise<{ text: string; changed: boolean; fallback: boolean }> {
  const original = text.trim();
  const reservation = await reserve(env, Math.floor(Date.now() / 1000));
  if (!reservation) return { text: original, changed: false, fallback: true };
  try {
    const generated = await generateThoughtPolishAI(env, JSON.stringify({ text: original }), reservation.amount);
    await settleSummaryBudget(env.DB, reservation, generated.ok ? generated.costMicros : settleCharge(generated));
    if (generated.ok && polishKeepsUserWords(original, generated.output)) {
      return { text: generated.output, changed: generated.output !== original, fallback: false };
    }
    console.warn(JSON.stringify({ event: "thought_polish_kept_original", reason: generated.ok ? "rewrote_user_words" : generated.kind }));
  } catch {
    await settleSummaryBudget(env.DB, reservation, null);
  }
  return { text: original, changed: false, fallback: true };
}
