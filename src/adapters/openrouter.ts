import { fallbackModels, limitUtf8, parseSummaryPayload, SUMMARY_MAX_INPUT_BYTES, type SummaryResult } from "../core/summaries";
import {
  ARTICLE_REPORT_MAX_INPUT_BYTES,
  ARTICLE_REWRITE_MAX_INPUT_BYTES,
  parseArticleReport,
  parseRewriteBody,
  type ArticleReport,
} from "../core/article-rewrite";
import { OPINION_MAP_LIMITS, validateAndNormalizeDraft, type OpinionMapAnalysis } from "../core/opinion-map";
import { BRIEFING_LIMITS, validateBriefingDraft, type BriefingDraft, type BriefingValidationCheck } from "../core/briefing";
import { validateThoughtDraftOutput, validateThoughtNextOutput, type ThoughtNextOutput } from "../core/thought-flow";
import { validateThoughtWhyOutput } from "../core/thought-authored";
import { systemPrompt, userContent } from "../core/prompts";
import type { Env } from "../types";

const API_URL = "https://openrouter.ai/api/v1/chat/completions";
const REQUEST_TIMEOUT_MS = 25_000;
const MAX_TOKENS = 256;
const ARTICLE_SUMMARY_MAX_TOKENS = 1024;
const MAX_TOKENS_BY_KIND: Partial<Record<AIRequestKind, number>> = {
  opinion_map: 8192,
  issue_briefing: 8192,
  article_rewrite: 6144,
  article_report: 3072,
  article: ARTICLE_SUMMARY_MAX_TOKENS,
  thought_next: 1024,
  thought_draft: 1536,
  thought_why: 768,
  thought_polish: 768,
  comment_questions: 2048,
  comment_check: 2048,
  comment_rewrite: 2048,
  comment_draft: 1024,
  issue: 768,
};
export function maxTokensFor(kind: AIRequestKind): number {
  return MAX_TOKENS_BY_KIND[kind] ?? MAX_TOKENS;
}
const MAX_RESPONSE_BYTES = 64 * 1024;
const OPINION_MAP_MAX_INPUT_BYTES = 48_000;
const COMMENT_QUESTION_MAX = 120;
const CONSERVATIVE_ATTEMPT_COST_MICROS = 20_000;
const CONSERVATIVE_RETRY_COST_MICROS = 40_000;

export type ProviderFailure = "missing_key" | "timeout" | "http_400" | "http_401" | "http_402" | "http_404" | "http_408" | "http_429" | "http_502" | "http_503" | "http_error" | "invalid_response";
// "unbilled": the provider provably rejected the request before generating
// anything, so no usage can exist and the reservation must be released at
// zero charge. "uncertain": generation may have happened (or its cost is
// unknown), so the conservative full-reservation charge stays correct.
export type ProviderBilling = "unbilled" | "uncertain";
const UNBILLED_FAILURES: ReadonlySet<ProviderFailure> = new Set(["missing_key", "http_400", "http_401", "http_402", "http_404"]);
export type ProviderResult = { ok: true; result: SummaryResult; costMicros: number } | ProviderFailureResult;
export type ProviderStageReason = "input_limit" | "http_body_parse" | "http_body_shape" | "missing_content" | "missing_cost"
  | "json_parse" | "response_shape" | "missing_model" | "validator:summary_payload" | "validator:comment_output"
  | "validator:opinion_map" | `validator:${BriefingValidationCheck}`
  | "validator:thought_next" | "validator:thought_draft" | "validator:thought_why" | "validator:thought_polish"
  | "validator:change_note" | "validator:article_report" | "validator:article_rewrite";
export type ProviderFailureResult = { ok: false; kind: ProviderFailure; billing: ProviderBilling; costMicros: number | null; stageReason?: ProviderStageReason };

// Single construction point for every provider failure so the billing class
// cannot drift from the failure kind.
export function providerFailure(kind: ProviderFailure, costMicros: number | null): ProviderFailureResult {
  return { ok: false, kind, billing: UNBILLED_FAILURES.has(kind) ? "unbilled" : "uncertain", costMicros };
}

function invalidResponse(task: AIRequestKind, stageReason: ProviderStageReason, costMicros: number | null): ProviderFailureResult {
  console.warn(JSON.stringify({ event: "provider_invalid_response", kind: task, stage_reason: stageReason }));
  return { ...providerFailure("invalid_response", costMicros), stageReason };
}

