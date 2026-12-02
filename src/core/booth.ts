// Booth mode (event QR flow): survey answers and behaviour events are
// private research data. Question wording lives in the app; the server only
// bounds the shape so arbitrary payloads cannot be stored.

export type BoothSurveyAnswers = Record<string, number | string>;
export type BoothEvent = { step: string; action: string; value: string };

const MAX_SURVEY_KEYS = 24;
const MAX_SURVEY_TEXT = 500;
const MAX_EVENTS = 20;
const MAX_EVENT_VALUE = 200;
const SURVEY_KEY = /^q\d{1,2}(?:_other)?$/u;
const EVENT_TOKEN = /^[a-z0-9_]{1,32}$/u;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `{answers:{q1:1..5 | "text", ...}}`; at least one answered question. */
export function validateBoothSurvey(value: unknown): BoothSurveyAnswers | null {
  if (!object(value) || Object.keys(value).join(",") !== "answers" || !object(value.answers)) return null;
  const entries = Object.entries(value.answers);
  if (entries.length === 0 || entries.length > MAX_SURVEY_KEYS) return null;
  const answers: BoothSurveyAnswers = {};
  for (const [key, raw] of entries) {
    if (!SURVEY_KEY.test(key)) return null;
    if (typeof raw === "number") {
      if (!Number.isInteger(raw) || raw < 1 || raw > 5) return null;
      answers[key] = raw;
    } else if (typeof raw === "string") {
      const text = raw.trim();
      if (Array.from(text).length > MAX_SURVEY_TEXT) return null;
      answers[key] = text;
    } else {
      return null;
    }
  }
  return answers;
}

/** `{events:[{step,action,value}]}` with 1–20 rows; tokens are lowercase identifiers. */
export function validateBoothEvents(value: unknown): BoothEvent[] | null {
  if (!object(value) || Object.keys(value).join(",") !== "events" || !Array.isArray(value.events)) return null;
  if (value.events.length === 0 || value.events.length > MAX_EVENTS) return null;
  const events: BoothEvent[] = [];
  for (const raw of value.events) {
    if (!object(raw) || Object.keys(raw).sort().join(",") !== "action,step,value") return null;
    if (typeof raw.step !== "string" || !EVENT_TOKEN.test(raw.step)) return null;
    if (typeof raw.action !== "string" || !EVENT_TOKEN.test(raw.action)) return null;
    if (typeof raw.value !== "string" || Array.from(raw.value).length > MAX_EVENT_VALUE) return null;
    events.push({ step: raw.step, action: raw.action, value: raw.value.trim() });
  }
  return events;
}
