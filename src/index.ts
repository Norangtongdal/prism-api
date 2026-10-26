import { handle, reply } from "./entry/router";
import { search } from "./adapters/ingestion";
import { CATEGORIES, type Env } from "./types";

type Provider = "naver" | "daum";

async function ingestCategory(env: Env, category: string, provider: Provider): Promise<void> {
  try {
    const items = await search(env, provider, category);
    if (items.length === 0) return;
    const fetchedAt = Math.floor(Date.now() / 1000);
    const statements = items.map(item => env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(url) DO UPDATE SET title=excluded.title,fetched_at=excluded.fetched_at`)
      .bind(item.url, item.title, item.provider, category, item.published_at, fetchedAt));
    await env.DB.batch(statements);
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "unknown";
    console.warn(JSON.stringify({ event: "ingestion_failed", provider, category, error: errorType }));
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
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const providers: Provider[] = ["naver", "daum"];
    const tasks = CATEGORIES.flatMap(category => providers.map(provider => ingestCategory(env, category, provider)));
    ctx.waitUntil(Promise.all(tasks));
  },
} satisfies ExportedHandler<Env>;