// The amount to hand to settleSummaryBudget: rejections release the
// reservation uncharged; uncertain outcomes keep the conservative contract.
export function settleCharge(result: ProviderFailureResult): number | null {
  return result.billing === "unbilled" ? 0 : result.costMicros;
}
export type CommentAITask = "comment_check" | "comment_rewrite" | "comment_questions" | "comment_draft";
// Every provider request kind; the rewrite pipeline adds `article_report` and
// `article_rewrite` to the summary/briefing set.
export type AIRequestKind = "article" | "issue" | CommentAITask | "opinion_map" | "issue_briefing" | "thought_next" | "thought_draft" | "thought_why" | "thought_polish" | "article_report" | "article_rewrite" | "issue_change_note";
export type OpinionMapAIOutput = OpinionMapAnalysis;
export type IssueBriefingAIOutput = BriefingDraft;
export type ThoughtNextAIOutput = ThoughtNextOutput;
export type ArticleReportAIOutput = ArticleReport;
export type ArticleRewriteAIOutput = { body: string[] };
export type CommentM07Item = { label: string; text: string };
export type CommentSuggestionsOutput = { questions: string[]; phrases: string[]; m07: CommentM07Item[] };
export type CommentAIOutput = { flagged: boolean; rewrite?: string } | { rewrite: string } | CommentSuggestionsOutput | { draft: string };
export type CommentAIResult = { ok: true; output: CommentAIOutput; costMicros: number } | ProviderFailureResult;

export function providerEndpoint(env: Env): string {
  if (env.E2E_MODE !== "1" || !env.OPENROUTER_BASE_URL) return API_URL;
  try {
    const url = new URL(env.OPENROUTER_BASE_URL);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      || url.username || url.password) return API_URL;
    return new URL("/api/v1/chat/completions", url).toString();
  } catch {
    return API_URL;
  }
}

