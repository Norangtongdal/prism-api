import { generateIssueBriefingAI, generateIssueChangeNoteAI, generateSummary, settleCharge, type ProviderFailureResult } from "./openrouter";
import { utcMonth } from "../core/summaries";
import { hasRelatedTitle } from "../core/related";
import type { BriefingDraft } from "../core/briefing";
import type { Article, BriefingData, Env } from "../types";

function publicImpactFields(draft: BriefingDraft) {
  return {
    impacts: draft.impacts,
    impact_evidence: (draft.impact_evidence ?? []).map(({ situation, role_ref, change_ref, worry_ref, unknown_ref,
      role_anchor, change_anchor, worry_anchor, unknown_anchor }) => ({
      situation, kind: "source_attributed" as const, source_refs: [role_ref],
      change_refs: change_ref === null ? [] : [change_ref], worry_refs: worry_ref === null ? [] : [worry_ref],
      unknown_refs: unknown_ref === null ? [] : [unknown_ref],
      anchors: { role: role_anchor!, change: change_anchor ?? null, worry: worry_anchor ?? null, unknown: unknown_anchor ?? null },
    })),
    applies_to: draft.applies_to,
  };
}

const CONSERVATIVE_ATTEMPT_COST_MICROS = 20_000;
const CONSERVATIVE_RETRY_COST_MICROS = 40_000;
const RESERVATION_LEASE_SECONDS = 120;
// Limit whole targets before dispatch. Two articles may each send twice
// (Retry-After); two crawled issues and one team issue may each send a primary
// briefing and a public-only impact request. Together: at most 10 fetches.
const MAX_SUMMARIES_PER_RUN = 2; // per pool: articles and crawled issues
// Article-level AI stages (article summaries, rewrite reports, rewrites) only
// consider articles whose body was fetched inside this rolling window. The
// dedicated AI cron would otherwise start draining the pre-existing
// unprocessed backlog as soon as its throughput exceeds the hourly inflow;
// the user decision is to generate AI output for newly ingested articles only.
// Six hours spans 36 scheduled AI executions (six per hour: five AI-only runs
// plus the hourly ingestion run), long enough for a transient provider failure
// to clear, and every article older than the window — including the backlog
// that predates this change — is never selected again.
export const ARTICLE_AI_RECENCY_WINDOW_SECONDS = 6 * 3600;
// Issue-level AI stages (issue briefings, change notes) follow the same "new
// content only" rule: an issue is recent when its newest member article body
// was fetched inside this window. The issue row's `updated_at` is not usable —
// every hourly rebuild rewrites it (stagedIssue/stagedCarriedIssue), so a
// no-change rebuild looks as fresh as a new source. Kept as its own constant so
// the article and issue windows can diverge; both start at 6 hours, which is
// what keeps an issue eligible across the six AI executions per hour that
// follow its newest source.
export const ISSUE_AI_RECENCY_WINDOW_SECONDS = 6 * 3600;
// Backoff: a target that failed this many consecutive provider attempts is
// skipped until its last attempt is older than the cooldown, then retried
// (one attempt per cooldown period) so failures never starve other targets
// and never loop hourly. Exported so the rewrite pipeline shares one source.
export const SUMMARY_BACKOFF_MAX_ATTEMPTS = 5;
export const SUMMARY_BACKOFF_COOLDOWN_SECONDS = 86_400;
const SUMMARY_BACKOFF_KIND_ARTICLE = "article";
const SUMMARY_BACKOFF_KIND_ISSUE = "issue";
const SUMMARY_BACKOFF_KIND_TEAM_ISSUE = "team_issue";
const SUMMARY_BACKOFF_KIND_CHANGE_NOTE = "change_note";
const MAX_CHANGE_NOTES_PER_RUN = 2;
// Team issues are admin-created and few, so the per-run cap is deliberately
// smaller than the crawler issue cap. They are not subject to the crawler
// recency window: a published team issue without a briefing stays eligible
// until it is generated or its backoff cooldown suppresses it.
const MAX_TEAM_BRIEFINGS_PER_RUN = 1;
// Source titles per update group fed to the change-note prompt (kept small on purpose).
const CHANGE_NOTE_SOURCES_PER_GROUP = 4;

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
type IssueSource = { id: number; title: string; provider: string; body: string; summary: string | null };
type IssueCandidate = Article;
type IssueTarget = { id: number; generation_id: string; cluster_key: string; title: string; category: string; archived: boolean; sources: IssueSource[]; related: IssueCandidate[] };
type TeamBriefingSource = { id: number; title: string; provider: string };
type TeamBriefingTarget = { id: number; title: string; category: string; summary: string; body: string; sources: TeamBriefingSource[] };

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
  const since = nowSeconds - ARTICLE_AI_RECENCY_WINDOW_SECONDS;
  try {
    return (await db.prepare(`SELECT id,substr(body,1,12000) body FROM articles WHERE body IS NOT NULL AND summary IS NULL
      AND body_fetched_at>=?
      AND NOT EXISTS(SELECT 1 FROM summary_backoff b WHERE b.kind='${SUMMARY_BACKOFF_KIND_ARTICLE}' AND b.target_id=articles.id
        AND b.attempts>=? AND b.last_attempt>?)
      ORDER BY body_fetched_at DESC,id DESC LIMIT ?`).bind(since, SUMMARY_BACKOFF_MAX_ATTEMPTS, nowSeconds - SUMMARY_BACKOFF_COOLDOWN_SECONDS, MAX_SUMMARIES_PER_RUN).all<Target>()).results;
  } catch {
    console.warn(JSON.stringify({ event: "summary_backoff_unavailable", stage: "article", reason: "migration_0018_pending" }));
    return (await db.prepare(`SELECT id,substr(body,1,12000) body FROM articles WHERE body IS NOT NULL AND summary IS NULL
      AND body_fetched_at>=?
      ORDER BY body_fetched_at DESC,id DESC LIMIT ?`).bind(since, MAX_SUMMARIES_PER_RUN).all<Target>()).results;
  }
}

