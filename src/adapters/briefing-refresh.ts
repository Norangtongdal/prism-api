//! One-time bounded refresh of the twenty most recent published briefings.
//!
//! The briefing contract changed after those caches were generated (today's
//! question in the "-ㄹ까요?" form, two narrative 30초 상황 정리 paragraphs,
//! stakeholder impact chips), and the scheduled AI stages intentionally never
//! revisit them: issue briefings are only targeted while their newest member
//! article body was fetched inside `ISSUE_AI_RECENCY_WINDOW_SECONDS`, and the
//! admin regenerate action clears the cache in the hope that the cron retries.
//! This module is the bounded, allowlisted alternative: it resolves exactly the
//! frozen ids below, generates with the current prompt/validator, and writes the
//! briefing columns only.
//!
//! Selection rule (deterministic, read-only preview `scripts/briefing-refresh-preview.sql`):
//! a briefing is public when its cached `briefing_data` is non-null on the
//! singleton live generation, on an archived issue that no live row shadows, or
//! on a published team issue. Public briefings are ordered by the newest
//! member/source article `articles.fetched_at` DESC, then issue id DESC; the
//! first 20 ids were frozen on 2026-11-26 from a read-only production preview.
//! `updated_at` is deliberately not the key: every hourly rebuild rewrites it.
//!
//! Operational constraints kept from the pipeline:
//! - only the listed ids are read or written; every other row, and every
//!   non-briefing column (`summary`, `summary_model`, comments, saves, …) is left
//!   untouched;
//! - the write is conditional on the briefing value that was read before
//!   generation, so a concurrent regeneration is never overwritten;
//! - the shared UTC-month reservation ledger and its cap apply, and the
//!   conservative ceiling is one `CONSERVATIVE_RETRY_COST_MICROS` reservation per
//!   id (20 ids × $0.04 = $0.80; a rejected or failed attempt settles by class);
//! - a failure stores nothing, so the previous cache stays readable.
import { meetsBriefingRefreshContract } from "../core/briefing";
import { generateIssueBriefingAI, settleCharge } from "./openrouter";
import { configuredCapMicros, reserveSummaryBudget, settleSummaryBudget } from "./summaries";
import { utcMonth } from "../core/summaries";
import type { Article, BriefingData, Env } from "../types";

// Frozen 2026-11-26, recency DESC then id DESC: 8377, 8314, 8270, 8237, 8248,
// 8195, 8284, 8262, 8142, 8126, 8114, 8102, 8161, 8089, 8186, 8131, 8111, 8082,
// 7972, 8018. Re-derive the order with the preview script before reusing this
// list for a different date.
export const BRIEFING_REFRESH_ISSUE_IDS: readonly number[] = [
  8377, 8314, 8270, 8237, 8248, 8195, 8284, 8262, 8142, 8126,
  8114, 8102, 8161, 8089, 8186, 8131, 8111, 8082, 7972, 8018,
];

type RefreshSource = { id: number; title: string; provider: string; body: string };

type RefreshTarget = {
  id: number;
  archived: boolean;
  generation_id: string;
  cluster_key: string;
  title: string;
  category: string;
  previous: string;
  sources: RefreshSource[];
  related: Article[];
};

export type BriefingRefreshOutcome = "generated" | "skipped" | "budget_cap" | "absent";
export type BriefingRefreshRow = { issue_id: number; outcome: BriefingRefreshOutcome; cost_micros: number | null; reason: string | null };

// One id at a time: live generation first (it wins on public reads), then the
// archive. The queries mirror `issueTargets`/`hydrate` in summaries.ts, with the
// recency, backoff and null-cache filters removed because the ids are frozen.
async function refreshTarget(db: D1Database, id: number): Promise<RefreshTarget | null> {
  const live = await db.prepare(`SELECT i.generation_id,i.cluster_key,i.title,i.category,i.briefing_data
    FROM issue_generation_issues i JOIN issue_generation_state s ON s.generation_id=i.generation_id
    WHERE s.singleton=1 AND i.issue_id=? AND i.briefing_data IS NOT NULL`).bind(id)
    .first<{ generation_id: string; cluster_key: string; title: string; category: string; briefing_data: string }>();
  const row = live ?? await db.prepare(`SELECT '' generation_id,cluster_key,title,category,briefing_data
    FROM archived_issues WHERE issue_id=? AND briefing_data IS NOT NULL`).bind(id)
    .first<{ generation_id: string; cluster_key: string; title: string; category: string; briefing_data: string }>();
  if (!row) return null;
  const archived = !live;
  const sources = await (archived
    ? db.prepare(`SELECT a.id,a.title,a.provider,substr(a.body,1,2000) body FROM archived_issue_articles ia
        JOIN articles a ON a.id=ia.article_id WHERE ia.issue_id=? AND a.body IS NOT NULL ORDER BY a.id LIMIT 4`).bind(id)
    : db.prepare(`SELECT a.id,a.title,a.provider,substr(a.body,1,2000) body FROM issue_generation_articles ia
        JOIN articles a ON a.id=ia.article_id WHERE ia.generation_id=? AND ia.cluster_key=? AND a.body IS NOT NULL
        ORDER BY a.id LIMIT 4`).bind(row.generation_id, row.cluster_key)
  ).all<RefreshSource>();
  const related = await (archived
    ? db.prepare(`SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles a
        WHERE a.category=? AND a.body IS NOT NULL AND a.id NOT IN (SELECT article_id FROM archived_issue_articles WHERE issue_id=?)
        ORDER BY a.fetched_at DESC,a.id DESC LIMIT 8`).bind(row.category, id)
    : db.prepare(`SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles a
        WHERE a.category=? AND a.body IS NOT NULL AND a.id NOT IN
          (SELECT article_id FROM issue_generation_articles WHERE generation_id=? AND cluster_key=?)
        ORDER BY a.fetched_at DESC,a.id DESC LIMIT 8`).bind(row.category, row.generation_id, row.cluster_key)
  ).all<Omit<Article, "ai_generated">>();
  return {
    id, archived, generation_id: row.generation_id, cluster_key: row.cluster_key, title: row.title, category: row.category,
    previous: row.briefing_data, sources: sources.results,
    related: related.results.map(item => ({ ...item, ai_generated: item.summary !== null })),
  };
}