function requestBody(model: string, models: string[], input: string, kind: AIRequestKind, maxRequestUsd: number, systemExtra = ""): string {
  // The briefing and rewrite kinds serialize their own bounded JSON, so the
  // generic byte limiter must not re-cut them mid-payload.
  const selfBounded = kind === "issue_briefing" || kind === "thought_next" || kind === "thought_draft" || kind === "thought_why" || kind === "thought_polish" || kind === "article_report" || kind === "article_rewrite";
  const content = selfBounded ? input
    : limitUtf8(input, kind === "opinion_map" ? OPINION_MAP_MAX_INPUT_BYTES : SUMMARY_MAX_INPUT_BYTES);
  const isComment = kind.startsWith("comment_");
  const task = systemPrompt(kind);
  const schema = kind === "comment_check"
    ? { name: "comment_check", strict: true, schema: { type: "object", properties: { flagged: { type: "boolean" }, rewrite: { type: "string" } }, required: ["flagged", "rewrite"], additionalProperties: false } }
    : kind === "comment_rewrite"
      ? { name: "comment_rewrite", strict: true, schema: { type: "object", properties: { rewrite: { type: "string" } }, required: ["rewrite"], additionalProperties: false } }
      : kind === "comment_questions"
        ? { name: "comment_questions", strict: true, schema: { type: "object", properties: {
            questions: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", maxLength: COMMENT_QUESTION_MAX } },
            phrases: { type: "array", minItems: 3, maxItems: 3, items: { type: "string", minLength: 1, maxLength: 12 } },
            m07: { type: "array", minItems: 1, maxItems: 6, items: { type: "object", properties: {
              label: { type: "string", minLength: 1, maxLength: 12 }, text: { type: "string", minLength: 1, maxLength: 120 },
            }, required: ["label", "text"], additionalProperties: false } },
          }, required: ["questions", "phrases", "m07"], additionalProperties: false } }
        : kind === "comment_draft"
          ? { name: "comment_draft", strict: true, schema: { type: "object", properties: { draft: { type: "string", minLength: 1, maxLength: 1000 } }, required: ["draft"], additionalProperties: false } }
        : kind === "issue_change_note"
          ? { name: "issue_change_note", strict: true, schema: { type: "object", properties: { change_note: { type: "string", maxLength: 120 } }, required: ["change_note"], additionalProperties: false } }
        : kind === "issue_briefing"
          ? { name: "issue_briefing", strict: true, schema: { type: "object", properties: {
            summary: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.summary },
            body: { type: "array", minItems: 1, maxItems: 8, items: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.body } },
            unconfirmed: { type: "array", maxItems: 10, items: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.unconfirmed } },
            perspectives: { type: "array", maxItems: 8, items: { type: "object", properties: {
              name: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.name }, keyword: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.keyword },
              claim: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.claim }, evidence: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.evidence },
              alternative: { anyOf: [{ type: "string", maxLength: BRIEFING_LIMITS.alternative }, { type: "null" }] }, source_ref: { type: "integer" },
            }, required: ["name", "keyword", "claim", "evidence", "alternative", "source_ref"], additionalProperties: false } },
            concerns: { type: "array", maxItems: 4, items: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.concern } },
            related_refs: { type: "array", maxItems: 8, items: { type: "integer" } },
            related_reasons: { type: "array", maxItems: 8, items: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.relatedReason } },
            fact_titles: { type: "array", minItems: 3, maxItems: 3, items: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.factTitle } },
            question: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.question },
            facts: { type: "array", minItems: 3, maxItems: 3, items: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.fact } },
            impacts: { type: "array", minItems: 3, maxItems: 4, items: { type: "object", properties: {
              situation: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.impactSituation },
              change: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.impactSentence },
              worry: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.impactSentence },
              unknown: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.impactSentence },
            }, required: ["situation", "change", "worry", "unknown"], additionalProperties: false } },
            thought_start: { type: "object", properties: {
              question: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.thoughtStartQuestion },
              issues: { type: "array", minItems: 4, maxItems: 4, items: { type: "string", minLength: 1, maxLength: BRIEFING_LIMITS.thoughtStartIssue } },
            }, required: ["question", "issues"], additionalProperties: false },
          }, required: ["summary", "body", "unconfirmed", "perspectives", "concerns", "related_refs", "related_reasons", "question", "facts", "fact_titles", "impacts", "thought_start"], additionalProperties: false } }
        : kind === "thought_next"
          ? { name: "thought_next", strict: true, schema: { type: "object", properties: {
            question: { type: "string", minLength: 1, maxLength: 200 },
            keywords: { type: "array", minItems: 3, maxItems: 3, items: { type: "string", minLength: 1, maxLength: 32 } },
            clues: { type: "array", minItems: 3, maxItems: 3, items: { type: "string", minLength: 1, maxLength: 64 } },
          }, required: ["question", "keywords", "clues"], additionalProperties: false } }
        : kind === "thought_draft"
          ? { name: "thought_draft", strict: true, schema: { type: "object", properties: {
            draft: { type: "string", minLength: 1, maxLength: 1000 },
          }, required: ["draft"], additionalProperties: false } }
        : kind === "thought_why"
          ? { name: "thought_why", strict: true, schema: { type: "object", properties: {
            question: { type: "string", minLength: 1, maxLength: 120 },
            hints: { type: "array", minItems: 3, maxItems: 3, items: { type: "string", minLength: 1, maxLength: 24 } },
          }, required: ["question", "hints"], additionalProperties: false } }
        : kind === "thought_polish"
          ? { name: "thought_polish", strict: true, schema: { type: "object", properties: {
            text: { type: "string", minLength: 1, maxLength: 700 },
          }, required: ["text"], additionalProperties: false } }
        : kind === "opinion_map"
          ? { name: "opinion_map", strict: true, schema: { type: "object", properties: {
            groups: { type: "array", minItems: 3, maxItems: 5, items: { type: "object", properties: {
              name: { type: "string", minLength: OPINION_MAP_LIMITS.nameMin, maxLength: OPINION_MAP_LIMITS.nameMax }, comment_ids: { type: "array", minItems: 1, items: { type: "integer" } },
              core_claim: { type: "string", minLength: 1, maxLength: OPINION_MAP_LIMITS.coreClaim }, reasons: { type: "array", minItems: 2, maxItems: 3, items: { type: "string", minLength: 1, maxLength: OPINION_MAP_LIMITS.reason } },
            }, required: ["name", "comment_ids", "core_claim", "reasons"], additionalProperties: false } },
            intersections: { type: "array", maxItems: 3, items: { type: "object", properties: {
              group_a: { type: "string" }, group_b: { type: "string" }, common_points: { type: "array", maxItems: 3, items: { type: "string", minLength: 1, maxLength: OPINION_MAP_LIMITS.commonPoint } }, divergence: { type: "string", minLength: 1, maxLength: OPINION_MAP_LIMITS.divergence },
            }, required: ["group_a", "group_b", "common_points", "divergence"], additionalProperties: false } },
            common_ground: { type: "array", maxItems: 2, items: { type: "object", properties: {
              point: { type: "string", minLength: 1, maxLength: 100 }, comment_ids: { type: "array", minItems: 2, items: { type: "integer" } },
            }, required: ["point", "comment_ids"], additionalProperties: false } },
          }, required: ["groups", "intersections", "common_ground"], additionalProperties: false } }
        : kind === "article_report"
          ? { name: "article_report", strict: true, schema: { type: "object", properties: {
            summary: { type: "string", minLength: 1, maxLength: 600 },
            key_points: { type: "array", minItems: 2, maxItems: 6, items: { type: "string", minLength: 1, maxLength: 300 } },
            context: { type: "string", minLength: 1, maxLength: 800 },
            unconfirmed: { type: "array", maxItems: 8, items: { type: "string", minLength: 1, maxLength: 240 } },
          }, required: ["summary", "key_points", "context", "unconfirmed"], additionalProperties: false } }
        : kind === "article_rewrite"
          ? { name: "article_rewrite", strict: true, schema: { type: "object", properties: {
            body: { type: "array", minItems: 2, maxItems: 12, items: { type: "string", minLength: 1, maxLength: 600 } },
          }, required: ["body"], additionalProperties: false } }
        : { name: "summary", strict: true, schema: { type: "object", properties: { summary: { type: "string" } }, required: ["summary"], additionalProperties: false } };
  const editorial = kind === "issue_briefing" ? " Supply one short fact_titles heading per facts item in order. For each related_refs ID, in the same order, give one short related_reasons line explaining why that article is relevant, grounded in its supplied data."
    : kind === "opinion_map" ? " Write each core claim as one Korean 해요체 sentence in at most 60 characters, and each reason in 해요체 in at most 40 characters." : "";
  const userMessage = userContent(content, { selfBounded: selfBounded && kind !== "thought_draft", isComment });
  return JSON.stringify({
    model,
    models,
    messages: [
      { role: "system", content: `${task}${editorial}${systemExtra ? `\n${systemExtra}` : ""}` },
      { role: "user", content: userMessage },
    ],
    response_format: { type: "json_schema", json_schema: schema },
    provider: {
      data_collection: "deny",
      ...(kind === "opinion_map" || kind === "issue_briefing" ? {} : { sort: "price" }),
      max_price: { request: maxRequestUsd, prompt: 1, completion: 1 },
    },
    max_tokens: maxTokensFor(kind),
    temperature: kind === "thought_draft" ? 0.3 : 0.1,
  });
}

