//! Derived article rewrite pipeline (DEC-261116-article-rewrite-pipeline-4a7e).
//!
//! Step 1 removes attribution/licence sentences and then 10% of the remaining
//! sentences (ceil, min 1) using a persisted seed. Step 2 feeds only the
//! degraded copy to the report model; step 3 feeds report + cleaned original to
//! the rewrite model. The rewritten article is stored and exposed; the crawled
//! `body` stays private and unchanged.
//!
//! Budget, backoff and billing are the DEC-014 contract: every provider call
//! reserves, settles and records failures exactly like summaries, and no ledger
//! semantics change here. Target selection also shares the article recency
//! window (`ARTICLE_AI_RECENCY_WINDOW_SECONDS`) so the dedicated AI cron never
//! reaches into the backlog that predates it.

import {
  ARTICLE_REPORT_MAX_INPUT_BYTES,
  ARTICLE_REWRITE_MAX_INPUT_BYTES,
  ARTICLE_REWRITE_SOURCE_MAX_BYTES,
  REWRITE_VERBATIM_RATIO_LIMIT,
  parseStoredReport,
  prepareRewrite,
  rewriteDuplication,
  trimPayloadAtSentenceBoundary,
  utf8Bytes,
} from "../core/article-rewrite";
import { utcMonth } from "../core/summaries";
import { generateArticleReportAI, generateArticleRewriteAI, settleCharge } from "./openrouter";
import {
  ARTICLE_AI_RECENCY_WINDOW_SECONDS,
  SUMMARY_BACKOFF_COOLDOWN_SECONDS,
  SUMMARY_BACKOFF_MAX_ATTEMPTS,
  clearSummaryAttempt,
  configuredCapMicros,
  recordSummaryAttempt,
  reserveSummaryBudget,
  settleSummaryBudget,
} from "./summaries";
import type { ArticleReport, Env } from "../types";

const MAX_REPORTS_PER_RUN = 4;
const MAX_REWRITES_PER_RUN = 4;
const SUMMARY_BACKOFF_KIND_REPORT = "article_report";
const SUMMARY_BACKOFF_KIND_REWRITE = "article_rewrite";

type ReportTarget = { id: number; title: string; provider: string; category: string; body: string; rewrite_seed: number | null };
type RewriteTarget = { id: number; title: string; provider: string; category: string; body: string; rewrite_report: string };

export type RewriteMetrics = { reports: number; rewrites: number; skipped: number };
type StageResult = "generated" | "skipped" | "budget_cap";

/// Persisted removal seed; the same row always reproduces the same removal.
function randomSeed(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0];
}

// Migration 0019 is required for every rewrite column; until it is applied
// remotely the selection degrades to "no targets" (structured log) so the cron
// never fails on the missing columns, matching the 0018 pattern.
async function reportTargets(db: D1Database, nowSeconds: number): Promise<ReportTarget[]> {
  const since = nowSeconds - ARTICLE_AI_RECENCY_WINDOW_SECONDS;
  try {
    return (await db.prepare(`SELECT id,title,provider,category,body,rewrite_seed FROM articles
      WHERE body IS NOT NULL AND rewrite_report IS NULL AND rewrite_eligible_sentences IS NULL
      AND body_fetched_at>=?
      AND NOT EXISTS(SELECT 1 FROM summary_backoff b WHERE b.kind='${SUMMARY_BACKOFF_KIND_REPORT}' AND b.target_id=articles.id
        AND b.attempts>=? AND b.last_attempt>?)
      ORDER BY body_fetched_at DESC,id DESC LIMIT ?`)
      .bind(since, SUMMARY_BACKOFF_MAX_ATTEMPTS, nowSeconds - SUMMARY_BACKOFF_COOLDOWN_SECONDS, MAX_REPORTS_PER_RUN)
      .all<ReportTarget>()).results;
  } catch {
    console.warn(JSON.stringify({ event: "rewrite_migration_pending", stage: "report", reason: "migration_0019_pending" }));
    return [];
  }
}