async function issueTargets(db: D1Database, nowSeconds: number): Promise<IssueTarget[]> {
  const since = nowSeconds - ISSUE_AI_RECENCY_WINDOW_SECONDS;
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
        WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key AND a.body IS NOT NULL
          AND a.body_fetched_at>=?)
      ${withBackoff ? "AND " + backoffFilter(SUMMARY_BACKOFF_KIND_ISSUE, "i.issue_id") : ""}
    UNION ALL
    SELECT a.issue_id,'' generation_id,a.cluster_key,a.title,a.category,1 archived,a.updated_at
    FROM archived_issues a WHERE a.briefing_data IS NULL
      AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN issue_generation_state s ON s.generation_id=c.generation_id
        WHERE s.singleton=1 AND c.issue_id=a.issue_id)
      AND EXISTS(SELECT 1 FROM archived_issue_articles ia JOIN articles x ON x.id=ia.article_id
        WHERE ia.issue_id=a.issue_id AND x.body IS NOT NULL AND x.body_fetched_at>=?)
      ${withBackoff ? "AND " + backoffFilter(SUMMARY_BACKOFF_KIND_ISSUE, "a.issue_id") : ""}
    ORDER BY updated_at DESC LIMIT ?`;
  const hydrate = async (issue: Omit<IssueTarget, "sources" | "related">): Promise<IssueTarget> => {
    const [sources, related] = await Promise.all([
      issue.archived
        ? db.prepare(`SELECT a.id,a.title,a.provider,a.summary,substr(a.body,1,2000) body FROM archived_issue_articles ia
            JOIN articles a ON a.id=ia.article_id WHERE ia.issue_id=? AND a.body IS NOT NULL
            ORDER BY a.id LIMIT 4`).bind(issue.id).all<IssueSource>()
        : db.prepare(`SELECT a.id,a.title,a.provider,a.summary,substr(a.body,1,2000) body FROM issue_generation_articles ia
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
    const titles = [issue.title, ...sources.results.map(source => source.title)];
    return { ...issue, sources: sources.results, related: related.results
      .filter(item => hasRelatedTitle(item.title, titles))
      .map(item => ({ ...item, ai_generated: item.summary !== null })) };
  };
  try {
    const rows = await db.prepare(selectBase(true)).bind(since, since, MAX_SUMMARIES_PER_RUN).all<Omit<IssueTarget, "sources" | "related">>();
    return await Promise.all(rows.results.map(hydrate));
  } catch {
    console.warn(JSON.stringify({ event: "summary_backoff_unavailable", stage: "issue", reason: "migration_0018_pending" }));
    const rows = await db.prepare(selectBase(false)).bind(since, since, MAX_SUMMARIES_PER_RUN).all<Omit<IssueTarget, "sources" | "related">>();
    return await Promise.all(rows.results.map(hydrate));
  }
}