function retryAfter(response: Response): number | null {
  const raw = response.headers.get("Retry-After");
  if (raw === null || !/^\d+(?:\.\d+)?$/u.test(raw.trim())) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 3 ? value : null;
}

// The key is checked the way it is sent: fetch trims leading/trailing HTTP
// whitespace from header values, and the rest must be visible ASCII. An unusable
// key is never sent; only booleans and lengths are logged, never the key, a
// substring, a hash, or a code point of it.
function providerKey(env: Env): string | null {
  if (env.E2E_MODE === "1" && providerEndpoint(env) !== API_URL) return "e2e-local-only";
  const raw = env.OPENROUTER_API_KEY;
  if (!raw) return null;
  const trimmed = raw.replace(/^[\t\n\r ]+|[\t\n\r ]+$/gu, "");
  if (/^[\x21-\x7e]+$/u.test(trimmed)) return trimmed;
  console.warn(JSON.stringify({
    event: "provider_key_invalid",
    length: raw.length,
    trimmed_length: trimmed.length,
    has_inner_whitespace: /[\t\n\r ]/u.test(trimmed),
    has_control: /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(trimmed),
    has_non_ascii: /[^\x00-\x7f]/u.test(trimmed),
  }));
  return null;
}

async function send(env: Env, apiKey: string, model: string, models: string[], input: string, kind: AIRequestKind, maxRequestUsd: number, systemExtra = ""): Promise<{ response: Response; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    // workerd rejects redirect: "error" before any request leaves the Worker, so
    // redirects are surfaced with "manual" and never followed. A 3xx is a failed
    // provider response: its body is discarded, not parsed.
    const response = await fetch(providerEndpoint(env), {
      method: "POST", redirect: "manual", signal: controller.signal,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: requestBody(model, models, input, kind, maxRequestUsd, systemExtra),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return { response, text: "" };
    }
    return { response, text: response.ok ? await boundedText(response) : await failureText(response) };
  } finally {
    clearTimeout(timer);
  }
}

// A failed response is read only for its diagnostic error code. An unreadable
// or oversized body yields "" so the failure classification never depends on it.
async function failureText(response: Response): Promise<string> {
  try {
    return await boundedText(response);
  } catch {
    return "";
  }
}

async function boundedText(response: Response): Promise<string> {
  const length = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) throw new Error("provider_response_too_large");
  if (!response.body) throw new Error("provider_response_empty");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("provider_response_too_large");
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

// Failure diagnostics: the phase, HTTP status, OpenRouter error code and
// exception name only. Response bodies, error messages, headers and keys are
// never logged; the code is accepted only as a short token or an integer.
type FailurePhase = "ceiling" | "transport" | "status" | "body";
type FailureDetail = { phase: FailurePhase; status?: number; code?: string | number; errorType?: string };

function safeCode(value: unknown): string | number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
  if (typeof value === "string" && /^[A-Za-z0-9_.-]{1,40}$/u.test(value)) return value;
  return undefined;
}

function bodyErrorCode(text: string): string | number | undefined {
  try {
    return safeCode((JSON.parse(text) as { error?: { code?: unknown } } | null)?.error?.code);
  } catch {
    return undefined;
  }
}

function logFailure(task: string, kind: ProviderFailure, detail: FailureDetail): void {
  console.warn(JSON.stringify({
    event: "provider_request_failed",
    kind: task,
    reason: kind,
    phase: detail.phase,
    status: detail.status ?? null,
    error_code: detail.code ?? null,
    error_type: detail.errorType ?? null,
  }));
}

function ceilingFailure(task: string): ProviderFailureResult {
  logFailure(task, "http_error", { phase: "ceiling" });
  return providerFailure("http_error", 0);
}