async function rewriteTargets(db: D1Database, nowSeconds: number): Promise<RewriteTarget[]> {
  const since = nowSeconds - ARTICLE_AI_RECENCY_WINDOW_SECONDS;
  try {
    return (await db.prepare(`SELECT id,title,provider,category,body,rewrite_report FROM articles
      WHERE body IS NOT NULL AND rewrite_report IS NOT NULL AND rewrite_body IS NULL
      AND body_fetched_at>=?
      AND NOT EXISTS(SELECT 1 FROM summary_backoff b WHERE b.kind='${SUMMARY_BACKOFF_KIND_REWRITE}' AND b.target_id=articles.id
        AND b.attempts>=? AND b.last_attempt>?)
      ORDER BY body_fetched_at DESC,id DESC LIMIT ?`)
      .bind(since, SUMMARY_BACKOFF_MAX_ATTEMPTS, nowSeconds - SUMMARY_BACKOFF_COOLDOWN_SECONDS, MAX_REWRITES_PER_RUN)
      .all<RewriteTarget>()).results;
  } catch {
    console.warn(JSON.stringify({ event: "rewrite_migration_pending", stage: "rewrite", reason: "migration_0019_pending" }));
    return [];
  }
}

async function generateArticleReport(env: Env, target: ReportTarget, month: string, nowSeconds: number, capMicros: number): Promise<StageResult> {
  const seed = target.rewrite_seed ?? randomSeed();
  const prep = prepareRewrite(target.body, seed);
  if (prep.eligible < 2) {
    // One sentence (or none) cannot lose 10% and still leave a reportable
    // article; record the evaluation so the target is not re-selected hourly.
    await env.DB.prepare(`UPDATE articles SET rewrite_seed=?,rewrite_eligible_sentences=?,rewrite_removed_sentences=0
      WHERE id=? AND rewrite_report IS NULL AND rewrite_eligible_sentences IS NULL`)
      .bind(seed, prep.eligible, target.id).run();
    console.warn(JSON.stringify({ event: "rewrite_insufficient_sentences", article: target.id, eligible: prep.eligible }));
    return "skipped";
  }
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds, capMicros);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "rewrite_budget_cap", stage: "report" }));
    return "budget_cap";
  }
  const input = trimPayloadAtSentenceBoundary(prep.degraded, ARTICLE_REPORT_MAX_INPUT_BYTES, text => JSON.stringify({
    article: { title: target.title, provider: target.provider, category: target.category },
    degraded_text: text,
  }));
  let result: Awaited<ReturnType<typeof generateArticleReportAI>>;
  try {
    result = await generateArticleReportAI(env, input, reservation.amount);
  } catch {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REPORT, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "report", reason: "provider_failure" }));
    return "skipped";
  }
  if (!result.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REPORT, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(result));
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "report", target_id: target.id, reason: result.kind, stage_reason: result.stageReason ?? null, billing: result.billing }));
    return "skipped";
  }
  if (result.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REPORT, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, result.costMicros);
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "report", reason: "provider_cost_exceeded_reservation" }));
    return "skipped";
  }
  await env.DB.prepare(`UPDATE articles SET rewrite_report=?,rewrite_seed=?,rewrite_eligible_sentences=?,rewrite_removed_sentences=?
    WHERE id=? AND rewrite_report IS NULL AND rewrite_eligible_sentences IS NULL`)
    .bind(JSON.stringify(result.output), seed, prep.eligible, prep.removed, target.id).run();
  await clearSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REPORT, target.id);
  await settleSummaryBudget(env.DB, reservation, result.costMicros);
  return "generated";
}

