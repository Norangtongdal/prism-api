// Admin-authored team briefing fields (DEC-261209-team-briefing-authored-5d1e).
// An authored field replaces the AI field in the public projection and is never
// written by the generator. A null field leaves the AI field in place. The
// rules are the ones the public projection already enforces for cached rows, so
// a value accepted here always renders, and a value that would be dropped at
// read time is rejected at save time with a message instead.
import type { Article, BriefingData, BriefingImpact } from "../types";
import { cachedArticle, cachedImpact, cachedQuestion, haeyoParagraph, text } from "./briefing";

export type AuthoredRelatedRef = { url: string; image_url: string | null; video_url: string | null };

/** Admin wire shape: exactly these five keys; null means "use the AI field". */
export type AuthoredBriefingInput = {
  question: string | null;
  impacts: BriefingImpact[] | null;
  facts: string[] | null;
  fact_titles: string[] | null;
  related: AuthoredRelatedRef[] | null;
};

/** Stored shape: only authored keys; related items are resolved article snapshots. */
export type StoredAuthoredBriefing = {
  question?: string;
  impacts?: BriefingImpact[];
  facts?: string[];
  fact_titles?: string[];
  related?: Article[];
};

const INPUT_KEYS = "fact_titles,facts,impacts,question,related";
const RELATED_KEYS = "image_url,url,video_url";
const MAX_RELATED = 8;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function httpUrl(value: unknown): value is string {
  if (!text(value, 2048)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch { return false; }
}

/**
 * Validates the admin `authored_briefing` value. `undefined` is handled by the
 * caller (older clients keep the stored value). Returns the normalized input,
 * `null` when nothing is authored, or a Korean error message.
 */
export function validateAuthoredBriefing(value: unknown): { input: AuthoredBriefingInput | null } | { error: string } {
  if (value === null) return { input: null };
  if (!isObject(value)) return { error: "브리핑 직접 편집 값은 객체여야 합니다." };
  if (Object.keys(value).sort().join(",") !== INPUT_KEYS) return { error: "브리핑 직접 편집 항목은 question, impacts, facts, fact_titles, related 다섯 가지여야 합니다." };
  const out: AuthoredBriefingInput = { question: null, impacts: null, facts: null, fact_titles: null, related: null };

  if (value.question !== null) {
    if (!cachedQuestion(value.question)) return { error: "오늘의 질문은 1~160자의 한 문장이어야 하고, 물음표는 하나만 쓰며 '요?'로 끝나야 합니다." };
    out.question = value.question.trim();
  }

  if (value.impacts !== null) {
    const impacts = value.impacts;
    if (!Array.isArray(impacts) || impacts.length < 3 || impacts.length > 4) return { error: "영향(impacts)은 3~4개여야 합니다." };
    const situations = new Set<string>();
    for (const [index, item] of impacts.entries()) {
      if (!cachedImpact(item)) return { error: `영향 ${index + 1}번: situation(1~32자), change·worry·unknown(각각 '요.'로 끝나는 해요체 한 문장, 최대 240자) 네 항목만 쓸 수 있습니다.` };
      const situation = item.situation.trim();
      if (situations.has(situation)) return { error: `영향 ${index + 1}번: 대상(situation)이 다른 항목과 겹칩니다.` };
      situations.add(situation);
    }
    out.impacts = (impacts as BriefingImpact[]).map(item => ({
      situation: item.situation.trim(), change: item.change.trim(), worry: item.worry.trim(), unknown: item.unknown.trim(),
    }));
  }

  if (value.facts !== null) {
    const facts = value.facts;
    if (!Array.isArray(facts) || facts.length < 1 || facts.length > 3) return { error: "30초 상황 정리(facts)는 1~3개여야 합니다." };
    for (const [index, item] of facts.entries()) {
      if (!haeyoParagraph(item, 300)) return { error: `30초 상황 정리 ${index + 1}번: 해요체 한두 문장(최대 300자)이고 '요.'로 끝나야 합니다.` };
    }
    out.facts = (facts as string[]).map(item => item.trim());
  }

  if (value.fact_titles !== null) {
    const titles = value.fact_titles;
    if (!out.facts) return { error: "소제목(fact_titles)은 30초 상황 정리(facts)를 직접 입력할 때만 쓸 수 있습니다." };
    if (!Array.isArray(titles) || titles.length !== out.facts.length || !titles.every(item => text(item, 60))) {
      return { error: "소제목(fact_titles)은 30초 상황 정리 항목 수와 같아야 하고, 각각 1~60자여야 합니다." };
    }
    out.fact_titles = (titles as string[]).map(item => item.trim());
  }

  if (value.related !== null) {
    const related = value.related;
    if (!Array.isArray(related) || related.length > MAX_RELATED) return { error: `관련 기사·영상(related)은 최대 ${MAX_RELATED}개입니다.` };
    const urls = new Set<string>();
    const refs: AuthoredRelatedRef[] = [];
    for (const [index, item] of related.entries()) {
      const where = `관련 기사·영상 ${index + 1}번`;
      if (!isObject(item) || Object.keys(item).sort().join(",") !== RELATED_KEYS) return { error: `${where}: url, image_url, video_url 세 항목만 쓸 수 있습니다.` };
      if (!httpUrl(item.url)) return { error: `${where}: url은 사용자 정보가 없는 HTTP(S) 주소여야 합니다(최대 2,048자).` };
      for (const key of ["image_url", "video_url"] as const) {
        if (!(item[key] === null || httpUrl(item[key]))) return { error: `${where}: ${key}는 null이거나 사용자 정보가 없는 HTTP(S) 주소여야 합니다(최대 2,048자).` };
      }
      if (urls.has(item.url)) return { error: `${where}: 같은 url이 이미 있습니다.` };
      urls.add(item.url);
      refs.push({ url: item.url, image_url: item.image_url as string | null, video_url: item.video_url as string | null });
    }
    out.related = refs;
  }

  return Object.values(out).every(field => field === null) ? { input: null } : { input: out };
}

/**
 * Reads the stored overrides with the projection rules. A field that no longer
 * validates is dropped, so the AI field shows instead of a broken value.
 */
export function parseStoredAuthoredBriefing(value: unknown): StoredAuthoredBriefing | null {
  if (typeof value !== "string" || value.length > 64_000) return null;
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { return null; }
  if (!isObject(raw)) return null;
  const out: StoredAuthoredBriefing = {};
  if (cachedQuestion(raw.question)) out.question = raw.question;
  if (Array.isArray(raw.impacts) && raw.impacts.length >= 3 && raw.impacts.length <= 4 && raw.impacts.every(cachedImpact)
    && new Set(raw.impacts.map(item => item.situation.trim())).size === raw.impacts.length) out.impacts = raw.impacts;
  if (Array.isArray(raw.facts) && raw.facts.length >= 1 && raw.facts.length <= 3 && raw.facts.every(item => haeyoParagraph(item, 300))) {
    out.facts = raw.facts;
    if (Array.isArray(raw.fact_titles) && raw.fact_titles.length === raw.facts.length && raw.fact_titles.every(item => text(item, 60))) out.fact_titles = raw.fact_titles;
  }
  if (Array.isArray(raw.related) && raw.related.length <= MAX_RELATED && raw.related.every(cachedArticle)) out.related = raw.related;
  return Object.keys(out).length ? out : null;
}

/** Admin read shape of the stored overrides. */
export function authoredBriefingInput(stored: StoredAuthoredBriefing | null): AuthoredBriefingInput | null {
  if (!stored) return null;
  return {
    question: stored.question ?? null, impacts: stored.impacts ?? null,
    facts: stored.facts ?? null, fact_titles: stored.fact_titles ?? null,
    related: stored.related?.map(item => ({ url: item.url, image_url: item.image_url ?? null, video_url: item.video_url ?? null })) ?? null,
  };
}

/** IDs the projection must check against the public pool before rendering. */
export function authoredRelatedIds(stored: StoredAuthoredBriefing | null): number[] {
  return stored?.related?.map(item => item.id) ?? [];
}

/**
 * Overlays authored fields on the AI (or deterministic fallback) briefing.
 * Related items are filtered by the same allowlist as cached related items.
 * Authored impacts drop the AI evidence markers, which describe AI rows.
 */
export function overlayAuthoredBriefing(base: BriefingData, authored: StoredAuthoredBriefing | null, allowedRelatedIds: number[]): BriefingData {
  if (!authored) return base;
  const out: BriefingData = { ...base };
  if (authored.question !== undefined) out.question = authored.question;
  if (authored.impacts) {
    out.impacts = authored.impacts;
    delete out.impact_evidence;
  }
  if (authored.facts) {
    out.facts = authored.facts;
    if (authored.fact_titles) out.fact_titles = authored.fact_titles;
    else delete out.fact_titles;
  }
  if (authored.related) {
    const allowed = new Set(allowedRelatedIds);
    const related = authored.related.filter((item, i, all) => allowed.has(item.id) && all.findIndex(a => a.id === item.id) === i);
    out.related = related;
    if (base.related_reasons) out.related_reasons = base.related_reasons.filter(reason => related.some(item => item.id === reason.id));
  }
  return out;
}