function transportFailure(task: string, error: unknown): ProviderFailureResult {
  const kind: ProviderFailure = error instanceof Error && error.name === "AbortError" ? "timeout" : "http_error";
  const errorType = error instanceof Error && /^[A-Za-z]{1,40}$/u.test(error.name) ? error.name : "unknown";
  logFailure(task, kind, { phase: "transport", errorType });
  return providerFailure(kind, null);
}

function statusResult(task: string, response: Response, text: string): ProviderFailureResult {
  const kind = statusFailure(response.status);
  logFailure(task, kind, { phase: "status", status: response.status, code: bodyErrorCode(text) });
  return providerFailure(kind, null);
}

function statusFailure(status: number): ProviderFailure {
  if ([400, 401, 402, 404, 408, 429, 502, 503].includes(status)) return `http_${status}` as ProviderFailure;
  return "http_error";
}

function costMicros(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.ceil(value * 1_000_000) : null;
}

export async function generateSummary(env: Env, input: string, kind: "article" | "issue", maxTotalCostMicros = 20_000_000): Promise<ProviderResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  const models = fallbackModels(env.OPENROUTER_FALLBACK_MODELS);
  const canRetry = maxTotalCostMicros >= CONSERVATIVE_RETRY_COST_MICROS;
  const attemptCeilingMicros = canRetry
    ? CONSERVATIVE_ATTEMPT_COST_MICROS
    : Math.max(0, Math.floor(maxTotalCostMicros));
  if (attemptCeilingMicros < 1) return ceilingFailure(kind);
  const maxRequestUsd = attemptCeilingMicros / 1_000_000;
  let retryChargeMicros = 0;
  let response: Response;
  let responseText: string;
  try {
    let sent = await send(env, apiKey, env.OPENROUTER_MODEL, models, input, kind, maxRequestUsd);
    response = sent.response;
    responseText = sent.text;
    if (canRetry && !response.ok && [408, 429, 502, 503].includes(response.status) && retryAfter(response) !== null) {
      retryChargeMicros = attemptCeilingMicros;
      await new Promise(resolve => setTimeout(resolve, retryAfter(response)! * 1000));
      sent = await send(env, apiKey, env.OPENROUTER_MODEL, models, input, kind, maxRequestUsd);
      response = sent.response;
      responseText = sent.text;
    }
  } catch (error) {
    return transportFailure(kind, error);
  }
  if (!response.ok) return statusResult(kind, response, responseText);
  let payload: unknown;
  try { payload = JSON.parse(responseText); } catch { return invalidResponse(kind, "http_body_parse", null); }
  if (!payload || typeof payload !== "object") return invalidResponse(kind, "http_body_shape", null);
  const record = payload as Record<string, any>;
  const cost = costMicros(record.usage?.cost);
  if (record.error) {
    logFailure(kind, "http_error", { phase: "body", code: safeCode(record.error?.code) });
    return providerFailure("http_error", cost === null ? null : cost + retryChargeMicros);
  }
  const content = record.choices?.[0]?.message?.content;
  if (typeof content !== "string") return invalidResponse(kind, "missing_content", cost === null ? null : cost + retryChargeMicros);
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { return invalidResponse(kind, "json_parse", cost === null ? null : cost + retryChargeMicros); }
  const summary = parseSummaryPayload(parsed);
  const model = typeof record.model === "string" && /^[A-Za-z0-9._:/-]{1,160}$/u.test(record.model) ? record.model : null;
  if (!summary) return invalidResponse(kind, "validator:summary_payload", cost === null ? null : cost + retryChargeMicros);
  if (!model) return invalidResponse(kind, "missing_model", cost === null ? null : cost + retryChargeMicros);
  if (cost === null) return invalidResponse(kind, "missing_cost", null);
  return { ok: true, result: { summary, model }, costMicros: cost + retryChargeMicros };
}

/** Generate a validated comment-specific payload using the same provider controls. */
export async function generateCommentAI(env: Env, input: string, task: CommentAITask, maxCostMicros = 20_000): Promise<CommentAIResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  const ceiling = Math.min(maxCostMicros, 20_000);
  if (ceiling < 1) return ceilingFailure(task);
  let sent: { response: Response; text: string };
  try {
    sent = await send(env, apiKey, env.OPENROUTER_MODEL, fallbackModels(env.OPENROUTER_FALLBACK_MODELS), input, task, ceiling / 1_000_000);
  } catch (error) {
    return transportFailure(task, error);
  }
  if (!sent.response.ok) return statusResult(task, sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse(task, parsed.reason, parsed.cost);
  const output = validateCommentOutput(parsed.value, task);
  return output ? { ok: true, output, costMicros: parsed.cost } : invalidResponse(task, "validator:comment_output", parsed.cost);
}

