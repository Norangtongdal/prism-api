import { handle, reply } from "./entry/router";
import { configuredRetentionDays, ingestDaum, pruneExpiredBodies } from "./adapters/daum-crawler";
import { backfillIssueArchive } from "./adapters/backfill";
import { refreshFrozenBriefings } from "./adapters/briefing-refresh";
import { rebuildIssueClusters } from "./adapters/issues";
import { generatePendingChangeNotes, generatePendingSummaries } from "./adapters/summaries";
import { generatePendingRewrites } from "./adapters/article-rewrites";
import { pruneExpiredAuthData } from "./adapters/auth";
import type { Env } from "./types";

// Local-only backfill trigger: intentionally absent from wrangler.jsonc
// triggers, so production crons can never fire it. Run locally with
// `wrangler dev --test-scheduled` and
// `curl "http://localhost:8787/__scheduled?cron=7+7+7+7+*"`.
const BACKFILL_CRON = "7 7 7 7 *";

// One-time frozen-briefing refresh trigger (src/adapters/briefing-refresh.ts):
// also absent from wrangler.jsonc, and gated on a flag that is likewise absent
// from the config. An approved window runs it with the local code against the
// production bindings, then never schedules it again.
const BRIEFING_REFRESH_CRON = "8 8 8 6 *";

// Dedicated AI-only stage cron: five runs per hour that generate pending
// summaries, briefings, rewrites and change notes without crawling, clustering
// or pruning. Per-run caps are unchanged, so this adds at most 5 x (8
// summary-stage + 4 rewrite + 2 change-note) provider calls per hour on top of
// the hourly run without touching the 50-subrequest ceiling of any single
// invocation.
//
// Minutes 10-50/10: `reserveSummaryBudget` grants one active reservation per
// month row (`reserved_micros=0` guard), so a run that starts at minute 0
// alongside the hourly ingestion run would collide on every stage and log
// `budget_cap` instead of generating. A run still active at the next ten-minute
// mark only makes its successor's reservations fail while both overlap (the
// successor counts those targets as skipped and stores nothing); the next free
// tick picks the still-recent targets up again because they stay inside the
// article recency window.
const AI_CRON = "10-50/10 * * * *";

function scheduledMetrics(kind: "ingest" | "ai"): Record<string, unknown> {
  return {
    event: "scheduled_run",
    kind,
    status: "running",
    bodyRowsPruned: 0,
    sessionsPruned: 0,
    authAttemptsPruned: 0,
    categories: {},
    failuresByType: {},
    clusters: 0,
    summaries: { generated: 0, skipped: 0 },
    rewrites: { reports: 0, rewrites: 0, skipped: 0 },
    changeNotes: { generated: 0, skipped: 0 },
    budget: { spentMicros: 0, capMicros: 0 },
  };
}