// Published team issues reuse the crawler briefing path: same prompt/schema,
// same monthly reservation ledger, same backoff table. The only differences are
// the target table, the admin-written summary/body as extra prompt context, and
// the empty related-candidate set (team issues have no crawl pool). The select
// degrades to an empty list until migration 0027 adds `briefing_data`, so the
// cron keeps running between deploy and migration application.
async function teamIssueTargets(db: D1Database, nowSeconds: number): Promise<TeamBriefingTarget[]> {
  const backoff = `NOT EXISTS(SELECT 1 FROM summary_backoff b WHERE b.kind='${SUMMARY_BACKOFF_KIND_TEAM_ISSUE}' AND b.target_id=team_issues.id
    AND b.attempts>=${SUMMARY_BACKOFF_MAX_ATTEMPTS} AND b.last_attempt>${nowSeconds - SUMMARY_BACKOFF_COOLDOWN_SECONDS})`;
  try {
    const rows = await db.prepare(`SELECT id,title,category,summary,body FROM team_issues
      WHERE status='published' AND briefing_data IS NULL AND ${backoff}
      ORDER BY updated_at DESC,id DESC LIMIT ?`).bind(MAX_TEAM_BRIEFINGS_PER_RUN)
      .all<Omit<TeamBriefingTarget, "sources">>();
    return await Promise.all(rows.results.map(async row => {
      const sources = await db.prepare(`SELECT article_id id,title,provider FROM team_issue_sources
        WHERE issue_id=? ORDER BY position LIMIT 8`).bind(row.id).all<TeamBriefingSource>();
      return { ...row, sources: sources.results };
    }));
  } catch {
    console.warn(JSON.stringify({ event: "team_briefing_unavailable", reason: "migration_0027_pending" }));
    return [];
  }
}