export async function generateOpinionMapAI(env: Env, issueContext: string, commentIds: number[], maxCostMicros: number): Promise<{ ok: true; output: OpinionMapAIOutput; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  const ceiling = Math.min(maxCostMicros, 100_000);
  if (ceiling < 1) return ceilingFailure("opinion_map");
  const { model, models } = taskModels(env, env.OPENROUTER_MAP_MODEL, env.OPENROUTER_MAP_FALLBACK_MODELS, env.OPENROUTER_MODEL, env.OPENROUTER_FALLBACK_MODELS);
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, model, models, issueContext, "opinion_map", ceiling / 1_000_000); }
  catch (error) { return transportFailure("opinion_map", error); }
  if (!sent.response.ok) return statusResult("opinion_map", sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse("opinion_map", parsed.reason, parsed.cost);
  const output = validateAndNormalizeDraft(parsed.value, commentIds);
  return output ? { ok: true, output, costMicros: parsed.cost } : invalidResponse("opinion_map", "validator:opinion_map", parsed.cost);
}

export async function generateIssueBriefingAI(env: Env, input: string, sourceIds: number[], relatedIds: number[], maxCostMicros: number): Promise<{ ok: true; output: IssueBriefingAIOutput; model: string; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  if (new TextEncoder().encode(input).byteLength > OPINION_MAP_MAX_INPUT_BYTES) return invalidResponse("issue_briefing", "input_limit", 0);
  const ceiling = Math.min(maxCostMicros, 100_000);
  if (ceiling < 1) return ceilingFailure("issue_briefing");
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, env.OPENROUTER_MODEL, fallbackModels(env.OPENROUTER_FALLBACK_MODELS), input, "issue_briefing", ceiling / 1_000_000); }
  catch (error) { return transportFailure("issue_briefing", error); }
  if (!sent.response.ok) return statusResult("issue_briefing", sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse("issue_briefing", parsed.reason, parsed.cost);
  if (!parsed.model) return invalidResponse("issue_briefing", "missing_model", parsed.cost);
  let validationCheck: BriefingValidationCheck | undefined;
  const output = validateBriefingDraft(parsed.value, sourceIds, relatedIds, check => { validationCheck = check; });
  return output ? { ok: true, output, model: parsed.model, costMicros: parsed.cost } : invalidResponse("issue_briefing", `validator:${validationCheck ?? "required_fields"}`, parsed.cost);
}

const THOUGHT_MAX_INPUT_BYTES = 12_000;

export async function generateThoughtNextAI(
  env: Env,
  input: string,
  maxCostMicros: number,
): Promise<{ ok: true; output: ThoughtNextAIOutput; model: string; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  if (new TextEncoder().encode(input).byteLength > THOUGHT_MAX_INPUT_BYTES) return invalidResponse("thought_next", "input_limit", 0);
  const ceiling = Math.min(maxCostMicros, 40_000);
  if (ceiling < 1) return ceilingFailure("thought_next");
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, env.OPENROUTER_MODEL, fallbackModels(env.OPENROUTER_FALLBACK_MODELS), input, "thought_next", ceiling / 1_000_000); }
  catch (error) { return transportFailure("thought_next", error); }
  if (!sent.response.ok) return statusResult("thought_next", sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse("thought_next", parsed.reason, parsed.cost);
  if (!parsed.model) return invalidResponse("thought_next", "missing_model", parsed.cost);
  const output = validateThoughtNextOutput(parsed.value);
  return output ? { ok: true, output, model: parsed.model, costMicros: parsed.cost }
    : invalidResponse("thought_next", "validator:thought_next", parsed.cost);
}

function taskModels(env: Env, primary: string | undefined, fallbacks: string | undefined, fallbackPrimary: string, fallbackFallbacks: string): { model: string; models: string[] } {
  const model = primary?.trim() || fallbackPrimary.trim();
  return { model, models: fallbackModels(fallbacks?.trim() || fallbackFallbacks) };
}

export async function generateThoughtDraftAI(
  env: Env,
  input: string,
  maxCostMicros: number,
  systemExtra = "",
): Promise<{ ok: true; output: { draft: string }; model: string; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  if (new TextEncoder().encode(input).byteLength > THOUGHT_MAX_INPUT_BYTES) return invalidResponse("thought_draft", "input_limit", 0);
  const ceiling = Math.min(maxCostMicros, 40_000);
  if (ceiling < 1) return ceilingFailure("thought_draft");
  const { model, models } = taskModels(env, env.OPENROUTER_DRAFT_MODEL, env.OPENROUTER_DRAFT_FALLBACK_MODELS, env.OPENROUTER_MODEL, env.OPENROUTER_FALLBACK_MODELS);
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, model, models, input, "thought_draft", ceiling / 1_000_000, systemExtra); }
  catch (error) { return transportFailure("thought_draft", error); }
  if (!sent.response.ok) return statusResult("thought_draft", sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse("thought_draft", parsed.reason, parsed.cost);
  if (!parsed.model) return invalidResponse("thought_draft", "missing_model", parsed.cost);
  const draft = validateThoughtDraftOutput(parsed.value);
  return draft ? { ok: true, output: { draft }, model: parsed.model, costMicros: parsed.cost }
    : invalidResponse("thought_draft", "validator:thought_draft", parsed.cost);
}

