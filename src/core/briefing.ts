import type { Article, BriefingData as StoredBriefingData, BriefingImpact, BriefingPerspective, BriefingThoughtStart, ImpactEvidence } from "../types";
import { reviewedImpactEvidence } from "./reviewed-impact";

export type BriefingPerspectiveDraft = {
  name: string;
  keyword: string;
  claim: string;
  evidence: string;
  alternative: string | null;
  source_ref: number;
};

export type BriefingDraft = {
  summary: string;
  body: string[];
  unconfirmed: string[];
  perspectives: BriefingPerspectiveDraft[];
  concerns: string[];
  related_refs: number[];
  related_reasons?: { id: number; reason: string }[];
  fact_titles?: string[];
  question: string;
  thought_start: BriefingThoughtStart;
  facts: [string, string, string];
  impacts: [BriefingImpact, BriefingImpact, BriefingImpact] | [BriefingImpact, BriefingImpact, BriefingImpact, BriefingImpact];
};

export type BriefingData = Omit<BriefingDraft, "summary" | "related_refs"> & {
  related: Array<{ id: number; url: string; title: string; provider: string; category: string; published_at: string; summary: string | null; ai_generated: boolean; summary_model: string | null; image_url?: string | null; video_url?: string | null }>;
};

export function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && Array.from(value).length <= max;
}

// Same bound as perspective keywords: each concern is a short Korean noun phrase used as a chip.
const CONCERN_MAX_CHARS = 32;
export const BRIEFING_LIMITS = {
  summary: 1000, body: 600, unconfirmed: 240, name: 60, keyword: 32, claim: 500,
  evidence: 500, alternative: 400, concern: CONCERN_MAX_CHARS, question: 160, fact: 300,
  factTitle: 60, relatedReason: 100, thoughtStartQuestion: 200, thoughtStartIssue: 32,
  impactSituation: 32, impactSentence: 240,
} as const;

// An impact chip must be a short noun phrase, not a sentence, paragraph or bare
// number. This is a shape check only: a Korean suffix list cannot decide who is
// a stakeholder (it would reject 어린이·선수·농가 while accepting 투자·병원·항공사),
// so the prompt's examples and the editorial review of real briefings carry that
// judgement.
const LABEL_SENTENCE_PUNCTUATION = /[.!?。！？]/u;
const LABEL_VERBAL_ENDING = /(?:요|다|죠|냐|까|음|함)$/u;

