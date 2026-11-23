import { handle, reply } from "./entry/router";
import { configuredRetentionDays, ingestDaum, pruneExpiredBodies } from "./adapters/daum-crawler";
import { backfillIssueArchive } from "./adapters/backfill";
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

async function scheduledIngestion(env: Env): Promise<void> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const startedAt = nowSeconds;
  const metrics: Record<string, unknown> = {
    event: "scheduled_run",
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
    ctx.waitUntil(scheduledIngestion(env).catch(error => {
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "scheduled_run_rejected", errorType }));
      throw error;
    }));
  },
} satisfies ExportedHandler<Env>;