async function generateArticleRewrite(env: Env, target: RewriteTarget, month: string, nowSeconds: number, capMicros: number): Promise<StageResult> {
  const report: ArticleReport | null = parseStoredReport(target.rewrite_report);
  if (!report) {
    // A stored report that no longer satisfies the contract cannot be used;
    // skip without a provider call so the target simply stays rewrite-less.
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "rewrite", reason: "invalid_stored_report" }));
    return "skipped";
  }
  const prep = prepareRewrite(target.body, 0);
  if (prep.eligible < 2) {
    console.warn(JSON.stringify({ event: "rewrite_insufficient_sentences", article: target.id, eligible: prep.eligible }));
    return "skipped";
  }
  const input = trimPayloadAtSentenceBoundary(prep.cleaned, ARTICLE_REWRITE_SOURCE_MAX_BYTES, text => JSON.stringify({
    article: { title: target.title, provider: target.provider, category: target.category },
    report,
    source_text: text,
  }));
  if (utf8Bytes(input) > ARTICLE_REWRITE_MAX_INPUT_BYTES) {
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "rewrite", target_id: target.id, reason: "invalid_response", stage_reason: "input_limit" }));
    return "skipped";
  }
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds, capMicros);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "rewrite_budget_cap", stage: "rewrite" }));
    return "budget_cap";
  }
  let result: Awaited<ReturnType<typeof generateArticleRewriteAI>>;
  try {
    result = await generateArticleRewriteAI(env, input, reservation.amount);
  } catch {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REWRITE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "rewrite", reason: "provider_failure" }));
    return "skipped";
  }
  if (!result.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REWRITE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(result));
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "rewrite", target_id: target.id, reason: result.kind, stage_reason: result.stageReason ?? null, billing: result.billing }));
    return "skipped";
  }
  if (result.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REWRITE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, result.costMicros);
    console.warn(JSON.stringify({ event: "rewrite_generation_skipped", stage: "rewrite", reason: "provider_cost_exceeded_reservation" }));
    return "skipped";
  }
  const duplication = rewriteDuplication(prep.cleaned, result.output.body);
  if (duplication.verbatim || duplication.ratio > REWRITE_VERBATIM_RATIO_LIMIT) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REWRITE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, result.costMicros);
    console.warn(JSON.stringify({ event: "rewrite_verbatim_rejected", article: target.id, ratio: duplication.ratio }));
    return "skipped";
  }
  await env.DB.prepare("UPDATE articles SET rewrite_body=?,rewrite_model=?,rewrite_created_at=? WHERE id=? AND rewrite_body IS NULL")
    .bind(result.output.body.join("\n\n"), result.model, nowSeconds, target.id).run();
  await clearSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_REWRITE, target.id);
  await settleSummaryBudget(env.DB, reservation, result.costMicros);
  return "generated";
}

/// Two passes per cron: at most MAX_REPORTS_PER_RUN reports, then at most
/// MAX_REWRITES_PER_RUN rewrites (4 + 4 = 8 provider calls). Reports must be
/// raised with the rewrites because a rewrite needs a stored report first; at
/// two reports per run the report stage, not the rewrite stage, would cap the
/// hourly output. External fetches per run: the hourly ingestion run totals 44
/// (crawl 26 + 8 summary-stage + 8 rewrite + 2 change notes) and an AI-only run
/// totals 18 (no crawl), both below the Workers Free 50-subrequest limit.
export async function generatePendingRewrites(env: Env, nowSeconds: number): Promise<RewriteMetrics> {
  const month = utcMonth(nowSeconds);
  const capMicros = configuredCapMicros(env);
  const metrics: RewriteMetrics = { reports: 0, rewrites: 0, skipped: 0 };
  for (const target of await reportTargets(env.DB, nowSeconds)) {
    const result = await generateArticleReport(env, target, month, nowSeconds, capMicros);
    if (result === "generated") metrics.reports += 1;
    else metrics.skipped += 1;
  }
  for (const target of await rewriteTargets(env.DB, nowSeconds)) {
    const result = await generateArticleRewrite(env, target, month, nowSeconds, capMicros);
    if (result === "generated") metrics.rewrites += 1;
    else metrics.skipped += 1;
  }
  return metrics;
}
