//! Pure fallback prompts and cost-capped OpenRouter operations for comment assistance.
import type { Env } from "../types";
import { utcMonth } from "../core/summaries";
import { reserveSummaryBudget, settleSummaryBudget } from "./summaries";
import { generateCommentAI, settleCharge, type CommentAIResult } from "./openrouter";
import { configuredCapMicros } from "./summaries";

// ── AI helpers ──────────────────────────────────────────────────────────────
// Rule-based fallbacks (no budget required)

export function toneCheck(body: string): { flagged: boolean; reason: string } {
  const banned = ["바보", "멍청", "죽어", "꺼져"];
  const lower = body.toLowerCase();
  for (const w of banned) {
    if (lower.includes(w)) return { flagged: true, reason: "공격적인 표현이 포함되어 숨겨졌어요." };
  }
  return { flagged: false, reason: "" };
}

export function tonedRewrite(body: string): string {
  // Simple rule-based softening
  return body.replace(/바보/g, "어리석은").replace(/멍청/g, "미숙한");
}

export function suggestionQuestions(): string[] {
  return ["통행 제한, 누구에게 어떤 변화가 생길까요?", "대기질 개선을 위해 무엇이 먼저 필요할까요?"];
}

export function nextPhrases(): string[] {
  return ["왜냐하면", "다만", "만약", "그래서", "혹시", "버스 배차", "대기질", "주변 도로"];
}

export function m07Phrases(): { label: string; text: string }[] {
  return [
    { label: "생각 말하기", text: "저는 이 부분이 중요하다고 생각해요." },
    { label: "이유 설명하기", text: "그렇게 생각한 이유는…" },
    { label: "다른 의견 묻기", text: "이 부분을 조금 더 설명해주실 수 있나요?" },
    { label: "공통점 찾기", text: "말씀하신 내용 중 이 부분에는 공감해요." },
    { label: "다른 입장 표현하기", text: "저는 이 점에서는 다르게 생각해요." },
    { label: "판단 유보하기", text: "아직 판단하기 어려워서 더 알아보고 싶어요." },
  ];
}

async function cacheKey(kind: string, value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return `${kind}:${hex}`;
}

async function cached<T>(db: D1Database, key: string): Promise<T | null> {
  const row = await db.prepare("SELECT result FROM comment_ai_cache WHERE cache_key=?").bind(key).first<{ result: string }>();
  if (!row) return null;
  try { return JSON.parse(row.result) as T; } catch { return null; }
}

async function storeCache(db: D1Database, key: string, kind: string, result: unknown, now: number): Promise<void> {
  await db.prepare("INSERT OR REPLACE INTO comment_ai_cache(cache_key,kind,result,created_at) VALUES(?,?,?,?)")
    .bind(key, kind, JSON.stringify(result), now).run();
}

async function reserveCommentAI(env: Env, now: number) {
  return reserveSummaryBudget(env.DB, utcMonth(now), now, configuredCapMicros(env));
}

// Rejections release the reservation uncharged; uncertain outcomes keep the
// conservative contract.
function chargeFor(result: CommentAIResult): number | null {
  return result.ok ? result.costMicros : settleCharge(result);
}

export async function aiToneCheckCached(env: Env, body: string): Promise<{ flagged: boolean; reason: string; toned: string | null; fallback: boolean }> {
  const db = env.DB;
  const key = await cacheKey("tone", body);
  const hit = await cached<{ flagged: boolean; reason: string; toned: string | null; fallback: boolean }>(db, key);
  if (hit) return hit;
  const now = Math.floor(Date.now() / 1000);
  const reservation = await reserveCommentAI(env, now);
  if (reservation) {
    const generated = await generateCommentAI(env, body, "comment_check", reservation.amount);
    if (generated.ok) {
      const output = generated.output;
      if ("flagged" in output) {
        await settleSummaryBudget(db, reservation, chargeFor(generated));
        const result = { flagged: output.flagged, reason: output.flagged ? "공격적인 표현이 포함되어 숨겨졌어요." : "", toned: output.flagged ? output.rewrite ?? null : null, fallback: false };
        await storeCache(db, key, "tone", result, now);
        return result;
      }
    }
    await settleSummaryBudget(db, reservation, chargeFor(generated));
  }
  const rule = toneCheck(body);
  const result = { flagged: rule.flagged, reason: rule.reason, toned: rule.flagged ? tonedRewrite(body) : null, fallback: true };
  await storeCache(db, key, "tone", result, now);
  return result;
}

