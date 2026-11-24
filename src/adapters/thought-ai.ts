import type { ThoughtNextRequest, ThoughtFlowAnswers } from "../core/thought-flow";
import { fallbackThoughtDraft, fallbackThoughtNext } from "../core/thought-flow";
import { utcMonth } from "../core/summaries";
import { configuredCapMicros, reserveSummaryBudget, settleSummaryBudget } from "./summaries";
import { generateThoughtDraftAI, generateThoughtNextAI, settleCharge } from "./openrouter";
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

export async function aiThoughtNext(
  env: Env,
  issue: IssueThoughtContext,
  request: ThoughtNextRequest,
): Promise<{ question: string; keywords: string[]; clues: string[]; fallback: boolean }> {
  const defaultOutput = fallbackThoughtNext(request.step);
  const now = Math.floor(Date.now() / 1000);
  const reservation = await reserve(env, now);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "thought_next_skipped", step: request.step, reason: "budget_cap" }));
    return { ...defaultOutput, fallback: true };
  }
  const input = JSON.stringify({
    issue,
    step: request.step,
    prior_answers: request.answers,
  });
  try {
    const generated = await generateThoughtNextAI(env, input, reservation.amount);
    await settleSummaryBudget(env.DB, reservation, generated.ok ? generated.costMicros : settleCharge(generated));
    if (generated.ok) return { ...generated.output, fallback: false };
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
  return { ...defaultOutput, fallback: true };
}

export async function aiThoughtDraft(
  env: Env,
  answers: ThoughtFlowAnswers,
): Promise<{ draft: string; fallback: boolean }> {
  const fallbackDraft = fallbackThoughtDraft(answers);
  const now = Math.floor(Date.now() / 1000);
  const reservation = await reserve(env, now);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "thought_draft_skipped", reason: "budget_cap" }));
    return { draft: fallbackDraft, fallback: true };
  }
  try {
    const generated = await generateThoughtDraftAI(env, JSON.stringify({ answers }), reservation.amount);
    await settleSummaryBudget(env.DB, reservation, generated.ok ? generated.costMicros : settleCharge(generated));
    if (generated.ok) return { draft: generated.output.draft, fallback: false };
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
  return { draft: fallbackDraft, fallback: true };
}