export function sentences(value: string): number {
  const normalized = value
    .replace(/(?<=\d)\.(?=\d)/gu, "")
    .replace(/\b(?:[A-Za-z]\.){2,}(?=\s|$|[),;:\]])/gu, match => match.replaceAll(".", ""));
  return (normalized.match(/[.!?。！？](?:["'”’)]*)/gu) ?? []).length;
}

// The three sections this contract changed. Exported so the one-time editorial
// patch data can be checked against the same rules the generator uses.
export type BriefingSectionCheck = "question" | "facts" | "impacts_count" | "impact_shape" | "impact_text" | "impact_label";

export type BriefingValidationCheck = BriefingSectionCheck | "object_shape" | "required_fields" | "summary" | "body_count" | "body_text" | "body_sentence_count"
  | "unconfirmed" | "perspectives_count" | "concerns_count" | "perspective_shape" | "perspective_text" | "source_ref" | "related_refs"
  | "thought_start";

function haeyoSentence(value: unknown, max: number): value is string {
  return text(value, max) && sentences(value) === 1 && /요[.!?]$/u.test(value.trim());
}

// 30초 상황 정리 paragraphs: a narrative paragraph may hold two 해요체 sentences.
export function haeyoParagraph(value: unknown, max: number): value is string {
  const count = typeof value === "string" ? sentences(value) : 0;
  return text(value, max) && count >= 1 && count <= 2 && /요[.!?]$/u.test(value.trim());
}

// The syllable before "까요?" must end in ㄹ (jongseong index 8), which is what
// makes the ending the tentative "-ㄹ까요?" form ("할까요?", "일까요?", "될까요?").
function rieulFinal(value: string): boolean {
  const code = value.codePointAt(0);
  return code !== undefined && code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 8;
}

// ① 오늘의 질문 asks rather than states: one sentence in the "-ㄹ까요?" form.
function tentativeQuestion(value: unknown, max: number): value is string {
  if (!text(value, max)) return false;
  const trimmed = value.trim();
  return sentences(trimmed) === 1 && (trimmed.match(/\?/gu) ?? []).length === 1
    && trimmed.endsWith("까요?") && rieulFinal(Array.from(trimmed).at(-4) ?? "");
}

// ③ An impact chip is a label for a group of people: a short noun phrase.
function impactLabel(value: unknown): value is string {
  if (!text(value, BRIEFING_LIMITS.impactSituation)) return false;
  const label = value.trim();
  if (LABEL_SENTENCE_PUNCTUATION.test(label)) return false;
  if (LABEL_VERBAL_ENDING.test(label)) return false;
  return !/^[0-9\s.,%~]+$/u.test(label);
}

// First failing check among the three editorial sections, or null. One helper so
// generated drafts and the reviewed patch data cannot drift apart.
export function briefingSectionFailure(value: unknown, edition: "new" | "historical" = "new"): BriefingSectionCheck | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "question";
  const data = value as Record<string, unknown>;
  if (!tentativeQuestion(data.question, BRIEFING_LIMITS.question)) return "question";
  if (!Array.isArray(data.facts) || data.facts.length !== (edition === "historical" ? 2 : 3) || !data.facts.every(item => haeyoParagraph(item, BRIEFING_LIMITS.fact))) return "facts";
  if (!Array.isArray(data.impacts) || data.impacts.length < 3 || data.impacts.length > 4) return "impacts_count";
  const situations = new Set<string>();
  for (const item of data.impacts) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return "impact_shape";
    const impact = item as Record<string, unknown>;
    if (Object.keys(impact).sort().join(",") !== "change,situation,unknown,worry") return "impact_shape";
    if (!impactLabel(impact.situation)) return "impact_label";
    if (!haeyoSentence(impact.change, BRIEFING_LIMITS.impactSentence) || !haeyoSentence(impact.worry, BRIEFING_LIMITS.impactSentence)
      || !haeyoSentence(impact.unknown, BRIEFING_LIMITS.impactSentence)) return "impact_text";
    const situation = impact.situation.trim();
    if (situations.has(situation)) return "impact_text";
    situations.add(situation);
  }
  return null;
}

export function validateBriefingDraft(value: unknown, sourceIds: number[], relatedIds: number[], onFailure?: (check: BriefingValidationCheck) => void): BriefingDraft | null {
  const fail = (check: BriefingValidationCheck): null => {
    onFailure?.(check);
    return null;
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("object_shape");
  const raw = value as Record<string, unknown>;
  const coreKeys = Object.keys(raw).filter(key => key !== "fact_titles" && key !== "related_reasons");
  if (coreKeys.sort().join(",") !== "body,concerns,facts,impacts,perspectives,question,related_refs,summary,thought_start,unconfirmed") return fail("required_fields");
  if (!text(raw.summary, BRIEFING_LIMITS.summary)) return fail("summary");
  const sectionFailure = briefingSectionFailure(raw);
  if (sectionFailure) return fail(sectionFailure);
  if (!validThoughtStart(raw.thought_start)) return fail("thought_start");
  const impacts: BriefingImpact[] = (raw.impacts as Record<string, unknown>[]).map(impact => ({
    situation: (impact.situation as string).trim(), change: (impact.change as string).trim(),
    worry: (impact.worry as string).trim(), unknown: (impact.unknown as string).trim(),
  }));
  if (!Array.isArray(raw.body) || raw.body.length < 1 || raw.body.length > 8) return fail("body_count");
  if (!raw.body.every(item => text(item, BRIEFING_LIMITS.body))) return fail("body_text");
  if (!raw.body.every(item => sentences(item as string) >= 1 && sentences(item as string) <= 2)) return fail("body_sentence_count");
  if (!Array.isArray(raw.unconfirmed) || raw.unconfirmed.length > 10 || !raw.unconfirmed.every(item => text(item, BRIEFING_LIMITS.unconfirmed))) return fail("unconfirmed");
  if (!Array.isArray(raw.perspectives) || raw.perspectives.length > 8) return fail("perspectives_count");
  if (!Array.isArray(raw.concerns) || raw.concerns.length > 4 || !raw.concerns.every(item => text(item, BRIEFING_LIMITS.concern))) return fail("concerns_count");
  const sources = new Set(sourceIds);
  const perspectives: BriefingPerspectiveDraft[] = [];
  for (const item of raw.perspectives) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail("perspective_shape");
    const perspective = item as Record<string, unknown>;
    if (Object.keys(perspective).sort().join(",") !== "alternative,claim,evidence,keyword,name,source_ref") return fail("perspective_shape");
    if (!text(perspective.name, BRIEFING_LIMITS.name) || !text(perspective.keyword, BRIEFING_LIMITS.keyword) || !text(perspective.claim, BRIEFING_LIMITS.claim)
      || !text(perspective.evidence, BRIEFING_LIMITS.evidence) || !(perspective.alternative === null || text(perspective.alternative, BRIEFING_LIMITS.alternative))) return fail("perspective_text");
    if (!Number.isSafeInteger(perspective.source_ref) || !sources.has(perspective.source_ref as number)) return fail("source_ref");
    perspectives.push({
      name: perspective.name.trim(), keyword: perspective.keyword.trim(), claim: perspective.claim.trim(), evidence: perspective.evidence.trim(),
      alternative: typeof perspective.alternative === "string" ? perspective.alternative.trim() : null,
      source_ref: perspective.source_ref as number,
    });
  }
  if (!Array.isArray(raw.related_refs) || raw.related_refs.length > 8) return fail("related_refs");
  const relatedSet = new Set(relatedIds);
  const related = raw.related_refs as unknown[];
  if (!related.every(id => Number.isSafeInteger(id) && relatedSet.has(id as number)) || new Set(related).size !== related.length) return fail("related_refs");
  const titles = raw.fact_titles, reasons = raw.related_reasons;
  return {
    ...(Array.isArray(titles) && titles.length === 3 && titles.every(t => text(t, BRIEFING_LIMITS.factTitle))
      && { fact_titles: titles.map(t => t.trim()) }),
    ...(Array.isArray(reasons) && reasons.length === related.length && reasons.every(r => text(r, BRIEFING_LIMITS.relatedReason))
      && { related_reasons: reasons.map((reason, i) => ({ id: related[i] as number, reason: reason.trim() })) }),
    summary: raw.summary.trim(), body: (raw.body as string[]).map(item => item.trim()),
    unconfirmed: (raw.unconfirmed as string[]).map(item => item.trim()), perspectives,
    concerns: [...new Set((raw.concerns as string[]).map(item => item.trim()))], related_refs: related as number[],
    question: (raw.question as string).trim(), thought_start: normalizeThoughtStart(raw.thought_start),
    facts: (raw.facts as string[]).map(item => item.trim()) as BriefingDraft["facts"],
    impacts: impacts as BriefingDraft["impacts"],
  };
}

// Shipped 0.3.9 clients require these optional markers to display a chip.
// Never use them to filter the old-style impacts, or infer them for new rows.
function cachedEvidence(raw: unknown, impacts: BriefingImpact[], sources: Article[]): ImpactEvidence[] {
  if (!Array.isArray(raw) || raw.length > 4) return [];
  const refs = (ids: unknown, quote: unknown): number[] =>
    Array.isArray(ids) && ids.length > 0 && typeof quote === "string" && quote.trim() !== "" && ids.every(id =>
      sources.some(s => s.id === id && [s.title, ...(s.summary ?? "").split(/(?<=[.!?。！？])\s+|\n/u)].some(line => line.trim() === quote)))
      ? [...new Set<number>(ids)] : [];
  return impacts.flatMap(({ situation }) => {
    const matches = raw.filter(row => row?.situation === situation && row.kind === "source_attributed");
    if (matches.length !== 1) return [];
    const row = matches[0], anchors = row.anchors;
    const source_refs = refs(row.source_refs, anchors?.role);
    if (!source_refs.length || !anchors.role.includes(situation)) return [];
    const change_refs = refs(row.change_refs, anchors.change), worry_refs = refs(row.worry_refs, anchors.worry);
    const unknown_refs = refs(row.unknown_refs, anchors.unknown);
    return change_refs.length || worry_refs.length || unknown_refs.length
      ? [{situation, kind: "source_attributed", source_refs, change_refs, worry_refs, unknown_refs}] : [];
  });
}

function decodeCachedBriefing(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string" || value.length > 64_000) return null;
  try {
    const raw: unknown = JSON.parse(value);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  } catch { return null; }
}

function cachedRelatedArticles(value: unknown): Article[] {
  return Array.isArray(value) ? value.slice(0, 8).filter(cachedArticle) : [];
}

// These IDs identify rows to check, not rows that are already public.
export function cachedBriefingRelatedIds(value: unknown): number[] {
  return [...new Set(cachedRelatedArticles(decodeCachedBriefing(value)?.related).map(item => item.id))];
}

export function parseCachedBriefing(value: unknown, sourceIds: number[], relatedIds: number[], sources: Article[] = [], issue?: {id: number; title: string}, opts?: { allowSourceIdsInRelated?: boolean }): StoredBriefingData | null {
  const data = decodeCachedBriefing(value);
  if (!data) return null;
  try {
    const body = Array.isArray(data.body) ? data.body.slice(0, 8).filter(item => text(item, 600) && sentences(item) >= 1 && sentences(item) <= 2) : [];
    const allowedSources = new Set(sourceIds);
    const allowedRelated = new Set(relatedIds);
    const perspectives = Array.isArray(data.perspectives) ? data.perspectives.slice(0, 8).filter(item => cachedPerspective(item, allowedSources)) : [];
    // `allowSourceIdsInRelated` lifts the source exclusion for team issues only:
    // their pinned original article is one of their own sources (2026-12-08
    // feedback), while a crawled issue's related items must stay disjoint from
    // its sources. The stored order decides the render order either way.
    const related = cachedRelatedArticles(data.related)
      .filter((item, i, all) => allowedRelated.has(item.id) && (opts?.allowSourceIdsInRelated === true || !allowedSources.has(item.id)) && all.findIndex(a => a.id === item.id) === i);
    // Cached rows keep the older, looser rules: a briefing generated before the
    // "-ㄹ까요?" question contract, or with topic chips, must stay readable.
    const question = cachedQuestion(data.question) ? data.question : null;
    const facts = Array.isArray(data.facts) ? data.facts.slice(0, 3).filter(item => haeyoParagraph(item, 300)) : null;
    const impacts = Array.isArray(data.impacts) ? data.impacts.slice(0, 4).filter(cachedImpact) : [];
    const unconfirmed = Array.isArray(data.unconfirmed) ? data.unconfirmed.slice(0, 10).filter(item => text(item, 240)) : [];
    const concerns = Array.isArray(data.concerns) ? data.concerns.slice(0, 4).filter(item => text(item, CONCERN_MAX_CHARS)) : [];
    const thought_start = validThoughtStart(data.thought_start) ? normalizeThoughtStart(data.thought_start) : null;
    if (!body.length && !perspectives.length && !question && !facts?.length && !impacts.length) return null;
    const members = sources.filter(s => allowedSources.has(s.id));
    const evidence = reviewedImpactEvidence(issue, members, data.impacts, data.facts) ?? cachedEvidence(data.impact_evidence, impacts, members);
    return {
      body, unconfirmed, perspectives, concerns, related, question, facts,
      ...(facts?.length && Array.isArray(data.facts) && facts.length === data.facts.length && Array.isArray(data.fact_titles) && data.fact_titles.length === facts.length && data.fact_titles.every(t => text(t, 60)) && { fact_titles: data.fact_titles }),
      ...(Array.isArray(data.related_reasons) && { related_reasons: data.related_reasons.slice(0, 8).filter(r => related.some(a => a.id === r?.id) && text(r.reason, 100)).map(({id, reason}) => ({id, reason})) }),
      impacts: impacts.length ? impacts : null, thought_start,
      ...(evidence.length ? { impact_evidence: evidence } : {}),
      input_source_ids: Array.isArray(data.input_source_ids) ? [...new Set(data.input_source_ids.filter(id => allowedSources.has(id)))] : null,
    };
  } catch { return null; }
}

// Cached rows keep the older, looser question rule (one sentence, one "?",
// ending in "요?"). Team-authored questions use the same rule so an admin edit
// is accepted exactly when the public projection would render it.
export function cachedQuestion(value: unknown): value is string {
  return text(value, 160) && sentences(value) === 1
    && (value.match(/\?/gu) ?? []).length === 1 && value.trim().endsWith("요?");
}

function validThoughtStart(value: unknown): value is BriefingThoughtStart {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const keys = Object.keys(item).sort().join(",");
  if (keys !== "issues,question" && keys !== "clues,issues,question") return false;
  if (item.clues !== undefined) {
    if (!Array.isArray(item.clues) || item.clues.length < 1 || item.clues.length > 6) return false;
    for (const raw of item.clues) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
      const clue = raw as Record<string, unknown>;
      const clueKeys = Object.keys(clue).sort().join(",");
      if (clueKeys !== "label" && clueKeys !== "desc,label") return false;
      if (!text(clue.label, 64) || (clue.desc !== undefined && !text(clue.desc, 160))) return false;
    }
    if (new Set((item.clues as Array<{ label: string }>).map(clue => clue.label.trim())).size !== item.clues.length) return false;
  }
  return text(item.question, 200) && sentences(item.question) === 1
    && (item.question.match(/\?/gu) ?? []).length === 1 && item.question.trim().endsWith("요?")
    && Array.isArray(item.issues) && item.issues.length === 4
    && item.issues.every(issue => text(issue, 32))
    && new Set((item.issues as string[]).map(issue => issue.trim())).size === 4;
}

