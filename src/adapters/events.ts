import type { AppEvent } from "../core/events";

/** One batched insert; the caller has already bounded the shape. When the
 *  article key is the numeric article id, the owning issue is resolved so the
 *  admin funnel can group by issue. */
export async function recordAppEvents(
  db: D1Database,
  userId: number,
  events: AppEvent[],
  resolveIssue: (article: string) => Promise<number | null>,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const issueIds = new Map<string, number | null>();
  for (const event of events) {
    if (!event.article || issueIds.has(event.article)) continue;
    issueIds.set(event.article, /^\d+$/u.test(event.article) ? await resolveIssue(event.article) : null);
  }
  await db.batch(events.map(event => db.prepare(
    "INSERT INTO app_events(user_id,issue_id,article,step,action,value,created_at) VALUES(?,?,?,?,?,?,?)",
  ).bind(userId, event.article ? issueIds.get(event.article) ?? null : null, event.article || null, event.step, event.action, event.value, now)));
}