/** Draft a public comment from the private buffer (MVP D9). A provider failure
 *  is not an error state for the composer: the caller keeps the buffer and the
 *  user may still post it unchanged, so this returns `null` instead of throwing
 *  and never writes a failed attempt into the cache. */
export async function aiCommentDraft(
  env: Env,
  issue: { title: string; category: string },
  buffer: string,
): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  const key = await cacheKey("draft", `${issue.category}:${issue.title}:${buffer}`);
  const hit = await cached<{ draft: string }>(env.DB, key);
  if (hit) return hit.draft;
  const reservation = await reserveCommentAI(env, now);
  if (!reservation) return null;
  const input = JSON.stringify({ issue, buffer });
  const generated = await generateCommentAI(env, input, "comment_draft", reservation.amount);
  await settleSummaryBudget(env.DB, reservation, chargeFor(generated));
  if (!generated.ok) {
    console.warn(JSON.stringify({ event: "comment_draft_skipped", reason: generated.kind, billing: generated.billing }));
    return null;
  }
  if (!("draft" in generated.output)) return null;
  const draft = generated.output.draft;
  await storeCache(env.DB, key, "draft", { draft }, now);
  return draft;
}

export async function aiRewriteOpenRouter(env: Env, body: string): Promise<{ ok: boolean; toned: string | null; fallback: boolean }> {
  const now = Math.floor(Date.now() / 1000);
  const key = await cacheKey("rewrite", body);
  const hit = await cached<{ ok: boolean; toned: string | null; fallback: boolean }>(env.DB, key);
  if (hit) return hit;
  const reservation = await reserveCommentAI(env, now);
  if (!reservation) {
    const result = { ok: true, toned: tonedRewrite(body), fallback: true };
    await storeCache(env.DB, key, "rewrite", result, now);
    return result;
  }
  const generated = await generateCommentAI(env, body, "comment_rewrite", reservation.amount);
  if (!generated.ok) {
    await settleSummaryBudget(env.DB, reservation, chargeFor(generated));
    const result = { ok: true, toned: tonedRewrite(body), fallback: true };
    await storeCache(env.DB, key, "rewrite", result, now);
    return result;
  }
  const result = { ok: true, toned: ("rewrite" in generated.output ? generated.output.rewrite : null) ?? tonedRewrite(body), fallback: false };
  await settleSummaryBudget(env.DB, reservation, chargeFor(generated));
  await storeCache(env.DB, key, "rewrite", result, now);
  return result;
}

// One AI request returns the issue-specific questions, connector phrases, and M07
// starters together. Any provider failure yields the generic fallback copy with
// fallback: true; the cache key is versioned so entries from the question-only
// contract are never served as complete suggestions.
export type CommentSuggestions = { ok: true; questions: string[]; phrases: string[]; m07: { label: string; text: string }[]; fallback: boolean };

export async function aiSuggestionsOpenRouter(env: Env, issueContext: string): Promise<CommentSuggestions> {
  const now = Math.floor(Date.now() / 1000);
  const key = await cacheKey("suggestions-v2", issueContext);
  const hit = await cached<CommentSuggestions>(env.DB, key);
  if (hit) return hit;
  const reservation = await reserveCommentAI(env, now);
  if (reservation) {
    const generated = await generateCommentAI(env, issueContext, "comment_questions", reservation.amount);
    await settleSummaryBudget(env.DB, reservation, chargeFor(generated));
    if (generated.ok && "questions" in generated.output) {
      const result: CommentSuggestions = { ok: true, questions: generated.output.questions, phrases: generated.output.phrases, m07: generated.output.m07, fallback: false };
      await storeCache(env.DB, key, "suggestions", result, now);
      return result;
    }
  }
  const result: CommentSuggestions = { ok: true, questions: suggestionQuestions(), phrases: nextPhrases(), m07: m07Phrases(), fallback: true };
  await storeCache(env.DB, key, "suggestions", result, now);
  return result;
}
