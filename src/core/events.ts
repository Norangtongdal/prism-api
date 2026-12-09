// Normal-app behaviour events (home → briefing → thought → comment → map).
// The demo batches up to 8 locally, flushes every 8s, and at most 30 rows are
// accepted per request. Tokens are lowercase identifiers; `article` is the
// optional issue/article key the screen was showing.
export type AppEvent = { article: string; step: string; action: string; value: string };

const MAX_EVENTS = 30;
const MAX_EVENT_VALUE = 200;
const EVENT_TOKEN = /^[a-z0-9_]{1,32}$/u;
const ARTICLE_TOKEN = /^[A-Za-z0-9:_-]{1,40}$/u;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateAppEvents(value: unknown): AppEvent[] | null {
  if (!object(value) || Object.keys(value).join(",") !== "events" || !Array.isArray(value.events)) return null;
  if (value.events.length === 0 || value.events.length > MAX_EVENTS) return null;
  const events: AppEvent[] = [];
  for (const raw of value.events) {
    if (!object(raw)) return null;
    const keys = Object.keys(raw).sort().join(",");
    if (keys !== "action,step,value" && keys !== "action,article,step,value") return null;
    if (typeof raw.step !== "string" || !EVENT_TOKEN.test(raw.step)) return null;
    if (typeof raw.action !== "string" || !EVENT_TOKEN.test(raw.action)) return null;
    if (typeof raw.value !== "string" || Array.from(raw.value).length > MAX_EVENT_VALUE) return null;
    if (raw.article !== undefined && (typeof raw.article !== "string" || !ARTICLE_TOKEN.test(raw.article))) return null;
    events.push({ article: typeof raw.article === "string" ? raw.article : "", step: raw.step, action: raw.action, value: raw.value.trim() });
  }
  return events;
}