function normalizeThoughtStart(value: unknown): BriefingThoughtStart {
  const item = value as BriefingThoughtStart;
  return {
    question: item.question.trim(),
    issues: item.issues.map(issue => issue.trim()),
    ...(item.clues ? { clues: item.clues.map(clue => ({ label: clue.label.trim(), ...(clue.desc ? { desc: clue.desc.trim() } : {}) })) } : {}),
  };
}

export function cachedImpact(value: unknown): value is BriefingImpact {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join(",") === "change,situation,unknown,worry"
    && text(item.situation, BRIEFING_LIMITS.impactSituation) && haeyoSentence(item.change, BRIEFING_LIMITS.impactSentence)
    && haeyoSentence(item.worry, BRIEFING_LIMITS.impactSentence) && haeyoSentence(item.unknown, BRIEFING_LIMITS.impactSentence);
}

function cachedPerspective(value: unknown, sources: Set<number>): value is BriefingPerspective {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join(",") === "alternative,claim,evidence,keyword,name,source_ref"
    && text(item.name, BRIEFING_LIMITS.name) && text(item.keyword, BRIEFING_LIMITS.keyword) && text(item.claim, BRIEFING_LIMITS.claim) && text(item.evidence, BRIEFING_LIMITS.evidence)
    && (item.alternative === null || text(item.alternative, BRIEFING_LIMITS.alternative))
    && Number.isSafeInteger(item.source_ref) && sources.has(item.source_ref as number);
}

// Related items may carry the optional media fields added 2026-12-08: `image_url`
// renders as the card thumbnail and `video_url` marks a video item. Both accept
// null or a bounded URL string, and older stored briefings without them keep
// parsing byte-for-byte unchanged.
const ARTICLE_MEDIA_KEYS: readonly string[] = ["image_url", "video_url"];

export function cachedArticle(value: unknown): value is Article {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const core = Object.keys(item).filter(key => !ARTICLE_MEDIA_KEYS.includes(key)).sort().join(",");
  if (core !== "ai_generated,category,id,provider,published_at,summary,summary_model,title,url") return false;
  if (ARTICLE_MEDIA_KEYS.some(key => key in item && !(item[key] === null || text(item[key], 2048)))) return false;
  return Number.isSafeInteger(item.id) && text(item.url, 2048) && text(item.title, 400) && text(item.provider, 120)
    && text(item.category, 40) && text(item.published_at, 80)
    && (item.summary === null || text(item.summary, 4000)) && typeof item.ai_generated === "boolean"
    && (item.summary_model === null || text(item.summary_model, 160));
}
