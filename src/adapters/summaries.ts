import { generateSummary } from "./openrouter";
import { utcMonth } from "../core/summaries";
import type { Env } from "../types";

const MONTHLY_CAP_MICROS = 20_000_000;
const CONSERVATIVE_ATTEMPT_COST_MICROS = 20_000;
const CONSERVATIVE_RETRY_COST_MICROS = 40_000;
const RESERVATION_LEASE_SECONDS = 120;
const MAX_SUMMARIES_PER_RUN = 4;

type Reservation = { month: string; amount: number; id: string };
type Target = { id: number; body: string };
type IssueTarget = { id: number; generation_id: string; body: string };

export async function reserveSummaryBudget(db: D1Database, month: string, nowSeconds: number): Promise<Reservation | null> {
  await db.prepare("INSERT OR IGNORE INTO summary_budget(month) VALUES(?)").bind(month).run();
  await db.prepare(`UPDATE summary_budget SET spent_micros=spent_micros+reserved_micros,reserved_micros=0,reserved_at=NULL,reservation_id=NULL
    WHERE month=? AND reserved_micros>0 AND reserved_at<?`).bind(month, nowSeconds - RESERVATION_LEASE_SECONDS).run();
  const id = crypto.randomUUID();
  const row = await db.prepare(`UPDATE summary_budget SET reserved_micros=CASE WHEN ?-spent_micros>=? THEN ? ELSE ? END,reserved_at=?,reservation_id=?
    WHERE month=? AND reserved_micros=0 AND spent_micros<=?-? RETURNING reserved_micros,reservation_id`)
    .bind(MONTHLY_CAP_MICROS, CONSERVATIVE_RETRY_COST_MICROS, CONSERVATIVE_RETRY_COST_MICROS, CONSERVATIVE_ATTEMPT_COST_MICROS, nowSeconds, id, month, MONTHLY_CAP_MICROS, CONSERVATIVE_ATTEMPT_COST_MICROS).first<{ reserved_micros: number; reservation_id: string }>();
  return row ? { month, amount: row.reserved_micros, id: row.reservation_id } : null;
}

export async function settleSummaryBudget(db: D1Database, reservation: Reservation, costMicros: number | null): Promise<void> {
  const charge = costMicros === null ? reservation.amount : Math.max(0, costMicros);
  await db.prepare(`UPDATE summary_budget SET reserved_micros=reserved_micros-?,reserved_at=NULL,reservation_id=NULL,spent_micros=spent_micros+?
    WHERE month=? AND reserved_micros>=? AND reservation_id=?`)
    .bind(reservation.amount, charge, reservation.month, reservation.amount, reservation.id).run();
}

async function articleTargets(db: D1Database): Promise<Target[]> {
  const rows = await db.prepare(`SELECT id,substr(body,1,12000) body FROM articles WHERE body IS NOT NULL AND summary IS NULL
    ORDER BY body_fetched_at DESC,id DESC LIMIT ?`).bind(MAX_SUMMARIES_PER_RUN).all<Target>();
  return rows.results;
}

async function issueTargets(db: D1Database): Promise<IssueTarget[]> {
  const rows = await db.prepare(`SELECT i.issue_id id,i.generation_id,(SELECT group_concat(selected.content,char(10)) FROM (
      SELECT a.title || ': ' || substr(a.body,1,3000) content FROM issue_generation_articles ia
      JOIN articles a ON a.id=ia.article_id WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key AND a.body IS NOT NULL ORDER BY a.id LIMIT 4
    ) selected) body FROM issue_generation_state state JOIN issue_generation_issues i ON i.generation_id=state.generation_id
    WHERE state.singleton=1 AND i.summary IS NULL
    AND EXISTS(SELECT 1 FROM issue_generation_articles ia JOIN articles a ON a.id=ia.article_id
      WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key AND a.body IS NOT NULL)
    ORDER BY i.updated_at DESC LIMIT ?`)
    .bind(MAX_SUMMARIES_PER_RUN).all<IssueTarget>();
  return rows.results;
}

async function generateAndStore(env: Env, target: Target | IssueTarget, table: "articles" | "issues", month: string, nowSeconds: number): Promise<"generated" | "skipped" | "budget_cap"> {
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds);
  if (!reservation) return "budget_cap";
  const kind = table === "articles" ? "article" : "issue";
  let result: Awaited<ReturnType<typeof generateSummary>>;
  try {
    result = await generateSummary(env, target.body, kind, reservation.amount);
  } catch {
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind, reason: "provider_failure" }));
    return "skipped";
  }
  if (!result.ok) {
    await settleSummaryBudget(env.DB, reservation, result.costMicros);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind, reason: result.kind }));
    return "skipped";
  }
  if (table === "articles") {
    await env.DB.prepare("UPDATE articles SET summary=?,summary_model=? WHERE id=? AND summary IS NULL")
      .bind(result.result.summary, result.result.model, target.id).run();
  } else {
    const issue = target as IssueTarget;
    await env.DB.prepare(`UPDATE issue_generation_issues SET summary=?,summary_model=?
      WHERE generation_id=? AND issue_id=? AND summary IS NULL`)
      .bind(result.result.summary, result.result.model, issue.generation_id, issue.id).run();
  }
  await settleSummaryBudget(env.DB, reservation, result.costMicros);
  return "generated";
}

export type SummaryMetrics = { generated: number; skipped: number; spentMicros: number; capMicros: number };

export async function generatePendingSummaries(env: Env, nowSeconds: number): Promise<SummaryMetrics> {
  const month = utcMonth(nowSeconds);
  const metrics: SummaryMetrics = { generated: 0, skipped: 0, spentMicros: 0, capMicros: MONTHLY_CAP_MICROS };
  for (const item of await articleTargets(env.DB)) {
    const result = await generateAndStore(env, item, "articles", month, nowSeconds);
    if (result === "generated") metrics.generated += 1;
    else metrics.skipped += 1;
  }
  for (const item of await issueTargets(env.DB)) {
    const result = await generateAndStore(env, item, "issues", month, nowSeconds);
    if (result === "generated") metrics.generated += 1;
    else metrics.skipped += 1;
  }
  const budget = await env.DB.prepare("SELECT spent_micros FROM summary_budget WHERE month=?").bind(month).first<{ spent_micros: number }>();
  metrics.spentMicros = budget?.spent_micros ?? 0;
  return metrics;
}