// Best-effort persistence shared by both scheduled kinds; a persist failure is
// logged and never fails the run.
async function persistScheduledRun(env: Env, startedAt: number, metrics: Record<string, unknown>): Promise<void> {
  try {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO scheduled_run_summaries(started_at,finished_at,status,summary_json) VALUES(?,?,?,?)`)
        .bind(startedAt, Math.floor(Date.now() / 1000), metrics.status, JSON.stringify(metrics)),
      env.DB.prepare(`DELETE FROM scheduled_run_summaries WHERE id NOT IN
        (SELECT id FROM scheduled_run_summaries ORDER BY finished_at DESC,id DESC LIMIT 100)`),
    ]);
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "unknown";
    console.warn(JSON.stringify({ event: "scheduled_run_summary_persist_failed", errorType }));
  }
}

async function scheduledIngestion(env: Env): Promise<void> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const startedAt = nowSeconds;
  const metrics = scheduledMetrics("ingest");
  try {
    metrics.bodyRowsPruned = await pruneExpiredBodies(env.DB, nowSeconds, configuredRetentionDays(env.ARTICLE_BODY_RETENTION_DAYS));
    const prunedAuth = await pruneExpiredAuthData(env.DB, nowSeconds);
    metrics.sessionsPruned = prunedAuth.sessions;
    metrics.authAttemptsPruned = prunedAuth.attempts;
    await ingestDaum(env, nowSeconds, crawl => {
      metrics.categories = crawl.categories;
      metrics.failuresByType = crawl.failures;
    });
    metrics.clusters = await rebuildIssueClusters(env.DB, nowSeconds);
    const summaries = await generatePendingSummaries(env, nowSeconds);
    metrics.summaries = { generated: summaries.generated, skipped: summaries.skipped };
    metrics.budget = { spentMicros: summaries.spentMicros, capMicros: summaries.capMicros };
    const rewrites = await generatePendingRewrites(env, nowSeconds);
    metrics.rewrites = { reports: rewrites.reports, rewrites: rewrites.rewrites, skipped: rewrites.skipped };
    metrics.changeNotes = await generatePendingChangeNotes(env, nowSeconds);
    metrics.status = "ok";
  } catch (error) {
    metrics.status = "failed";
    const failures = metrics.failuresByType as Record<string, number>;
    const errorType = error instanceof Error ? error.name : "unknown";
    failures[errorType] = (failures[errorType] ?? 0) + 1;
    throw error;
  } finally {
    console.info(JSON.stringify(metrics));
    await persistScheduledRun(env, startedAt, metrics);
  }
}

// AI-only scheduled pass: same stage order, shared ledger and per-run caps as
// the ingestion run, with no crawl, clustering or pruning. Target selection is
// limited to the article recency window so extra runs cannot drain the
// pre-existing backlog.
async function scheduledAiStages(env: Env): Promise<void> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const startedAt = nowSeconds;
  const metrics = scheduledMetrics("ai");
  try {
    const summaries = await generatePendingSummaries(env, nowSeconds);
    metrics.summaries = { generated: summaries.generated, skipped: summaries.skipped };
    metrics.budget = { spentMicros: summaries.spentMicros, capMicros: summaries.capMicros };
    const rewrites = await generatePendingRewrites(env, nowSeconds);
    metrics.rewrites = { reports: rewrites.reports, rewrites: rewrites.rewrites, skipped: rewrites.skipped };
    metrics.changeNotes = await generatePendingChangeNotes(env, nowSeconds);
    metrics.status = "ok";
  } catch (error) {
    metrics.status = "failed";
    const failures = metrics.failuresByType as Record<string, number>;
    const errorType = error instanceof Error ? error.name : "unknown";
    failures[errorType] = (failures[errorType] ?? 0) + 1;
    throw error;
  } finally {
    console.info(JSON.stringify(metrics));
    await persistScheduledRun(env, startedAt, metrics);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (error) {
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "request_failed", error: errorType }));
      return reply(request, env, 500, { error: "internal_error" });
    }
  },
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === BACKFILL_CRON) {
      // Defense in depth: the backfill cron is never registered in
      // wrangler.jsonc, and this flag is never set there either — a local
      // verification run passes `--var PRISM_BACKFILL_LOCAL:1`.
      if (env.PRISM_BACKFILL_LOCAL !== "1") {
        console.info(JSON.stringify({ event: "issue_archive_backfill_skipped", reason: "backfill_flag_absent" }));
        return;
      }
      ctx.waitUntil(backfillIssueArchive(env.DB).then(metrics => {
        console.info(JSON.stringify({ event: "issue_archive_backfill", status: "ok", ...metrics }));
      }).catch(error => {
        const errorType = error instanceof Error ? error.name : "unknown";
        console.error(JSON.stringify({ event: "issue_archive_backfill_failed", error: errorType }));
        throw error;
      }));
      return;
    }
    if (event.cron === BRIEFING_REFRESH_CRON) {
      // Same defense in depth as the backfill trigger: the cron is never
      // registered and this flag is never set in wrangler.jsonc, so an approved
      // window must pass `--var PRISM_BRIEFING_REFRESH_LOCAL:1` explicitly.
      if (env.PRISM_BRIEFING_REFRESH_LOCAL !== "1") {
        console.info(JSON.stringify({ event: "briefing_refresh_skipped", reason: "refresh_flag_absent" }));
        return;
      }
      const nowSeconds = Math.floor(Date.now() / 1000);
      ctx.waitUntil(refreshFrozenBriefings(env, nowSeconds).then(result => {
        console.info(JSON.stringify({
          event: "briefing_refresh_run", status: "ok", generated: result.generated,
          cost_micros: result.costMicros, rows: result.rows.length,
        }));
      }).catch(error => {
        const errorType = error instanceof Error ? error.name : "unknown";
        console.error(JSON.stringify({ event: "briefing_refresh_failed", error: errorType }));
        throw error;
      }));
      return;
    }
    if (event.cron === AI_CRON) {
      ctx.waitUntil(scheduledAiStages(env).catch(error => {
        const errorType = error instanceof Error ? error.name : "unknown";
        console.error(JSON.stringify({ event: "scheduled_run_rejected", kind: "ai", errorType }));
        throw error;
      }));
      return;
    }
    ctx.waitUntil(scheduledIngestion(env).catch(error => {
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "scheduled_run_rejected", kind: "ingest", errorType }));
      throw error;
    }));
  },
} satisfies ExportedHandler<Env>;