/** Shared call path for the small thought helpers (why prompt, polish). */
async function generateThoughtHelper<T>(
  env: Env,
  kind: "thought_why" | "thought_polish",
  input: string,
  maxCostMicros: number,
  validate: (value: unknown) => T | null,
): Promise<{ ok: true; output: T; model: string; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  if (new TextEncoder().encode(input).byteLength > THOUGHT_MAX_INPUT_BYTES) return invalidResponse(kind, "input_limit", 0);
  const ceiling = Math.min(maxCostMicros, 20_000);
  if (ceiling < 1) return ceilingFailure(kind);
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, env.OPENROUTER_MODEL, fallbackModels(env.OPENROUTER_FALLBACK_MODELS), input, kind, ceiling / 1_000_000); }
  catch (error) { return transportFailure(kind, error); }
  if (!sent.response.ok) return statusResult(kind, sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse(kind, parsed.reason, parsed.cost);
  if (!parsed.model) return invalidResponse(kind, "missing_model", parsed.cost);
  const output = validate(parsed.value);
  return output !== null ? { ok: true, output, model: parsed.model, costMicros: parsed.cost }
    : invalidResponse(kind, `validator:${kind}`, parsed.cost);
}

export function generateThoughtWhyAI(env: Env, input: string, maxCostMicros: number) {
  return generateThoughtHelper(env, "thought_why", input, maxCostMicros, validateThoughtWhyOutput);
}

export function generateThoughtPolishAI(env: Env, input: string, maxCostMicros: number) {
  return generateThoughtHelper(env, "thought_polish", input, maxCostMicros, value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const text = (value as { text?: unknown }).text;
    return typeof text === "string" && text.trim() ? text.trim() : null;
  });
}

export type ChangeNoteAIOutput = { change_note: string };

// Empty means the marker has no meaningful update to state; the caller settles
// that outcome without exposing empty text. Over-long output remains invalid.
export function validateChangeNoteDraft(value: unknown): ChangeNoteAIOutput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const note = (value as { change_note?: unknown }).change_note;
  if (typeof note !== "string") return null;
  const text = note.replace(/\s+/gu, " ").trim();
  return Array.from(text).length <= 120 ? { change_note: text } : null;
}

export async function generateIssueChangeNoteAI(env: Env, input: string, maxCostMicros: number): Promise<{ ok: true; output: ChangeNoteAIOutput; model: string; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  if (new TextEncoder().encode(input).byteLength > OPINION_MAP_MAX_INPUT_BYTES) return invalidResponse("issue_change_note", "input_limit", 0);
  const ceiling = Math.min(maxCostMicros, 100_000);
  if (ceiling < 1) return ceilingFailure("issue_change_note");
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, env.OPENROUTER_MODEL, fallbackModels(env.OPENROUTER_FALLBACK_MODELS), input, "issue_change_note", ceiling / 1_000_000); }
  catch (error) { return transportFailure("issue_change_note", error); }
  if (!sent.response.ok) return statusResult("issue_change_note", sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse("issue_change_note", parsed.reason, parsed.cost);
  if (!parsed.model) return invalidResponse("issue_change_note", "missing_model", parsed.cost);
  const output = validateChangeNoteDraft(parsed.value);
  return output ? { ok: true, output, model: parsed.model, costMicros: parsed.cost } : invalidResponse("issue_change_note", "validator:change_note", parsed.cost);
}

/// Generate the neutral report that feeds the rewritten article (step 2).
export async function generateArticleReportAI(env: Env, input: string, maxCostMicros: number): Promise<{ ok: true; output: ArticleReportAIOutput; model: string; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  if (new TextEncoder().encode(input).byteLength > ARTICLE_REPORT_MAX_INPUT_BYTES) return invalidResponse("article_report", "input_limit", 0);
  const ceiling = Math.min(maxCostMicros, 100_000);
  if (ceiling < 1) return ceilingFailure("article_report");
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, env.OPENROUTER_MODEL, fallbackModels(env.OPENROUTER_FALLBACK_MODELS), input, "article_report", ceiling / 1_000_000); }
  catch (error) { return transportFailure("article_report", error); }
  if (!sent.response.ok) return statusResult("article_report", sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse("article_report", parsed.reason, parsed.cost);
  if (!parsed.model) return invalidResponse("article_report", "missing_model", parsed.cost);
  const output = parseArticleReport(parsed.value);
  return output ? { ok: true, output, model: parsed.model, costMicros: parsed.cost } : invalidResponse("article_report", "validator:article_report", parsed.cost);
}

