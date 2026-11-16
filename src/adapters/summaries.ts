import { generateIssueBriefingAI, generateSummary, settleCharge, type ProviderFailureResult } from "./openrouter";
import { utcMonth } from "../core/summaries";
import type { Article, BriefingData, Env } from "../types";

const CONSERVATIVE_ATTEMPT_COST_MICROS = 20_000;
const CONSERVATIVE_RETRY_COST_MICROS = 40_000;
const RESERVATION_LEASE_SECONDS = 120;
const MAX_SUMMARIES_PER_RUN = 4;
// Backoff: a target that failed this many consecutive provider attempts is
// skipped until its last attempt is older than the cooldown, then retried
// (one attempt per cooldown period) so failures never starve other targets
// and never loop hourly. Exported so the rewrite pipeline shares one source.
export const SUMMARY_BACKOFF_MAX_ATTEMPTS = 5;
export const SUMMARY_BACKOFF_COOLDOWN_SECONDS = 86_400;
const SUMMARY_BACKOFF_KIND_ARTICLE = "article";
const SUMMARY_BACKOFF_KIND_ISSUE = "issue";

// Monthly ledger cap from `SUMMARY_MONTHLY_CAP_MICROS` (decimal µs string).
// Unset, empty, or invalid values mean unlimited: reservations are granted
// without a cap comparison and nothing blocks on a spent threshold.
export function configuredCapMicros(env: Pick<Env, "SUMMARY_MONTHLY_CAP_MICROS">): number {
  const raw = env.SUMMARY_MONTHLY_CAP_MICROS;
  const parsed = typeof raw === "string" && /^[0-9]{1,15}$/.test(raw.trim()) ? Number(raw.trim()) : 0;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

type Reservation = { month: string; amount: number; id: string };
type Target = { id: number; body: string };
type IssueSource = { id: number; title: string; provider: string; body: string };
type IssueCandidate = Article;
type IssueTarget = { id: number; generation_id: string; cluster_key: string; title: string; category: string; archived: boolean; sources: IssueSource[]; related: IssueCandidate[] };

export async function reserveSummaryBudget(db: D1Database, month: string, nowSeconds: number, capMicros: number): Promise<Reservation | null> {
  await db.prepare("INSERT OR IGNORE INTO summary_budget(month) VALUES(?)").bind(month).run();
  await db.prepare(`UPDATE summary_budget SET spent_micros=spent_micros+reserved_micros,reserved_micros=0,reserved_at=NULL,reservation_id=NULL
    WHERE month=? AND reserved_micros>0 AND reserved_at<?`).bind(month, nowSeconds - RESERVATION_LEASE_SECONDS).run();
  const id = crypto.randomUUID();
  if (capMicros <= 0) {
    const row = await db.prepare(`UPDATE summary_budget SET reserved_micros=?,reserved_at=?,reservation_id=?
      WHERE month=? AND reserved_micros=0 RETURNING reserved_micros,reservation_id`)
      .bind(CONSERVATIVE_RETRY_COST_MICROS, nowSeconds, id, month).first<{ reserved_micros: number; reservation_id: string }>();
    return row ? { month, amount: row.reserved_micros, id: row.reservation_id } : null;
  }
  const row = await db.prepare(`UPDATE summary_budget SET reserved_micros=CASE WHEN ?-spent_micros>=? THEN ? ELSE ? END,reserved_at=?,reservation_id=?
    WHERE month=? AND reserved_micros=0 AND spent_micros<=?-? RETURNING reserved_micros,reservation_id`)
    .bind(capMicros, CONSERVATIVE_RETRY_COST_MICROS, CONSERVATIVE_RETRY_COST_MICROS, CONSERVATIVE_ATTEMPT_COST_MICROS, nowSeconds, id, month, capMicros, CONSERVATIVE_ATTEMPT_COST_MICROS).first<{ reserved_micros: number; reservation_id: string }>();
  return row ? { month, amount: row.reserved_micros, id: row.reservation_id } : null;
}

export async function settleSummaryBudget(db: D1Database, reservation: Reservation, costMicros: number | null): Promise<void> {
  const charge = costMicros === null ? reservation.amount : Math.max(0, costMicros);
  await db.prepare(`UPDATE summary_budget SET reserved_micros=reserved_micros-?,reserved_at=NULL,reservation_id=NULL,spent_micros=spent_micros+?
    WHERE month=? AND reserved_micros>=? AND reservation_id=?`)
    .bind(reservation.amount, charge, reservation.month, reservation.amount, reservation.id).run();
}

// Per-target provider-failure accounting for the summary backoff: attempts
// accumulate per target; once SUMMARY_BACKOFF_MAX_ATTEMPTS is reached the
// target is skipped until SUMMARY_BACKOFF_COOLDOWN_SECONDS have passed, then
// retried. Success clears the row entirely.
export async function recordSummaryAttempt(db: D1Database, kind: string, targetId: number, nowSeconds: number): Promise<void> {
  await db.prepare(`INSERT INTO summary_backoff(kind,target_id,attempts,last_attempt) VALUES(?,?,1,?)
    ON CONFLICT(kind,target_id) DO UPDATE SET attempts=attempts+1,last_attempt=excluded.last_attempt`)
    .bind(kind, targetId, nowSeconds).run();
}

export async function clearSummaryAttempt(db: D1Database, kind: string, targetId: number): Promise<void> {
  await db.prepare("DELETE FROM summary_backoff WHERE kind=? AND target_id=?").bind(kind, targetId).run();
}

async function articleTargets(db: D1Database, nowSeconds: number): Promise<Target[]> {
  // The backoff filter requires migration 0018; until it is applied remotely
  // the query degrades to the unfiltered target selection (structured log)
  // so the cron never fails on the missing table.
  try {
    return (await db.prepare(`SELECT id,substr(body,1,12000) body FROM articles WHERE body IS NOT NULL AND summary IS NULL
      AND NOT EXISTS(SELECT 1 FROM summary_backoff b WHERE b.kind='${SUMMARY_BACKOFF_KIND_ARTICLE}' AND b.target_id=articles.id
        AND b.attempts>=? AND b.last_attempt>?)
      ORDER BY body_fetched_at DESC,id DESC LIMIT ?`).bind(SUMMARY_BACKOFF_MAX_ATTEMPTS, nowSeconds - SUMMARY_BACKOFF_COOLDOWN_SECONDS, MAX_SUMMARIES_PER_RUN).all<Target>()).results;
  } catch {
    console.warn(JSON.stringify({ event: "summary_backoff_unavailable", stage: "article", reason: "migration_0018_pending" }));
    return (await db.prepare(`SELECT id,substr(body,1,12000) body FROM articles WHERE body IS NOT NULL AND summary IS NULL
      ORDER BY body_fetched_at DESC,id DESC LIMIT ?`).bind(MAX_SUMMARIES_PER_RUN).all<Target>()).results;
  }
}

async function issueTargets(db: D1Database, nowSeconds: number): Promise<IssueTarget[]> {
  const backoffFilter = (kind: string, idColumn: string) =>
    `NOT EXISTS(SELECT 1 FROM summary_backoff b WHERE b.kind='${kind}' AND b.target_id=${idColumn}
      AND b.attempts>=${SUMMARY_BACKOFF_MAX_ATTEMPTS} AND b.last_attempt>${nowSeconds - SUMMARY_BACKOFF_COOLDOWN_SECONDS})`;
  // The backoff filter needs migration 0018; until it is applied the query
  // degrades to the unfiltered selection (structured log) so the cron never
  // fails on the missing table. Hydration is shared by both branches.
  const selectBase = (withBackoff: boolean) =>
    `SELECT i.issue_id id,i.generation_id,i.cluster_key,i.title,i.category,0 archived,i.updated_at
    FROM issue_generation_issues i JOIN issue_generation_state state ON state.generation_id=i.generation_id
    WHERE state.singleton=1 AND i.briefing_data IS NULL
      AND EXISTS(SELECT 1 FROM issue_generation_articles ia JOIN articles a ON a.id=ia.article_id
        WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key AND a.body IS NOT NULL)
      ${withBackoff ? "AND " + backoffFilter(SUMMARY_BACKOFF_KIND_ISSUE, "i.issue_id") : ""}
    UNION ALL
    SELECT a.issue_id,'' generation_id,a.cluster_key,a.title,a.category,1 archived,a.updated_at
    FROM archived_issues a WHERE a.briefing_data IS NULL
      AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN issue_generation_state s ON s.generation_id=c.generation_id
        WHERE s.singleton=1 AND c.issue_id=a.issue_id)
      AND EXISTS(SELECT 1 FROM archived_issue_articles ia JOIN articles x ON x.id=ia.article_id
        WHERE ia.issue_id=a.issue_id AND x.body IS NOT NULL)
      ${withBackoff ? "AND " + backoffFilter(SUMMARY_BACKOFF_KIND_ISSUE, "a.issue_id") : ""}
    ORDER BY updated_at DESC LIMIT ?`;
  const hydrate = async (issue: Omit<IssueTarget, "sources" | "related">): Promise<IssueTarget> => {
    const [sources, related] = await Promise.all([
      issue.archived
        ? db.prepare(`SELECT a.id,a.title,a.provider,substr(a.body,1,2000) body FROM archived_issue_articles ia
            JOIN articles a ON a.id=ia.article_id WHERE ia.issue_id=? AND a.body IS NOT NULL
            ORDER BY a.id LIMIT 4`).bind(issue.id).all<IssueSource>()
        : db.prepare(`SELECT a.id,a.title,a.provider,substr(a.body,1,2000) body FROM issue_generation_articles ia
            JOIN articles a ON a.id=ia.article_id WHERE ia.generation_id=? AND ia.cluster_key=? AND a.body IS NOT NULL
            ORDER BY a.id LIMIT 4`).bind(issue.generation_id, issue.cluster_key).all<IssueSource>(),
      issue.archived
        ? db.prepare(`SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles a
            WHERE a.category=? AND a.body IS NOT NULL AND a.id NOT IN
              (SELECT article_id FROM archived_issue_articles WHERE issue_id=?)
            ORDER BY a.fetched_at DESC,a.id DESC LIMIT 8`).bind(issue.category, issue.id).all<Omit<Article, "ai_generated">>()
        : db.prepare(`SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles a
            WHERE a.category=? AND a.body IS NOT NULL AND a.id NOT IN
              (SELECT article_id FROM issue_generation_articles WHERE generation_id=? AND cluster_key=?)
            ORDER BY a.fetched_at DESC,a.id DESC LIMIT 8`).bind(issue.category, issue.generation_id, issue.cluster_key).all<Omit<Article, "ai_generated">>(),
    ]);
    return { ...issue, sources: sources.results, related: related.results.map(item => ({ ...item, ai_generated: item.summary !== null })) };
  };
  try {
    const rows = await db.prepare(selectBase(true)).bind(MAX_SUMMARIES_PER_RUN).all<Omit<IssueTarget, "sources" | "related">>();
    return await Promise.all(rows.results.map(hydrate));
  } catch {
    console.warn(JSON.stringify({ event: "summary_backoff_unavailable", stage: "issue", reason: "migration_0018_pending" }));
    const rows = await db.prepare(selectBase(false)).bind(MAX_SUMMARIES_PER_RUN).all<Omit<IssueTarget, "sources" | "related">>();
    return await Promise.all(rows.results.map(hydrate));
  }
}

async function generateArticleSummary(env: Env, target: Target, month: string, nowSeconds: number, capMicros: number): Promise<"generated" | "skipped" | "budget_cap"> {
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds, capMicros);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "summary_budget_cap", kind: "article" }));
    return "budget_cap";
  }
  let result: Awaited<ReturnType<typeof generateSummary>>;
  try {
    result = await generateSummary(env, target.body, "article", reservation.amount);
  } catch {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ARTICLE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "article", reason: "provider_failure" }));
    return "skipped";
  }
  if (!result.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ARTICLE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(result));
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "article", reason: result.kind, billing: result.billing }));
    return "skipped";
  }
  if (result.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ARTICLE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, result.costMicros);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "article", reason: "provider_cost_exceeded_reservation" }));
    return "skipped";
  }
  await env.DB.prepare("UPDATE articles SET summary=?,summary_model=? WHERE id=? AND summary IS NULL")
    .bind(result.result.summary, result.result.model, target.id).run();
  await clearSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ARTICLE, target.id);
  await settleSummaryBudget(env.DB, reservation, result.costMicros);
  return "generated";
}