async function generateTeamIssueBriefing(env: Env, target: TeamBriefingTarget, month: string, nowSeconds: number, capMicros: number): Promise<"generated" | "skipped" | "budget_cap"> {
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds, capMicros);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "summary_budget_cap", kind: "team_issue" }));
    return "budget_cap";
  }
  const input = JSON.stringify({
    issue: { id: target.id, title: target.title, category: target.category },
    team_summary: target.summary,
    team_body: target.body,
    sources: target.sources,
    related_candidates: [],
  });
  let generated: Awaited<ReturnType<typeof generateIssueBriefingAI>>;
  try {
    generated = await generateIssueBriefingAI(env, input, target.sources.map(source => source.id), [], reservation.amount, target.sources);
  } catch {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_TEAM_ISSUE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "team_issue", issue_id: target.id, reason: "provider_failure" }));
    return "skipped";
  }
  if (!generated.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_TEAM_ISSUE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(generated));
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "team_issue", issue_id: target.id, reason: generated.kind, stage_reason: generated.stageReason ?? null, billing: generated.billing }));
    return "skipped";
  }
  if (generated.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_TEAM_ISSUE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, generated.costMicros);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "team_issue", issue_id: target.id, reason: "provider_cost_exceeded_reservation" }));
    return "skipped";
  }
  const briefing: BriefingData = { body: generated.output.body, unconfirmed: generated.output.unconfirmed,
    input_source_ids: target.sources.map(source => source.id),
    perspectives: generated.output.perspectives, concerns: generated.output.concerns, related: [],
    question: generated.output.question, facts: generated.output.facts,
    ...publicImpactFields(generated.output), thought_start: generated.output.thought_start };
  const result = await env.DB.prepare(`UPDATE team_issues SET briefing_data=?,briefing_model=?
    WHERE id=? AND status='published' AND briefing_data IS NULL`)
    .bind(JSON.stringify(briefing), generated.model, target.id).run();
  await settleSummaryBudget(env.DB, reservation, generated.costMicros);
  if (!result.meta.changes) {
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "team_issue", issue_id: target.id, reason: "stale_target" }));
    return "skipped";
  }
  await clearSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_TEAM_ISSUE, target.id);
  return "generated";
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
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "article", target_id: target.id, reason: "provider_failure" }));
    return "skipped";
  }
  if (!result.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ARTICLE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(result));
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "article", target_id: target.id, reason: result.kind, stage_reason: result.stageReason ?? null, billing: result.billing }));
    return "skipped";
  }
  if (result.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ARTICLE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, result.costMicros);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "article", target_id: target.id, reason: "provider_cost_exceeded_reservation" }));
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
  const input = JSON.stringify({ issue: { id: issue.id, title: issue.title, category: issue.category },
    sources: issue.sources.map(({ id, title, provider, body }) => ({ id, title, provider, body })),
    related_candidates: issue.related.map(({ id, title, provider }) => ({ id, title, provider })) });
  let generated: Awaited<ReturnType<typeof generateIssueBriefingAI>>;
  try {
    generated = await generateIssueBriefingAI(env, input, issue.sources.map(source => source.id), issue.related.map(item => item.id), reservation.amount, issue.sources);
  } catch {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ISSUE, issue.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "issue", issue_id: issue.id, reason: "provider_failure" }));
    return "skipped";
  }
  if (!generated.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ISSUE, issue.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(generated));
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "issue", issue_id: issue.id, reason: generated.kind, stage_reason: generated.stageReason ?? null, billing: generated.billing }));
    return "skipped";
  }
  if (generated.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_ISSUE, issue.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, generated.costMicros);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "issue", issue_id: issue.id, reason: "provider_cost_exceeded_reservation" }));
    return "skipped";
  }
  const relatedIds = new Set(generated.output.related_refs);
  const briefing: BriefingData = { body: generated.output.body, unconfirmed: generated.output.unconfirmed,
    input_source_ids: issue.sources.map(source => source.id),
    perspectives: generated.output.perspectives, concerns: generated.output.concerns, related: issue.related.filter(item => relatedIds.has(item.id)),
    question: generated.output.question, facts: generated.output.facts,
    ...publicImpactFields(generated.output), thought_start: generated.output.thought_start };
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

/// The update marker: the crawl hour of the issue's newest source. Equal to the hour bucket the
/// 업데이트 이력 groups by (API `updateHistory`), so a new marker means a new update entry.
export function changeNoteMarker(latestFetchedAt: number): number {
  return Math.floor(latestFetchedAt / 3600);
}

type ChangeNoteTarget = { id: number; generation_id: string; cluster_key: string; title: string; category: string; archived: boolean; latest_fetched: number };