/// Rewrite the article from the report plus the cleaned original (step 3).
export async function generateArticleRewriteAI(env: Env, input: string, maxCostMicros: number): Promise<{ ok: true; output: ArticleRewriteAIOutput; model: string; costMicros: number } | ProviderFailureResult> {
  const apiKey = providerKey(env);
  if (!apiKey) return providerFailure("missing_key", null);
  // Report + source must fit the 32,000-byte total; the pipeline trims the
  // source to 24,000 bytes at a sentence boundary, so an over-limit payload is
  // a caller defect rather than something to cut mid-sentence here.
  if (new TextEncoder().encode(input).byteLength > ARTICLE_REWRITE_MAX_INPUT_BYTES) return invalidResponse("article_rewrite", "input_limit", 0);
  const ceiling = Math.min(maxCostMicros, 100_000);
  if (ceiling < 1) return ceilingFailure("article_rewrite");
  let sent: { response: Response; text: string };
  try { sent = await send(env, apiKey, env.OPENROUTER_MODEL, fallbackModels(env.OPENROUTER_FALLBACK_MODELS), input, "article_rewrite", ceiling / 1_000_000); }
  catch (error) { return transportFailure("article_rewrite", error); }
  if (!sent.response.ok) return statusResult("article_rewrite", sent.response, sent.text);
  const parsed = parseProviderPayload(sent.text);
  if (!parsed.ok) return invalidResponse("article_rewrite", parsed.reason, parsed.cost);
  if (!parsed.model) return invalidResponse("article_rewrite", "missing_model", parsed.cost);
  const output = parseRewriteBody(parsed.value);
  return output ? { ok: true, output: { body: output }, model: parsed.model, costMicros: parsed.cost } : invalidResponse("article_rewrite", "validator:article_rewrite", parsed.cost);
}

type ParsedProviderPayload = { ok: true; value: Record<string, unknown>; cost: number; model: string | null }
  | { ok: false; reason: ProviderStageReason; cost: number | null };

function parseProviderPayload(text: string): ParsedProviderPayload {
  let envelope: Record<string, any>;
  try {
    envelope = JSON.parse(text) as Record<string, any>;
  } catch {
    return { ok: false, reason: "http_body_parse", cost: null };
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return { ok: false, reason: "http_body_shape", cost: null };
  const cost = costMicros(envelope.usage?.cost);
  const content = envelope.choices?.[0]?.message?.content;
  if (typeof content !== "string") return { ok: false, reason: "missing_content", cost: null };
  if (cost === null) return { ok: false, reason: "missing_cost", cost: null };
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return { ok: false, reason: "json_parse", cost: null };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "response_shape", cost: null };
  const model = typeof envelope.model === "string" && /^[A-Za-z0-9._:/-]{1,160}$/u.test(envelope.model) ? envelope.model : null;
  return { ok: true, value: value as Record<string, unknown>, cost, model };
}

export function validateCommentOutput(value: Record<string, unknown>, task: CommentAITask): CommentAIOutput | null {
  if (task === "comment_check") {
    if (typeof value.flagged !== "boolean" || typeof value.rewrite !== "string" || value.rewrite.length > 1000) return null;
    return { flagged: value.flagged, rewrite: value.rewrite };
  }
  if (task === "comment_rewrite") {
    if (typeof value.rewrite !== "string" || !value.rewrite.trim() || value.rewrite.length > 1000) return null;
    return { rewrite: value.rewrite.trim() };
  }
  if (task === "comment_draft") {
    if (typeof value.draft !== "string" || !value.draft.trim() || value.draft.length > 1000) return null;
    return { draft: value.draft.trim() };
  }
  if (!Array.isArray(value.questions) || value.questions.length < 1 || value.questions.length > 3) return null;
  const questions = value.questions;
  if (!questions.every(q => typeof q === "string" && q.trim().length <= COMMENT_QUESTION_MAX && q.includes("?")
    && !/(인가요|맞나요|해야 하나요)/u.test(q)
    && (!/할까요\?\s*$/u.test(q) || /(?:어떻게|왜|어떤|무엇|누구|어디|언제|어느|얼마나|몇)/u.test(q)))) return null;
  if (!Array.isArray(value.phrases) || value.phrases.length !== 3) return null;
  const phrases = value.phrases;
  if (!phrases.every(p => typeof p === "string" && p.trim().length >= 1 && Array.from(p.trim()).length <= 12)) return null;
  if (!Array.isArray(value.m07) || value.m07.length < 1 || value.m07.length > 6) return null;
  const m07 = value.m07;
  if (!m07.every(item => item && typeof item === "object" && !Array.isArray(item) && Object.keys(item).sort().join(",") === "label,text"
    && typeof (item as CommentM07Item).label === "string" && Array.from((item as CommentM07Item).label.trim()).length >= 1 && Array.from((item as CommentM07Item).label.trim()).length <= 12
    && typeof (item as CommentM07Item).text === "string" && Array.from((item as CommentM07Item).text.trim()).length >= 1 && Array.from((item as CommentM07Item).text.trim()).length <= 120)) return null;
  return {
    questions: questions.map(q => (q as string).trim()),
    phrases: phrases.map(p => (p as string).trim()),
    m07: (m07 as CommentM07Item[]).map(item => ({ label: item.label.trim(), text: item.text.trim() })),
  };
}
