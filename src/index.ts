import { handle, reply } from "./entry/router";
import { configuredRetentionDays, ingestDaum, pruneExpiredBodies } from "./adapters/daum-crawler";
import { rebuildIssueClusters } from "./adapters/issues";
import { generatePendingSummaries } from "./adapters/summaries";
import type { Env } from "./types";

async function scheduledIngestion(env: Env): Promise<void> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  await pruneExpiredBodies(env.DB, nowSeconds, configuredRetentionDays(env.ARTICLE_BODY_RETENTION_DAYS));
  await ingestDaum(env, nowSeconds);
  await rebuildIssueClusters(env.DB, nowSeconds);
  await generatePendingSummaries(env, nowSeconds);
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
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(scheduledIngestion(env).catch(error => {
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "scheduled_ingestion_failed", error: errorType }));
      throw error;
    }));
  },
} satisfies ExportedHandler<Env>;