// Latest-update note selection (DEC-261119-article-image-change-note-6a4e): an issue is due only
// when its newest source hour is newer than the stored marker. Identical crawls never re-trigger.
async function changeNoteTargets(db: D1Database, nowSeconds: number): Promise<ChangeNoteTarget[]> {
  const since = nowSeconds - ISSUE_AI_RECENCY_WINDOW_SECONDS;
  const liveLatest = `(SELECT MAX(a.fetched_at) FROM issue_generation_articles ia JOIN articles a ON a.id=ia.article_id
    WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key)`;
  const archivedLatest = `(SELECT MAX(a.fetched_at) FROM archived_issue_articles ia JOIN articles a ON a.id=ia.article_id
    WHERE ia.issue_id=x.issue_id)`;
  // Same "new content only" rule as briefings: only an issue whose newest member
  // body was fetched inside the issue recency window is due.
  const liveLatestBody = `(SELECT MAX(a.body_fetched_at) FROM issue_generation_articles ia JOIN articles a ON a.id=ia.article_id
    WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key)`;
  const archivedLatestBody = `(SELECT MAX(a.body_fetched_at) FROM archived_issue_articles ia JOIN articles a ON a.id=ia.article_id
    WHERE ia.issue_id=x.issue_id)`;
  const backoff = (idColumn: string) =>
    `NOT EXISTS(SELECT 1 FROM summary_backoff b WHERE b.kind='${SUMMARY_BACKOFF_KIND_CHANGE_NOTE}' AND b.target_id=${idColumn}
      AND b.attempts>=${SUMMARY_BACKOFF_MAX_ATTEMPTS} AND b.last_attempt>${nowSeconds - SUMMARY_BACKOFF_COOLDOWN_SECONDS})`;
  const rows = await db.prepare(`SELECT * FROM (
      SELECT i.issue_id id,i.generation_id,i.cluster_key,i.title,i.category,0 archived,${liveLatest} latest_fetched
      FROM issue_generation_issues i JOIN issue_generation_state state ON state.generation_id=i.generation_id
      WHERE state.singleton=1 AND ${liveLatest} IS NOT NULL
        AND ${liveLatestBody}>=?
        AND NOT EXISTS(SELECT 1 FROM issue_change_notes n WHERE n.issue_id=i.issue_id AND n.marker>=CAST(${liveLatest}/3600 AS INTEGER))
        AND ${backoff("i.issue_id")}
      UNION ALL
      SELECT x.issue_id,'' generation_id,x.cluster_key,x.title,x.category,1 archived,${archivedLatest} latest_fetched
      FROM archived_issues x
      WHERE ${archivedLatest} IS NOT NULL
        AND ${archivedLatestBody}>=?
        AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN issue_generation_state s ON s.generation_id=c.generation_id
          WHERE s.singleton=1 AND c.issue_id=x.issue_id)
        AND NOT EXISTS(SELECT 1 FROM issue_change_notes n WHERE n.issue_id=x.issue_id AND n.marker>=CAST(${archivedLatest}/3600 AS INTEGER))
        AND ${backoff("x.issue_id")}
    ) ORDER BY latest_fetched DESC LIMIT ?`).bind(since, since, MAX_CHANGE_NOTES_PER_RUN).all<ChangeNoteTarget>();
  return rows.results;
}

// Source titles grouped by update hour: the newest hour's sources are the "latest update", the
// rest are the earlier context. Titles only; article bodies are never sent for this note.
async function changeNoteInput(db: D1Database, target: ChangeNoteTarget): Promise<string> {
  const rows = await (target.archived
    ? db.prepare(`SELECT a.title,a.fetched_at FROM archived_issue_articles ia JOIN articles a ON a.id=ia.article_id
        WHERE ia.issue_id=? ORDER BY a.fetched_at DESC,a.id DESC LIMIT 12`).bind(target.id)
    : db.prepare(`SELECT a.title,a.fetched_at FROM issue_generation_articles ia JOIN articles a ON a.id=ia.article_id
        WHERE ia.generation_id=? AND ia.cluster_key=? ORDER BY a.fetched_at DESC,a.id DESC LIMIT 12`).bind(target.generation_id, target.cluster_key)
  ).all<{ title: string; fetched_at: number }>();
  const latestMarker = changeNoteMarker(target.latest_fetched);
  const latest = rows.results.filter(row => changeNoteMarker(row.fetched_at) === latestMarker).map(row => row.title);
  const earlier = rows.results.filter(row => changeNoteMarker(row.fetched_at) !== latestMarker).map(row => row.title);
  return JSON.stringify({
    issue: { title: target.title, category: target.category },
    latest_update_sources: latest.slice(0, CHANGE_NOTE_SOURCES_PER_GROUP),
    earlier_sources: earlier.slice(0, CHANGE_NOTE_SOURCES_PER_GROUP),
  });
}