// Writes only the briefing column (`briefing_model` exists for team issues only,
// so the crawler rows keep their existing shape) and only while the row still
// holds the value that was read before generation. A zero-change result means
// another run or an admin action changed the row meanwhile, so the newer value
// is kept.
async function storeBriefing(db: D1Database, target: RefreshTarget, data: BriefingData): Promise<boolean> {
  const result = target.archived
    ? await db.prepare("UPDATE archived_issues SET briefing_data=? WHERE issue_id=? AND briefing_data IS ?")
      .bind(JSON.stringify(data), target.id, target.previous).run()
    : await db.prepare("UPDATE issue_generation_issues SET briefing_data=? WHERE generation_id=? AND issue_id=? AND briefing_data IS ?")
      .bind(JSON.stringify(data), target.generation_id, target.id, target.previous).run();
  return result.meta.changes > 0;
}

async function refreshOne(env: Env, id: number, month: string, nowSeconds: number, capMicros: number): Promise<BriefingRefreshRow> {
  const target = await refreshTarget(env.DB, id);
  if (!target) return { issue_id: id, outcome: "absent", cost_micros: null, reason: "no_cached_briefing" };
  // A second run, or a row the cron already regenerated, costs nothing.
  if (meetsBriefingRefreshContract(JSON.parse(target.previous) as unknown)) {
    return { issue_id: id, outcome: "skipped", cost_micros: 0, reason: "already_conformant" };
  }
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds, capMicros);
  if (!reservation) return { issue_id: id, outcome: "budget_cap", cost_micros: null, reason: "reservation_unavailable" };
  const input = JSON.stringify({
    issue: { id: target.id, title: target.title, category: target.category },
    sources: target.sources,
    related_candidates: target.related.map(({ id: relatedId, title, provider }) => ({ id: relatedId, title, provider })),
  });
  let generated: Awaited<ReturnType<typeof generateIssueBriefingAI>>;
  try {
    generated = await generateIssueBriefingAI(env, input, target.sources.map(source => source.id), target.related.map(item => item.id), reservation.amount);
  } catch {
    await settleSummaryBudget(env.DB, reservation, null);
    return { issue_id: id, outcome: "skipped", cost_micros: null, reason: "provider_failure" };
  }
  if (!generated.ok) {
    await settleSummaryBudget(env.DB, reservation, settleCharge(generated));
    return { issue_id: id, outcome: "skipped", cost_micros: settleCharge(generated), reason: generated.stageReason ?? generated.kind };
  }
  if (generated.costMicros > reservation.amount) {
    await settleSummaryBudget(env.DB, reservation, generated.costMicros);
    return { issue_id: id, outcome: "skipped", cost_micros: generated.costMicros, reason: "provider_cost_exceeded_reservation" };
  }
  const relatedIds = new Set(generated.output.related_refs);
  const briefing: BriefingData = {
    body: generated.output.body, unconfirmed: generated.output.unconfirmed,
    perspectives: generated.output.perspectives, concerns: generated.output.concerns,
    related: target.related.filter(item => relatedIds.has(item.id)),
    question: generated.output.question, facts: generated.output.facts, impacts: generated.output.impacts,
    applies_to: generated.output.applies_to, thought_start: generated.output.thought_start,
  };
  const stored = await storeBriefing(env.DB, target, briefing);
  await settleSummaryBudget(env.DB, reservation, generated.costMicros);
  return stored
    ? { issue_id: id, outcome: "generated", cost_micros: generated.costMicros, reason: null }
    : { issue_id: id, outcome: "skipped", cost_micros: generated.costMicros, reason: "stale_target" };
}

// Run once per approved window. Idempotent in scope: the same frozen ids are
// reread, so a second run replaces the same twenty briefings and never widens.
export async function refreshFrozenBriefings(env: Env, nowSeconds: number, ids: readonly number[] = BRIEFING_REFRESH_ISSUE_IDS): Promise<{ rows: BriefingRefreshRow[]; generated: number; costMicros: number }> {
  const month = utcMonth(nowSeconds);
  const capMicros = configuredCapMicros(env);
  const rows: BriefingRefreshRow[] = [];
  let costMicros = 0;
  for (const id of ids) {
    const row = await refreshOne(env, id, month, nowSeconds, capMicros);
    rows.push(row);
    costMicros += row.cost_micros ?? 0;
    console.info(JSON.stringify({
      event: "briefing_refresh", issue_id: row.issue_id, outcome: row.outcome,
      cost_micros: row.cost_micros, reason: row.reason,
    }));
  }
  return { rows, generated: rows.filter(row => row.outcome === "generated").length, costMicros };
}