async function generateIssueBriefing(env: Env, issue: IssueTarget, month: string, nowSeconds: number, capMicros: number): Promise<"generated" | "skipped" | "budget_cap"> {
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds, capMicros);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "summary_budget_cap", kind: "issue" }));
    return "budget_cap";
  }
  const input = JSON.stringify({ issue: { id: issue.id, title: issue.title, category: issue.category }, sources: issue.sources,
    related_candidates: issue.related.map(({ id, title, provider }) => ({ id, title, provider })) });
  let generated: Awaited<ReturnType<typeof generateIssueBriefingAI>>;
  try {
    generated = await generateIssueBriefingAI(env, input, issue.sources.map(source => source.id), issue.related.map(item => item.id), reservation.amount);
  } catch {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ISSUE, issue.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "issue", reason: "provider_failure" }));
    return "skipped";
  }
  if (!generated.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ISSUE, issue.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(generated));
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "issue", reason: generated.kind, billing: generated.billing }));
    return "skipped";
  }
  if (generated.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ISSUE, issue.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, generated.costMicros);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "issue", reason: "provider_cost_exceeded_reservation" }));
    return "skipped";
  }
  const relatedIds = new Set(generated.output.related_refs);
  const briefing: BriefingData = { body: generated.output.body, unconfirmed: generated.output.unconfirmed,
    perspectives: generated.output.perspectives, related: issue.related.filter(item => relatedIds.has(item.id)) };
  if (issue.archived) {
    await env.DB.prepare("UPDATE archived_issues SET summary=?,summary_model=?,briefing_data=? WHERE issue_id=? AND briefing_data IS NULL")
      .bind(generated.output.summary, generated.model, JSON.stringify(briefing), issue.id).run();
  } else {
    await env.DB.prepare(`UPDATE issue_generation_issues SET summary=?,summary_model=?,briefing_data=?
      WHERE generation_id=? AND issue_id=? AND briefing_data IS NULL`)
      .bind(generated.output.summary, generated.model, JSON.stringify(briefing), issue.generation_id, issue.id).run();
  }
  await settleSummaryBudget(env.DB, reservation, generated.costMicros);
  await clearSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ISSUE, issue.id);
  return "generated";
}

export type SummaryMetrics = { generated: number; skipped: number; spentMicros: number; capMicros: number };

export async function generatePendingSummaries(env: Env, nowSeconds: number): Promise<SummaryMetrics> {
  const month = utcMonth(nowSeconds);
  const capMicros = configuredCapMicros(env);
  const metrics: SummaryMetrics = { generated: 0, skipped: 0, spentMicros: 0, capMicros };
  for (const item of await articleTargets(env.DB, nowSeconds)) {
    const result = await generateArticleSummary(env, item, month, nowSeconds, capMicros);
    if (result === "generated") metrics.generated += 1;
    else metrics.skipped += 1;
  }
  for (const item of await issueTargets(env.DB, nowSeconds)) {
    const result = await generateIssueBriefing(env, item, month, nowSeconds, capMicros);
    if (result === "generated") metrics.generated += 1;
    else metrics.skipped += 1;
  }
  const budget = await env.DB.prepare("SELECT spent_micros FROM summary_budget WHERE month=?").bind(month).first<{ spent_micros: number }>();
  metrics.spentMicros = budget?.spent_micros ?? 0;
  return metrics;
}