// One change note per issue per update marker. Budget and failures follow generateIssueBriefing:
// reserve, call, settle with the real cost; a failure records a backoff attempt and stores nothing.
async function generateIssueChangeNote(env: Env, target: ChangeNoteTarget, month: string, nowSeconds: number, capMicros: number): Promise<"generated" | "skipped" | "budget_cap"> {
  const reservation = await reserveSummaryBudget(env.DB, month, nowSeconds, capMicros);
  if (!reservation) {
    console.warn(JSON.stringify({ event: "summary_budget_cap", kind: "change_note" }));
    return "budget_cap";
  }
  const input = await changeNoteInput(env.DB, target);
  let generated: Awaited<ReturnType<typeof generateIssueChangeNoteAI>>;
  try {
    generated = await generateIssueChangeNoteAI(env, input, reservation.amount);
  } catch {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_CHANGE_NOTE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, null);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "change_note", issue_id: target.id, reason: "provider_failure" }));
    return "skipped";
  }
  if (!generated.ok) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_CHANGE_NOTE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, settleCharge(generated));
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "change_note", issue_id: target.id, reason: generated.kind, stage_reason: generated.stageReason ?? null, billing: generated.billing }));
    return "skipped";
  }
  if (generated.costMicros > reservation.amount) {
    await recordSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_CHANGE_NOTE, target.id, nowSeconds);
    await settleSummaryBudget(env.DB, reservation, generated.costMicros);
    console.warn(JSON.stringify({ event: "summary_generation_skipped", kind: "change_note", issue_id: target.id, reason: "provider_cost_exceeded_reservation" }));
    return "skipped";
  }
  await env.DB.prepare(`INSERT INTO issue_change_notes(issue_id,change_note,change_note_model,marker,generated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(issue_id) DO UPDATE SET change_note=excluded.change_note,change_note_model=excluded.change_note_model,
    marker=excluded.marker,generated_at=excluded.generated_at`)
    .bind(target.id, generated.output.change_note || null, generated.output.change_note ? generated.model : null,
      changeNoteMarker(target.latest_fetched), nowSeconds).run();
  await settleSummaryBudget(env.DB, reservation, generated.costMicros);
  await clearSummaryAttempt(env.DB, SUMMARY_BACKOFF_KIND_CHANGE_NOTE, target.id);
  return "generated";
}

export type SummaryMetrics = { generated: number; skipped: number; spentMicros: number; capMicros: number };

// Separate scheduled pass (run after the summaries): it shares the same monthly ledger and cap, but
// keeping it out of generatePendingSummaries leaves the summary/briefing contract unchanged.
export async function generatePendingChangeNotes(env: Env, nowSeconds: number): Promise<{ generated: number; skipped: number }> {
  const month = utcMonth(nowSeconds);
  const capMicros = configuredCapMicros(env);
  const counts = { generated: 0, skipped: 0 };
  for (const item of await changeNoteTargets(env.DB, nowSeconds)) {
    const result = await generateIssueChangeNote(env, item, month, nowSeconds, capMicros);
    if (result === "generated") counts.generated += 1;
    else counts.skipped += 1;
  }
  return counts;
}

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
  for (const item of await teamIssueTargets(env.DB, nowSeconds)) {
    const result = await generateTeamIssueBriefing(env, item, month, nowSeconds, capMicros);
    if (result === "generated") metrics.generated += 1;
    else metrics.skipped += 1;
  }

  const budget = await env.DB.prepare("SELECT spent_micros FROM summary_budget WHERE month=?").bind(month).first<{ spent_micros: number }>();
  metrics.spentMicros = budget?.spent_micros ?? 0;
  return metrics;
}
