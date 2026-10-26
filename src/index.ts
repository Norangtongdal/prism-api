import { handle, reply } from "./entry/router";
import { ingestDaum } from "./adapters/daum-crawler";
import type { Env } from "./types";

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
    ctx.waitUntil(ingestDaum(env).catch(error => {
      const errorType = error instanceof Error ? error.name : "unknown";
      console.error(JSON.stringify({ event: "scheduled_ingestion_failed", error: errorType }));
      throw error;
    }));
  },
} satisfies ExportedHandler<Env>;
