import type { Article, BriefingData as StoredBriefingData, BriefingImpact, BriefingPerspective, BriefingThoughtStart } from "../types";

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
  question: string;
  thought_start: BriefingThoughtStart;
  facts: [string, string];
  impacts: [BriefingImpact, BriefingImpact, BriefingImpact] | [BriefingImpact, BriefingImpact, BriefingImpact, BriefingImpact];
  applies_to: string;
};

export type BriefingData = Omit<BriefingDraft, "summary" | "related_refs"> & {
  related: Array<{ id: number; url: string; title: string; provider: string; category: string; published_at: string; summary: string | null; ai_generated: boolean; summary_model: string | null }>;
};

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && Array.from(value).length <= max;
}

// Same bound as perspective keywords: each concern is a short Korean noun phrase used as a chip.
const CONCERN_MAX_CHARS = 32;

// An impact chip must be a short noun phrase, not a sentence, paragraph or bare
// number. This is a shape check only: a Korean suffix list cannot decide who is
// a stakeholder (it would reject 어린이·선수·농가 while accepting 투자·병원·항공사),
// so the prompt's examples and the editorial review of real briefings carry that
// judgement.
const LABEL_MAX_CHARS = 32;
const LABEL_SENTENCE_PUNCTUATION = /[.!?。！？]/u;
const LABEL_VERBAL_ENDING = /(?:요|다|죠|냐|까|음|함)$/u;

function sentences(value: string): number {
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
  | "thought_start" | "applies_to";

function haeyoSentence(value: unknown, max: number): value is string {
  return text(value, max) && sentences(value) === 1 && /요[.!?]$/u.test(value.trim());
}

// 30초 상황 정리 paragraphs: a narrative paragraph may hold two 해요체 sentences.
function haeyoParagraph(value: unknown, max: number): value is string {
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
  if (!text(value, LABEL_MAX_CHARS)) return false;
  const label = value.trim();
  if (LABEL_SENTENCE_PUNCTUATION.test(label)) return false;
  if (LABEL_VERBAL_ENDING.test(label)) return false;
  return !/^[0-9\s.,%~]+$/u.test(label);
}

// First failing check among the three editorial sections, or null. One helper so
// generated drafts and the reviewed patch data cannot drift apart.
export function briefingSectionFailure(value: unknown): BriefingSectionCheck | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "question";
  const data = value as Record<string, unknown>;
  if (!tentativeQuestion(data.question, 160)) return "question";
  if (!Array.isArray(data.facts) || data.facts.length !== 2 || !data.facts.every(item => haeyoParagraph(item, 300))) return "facts";
  if (!Array.isArray(data.impacts) || data.impacts.length < 3 || data.impacts.length > 4) return "impacts_count";
  const situations = new Set<string>();
  for (const item of data.impacts) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return "impact_shape";
    const impact = item as Record<string, unknown>;
    if (Object.keys(impact).sort().join(",") !== "change,situation,unknown,worry") return "impact_shape";
    if (!impactLabel(impact.situation)) return "impact_label";
    if (!haeyoSentence(impact.change, 240) || !haeyoSentence(impact.worry, 240)
      || !haeyoSentence(impact.unknown, 240)) return "impact_text";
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
  if (Object.keys(raw).sort().join(",") !== "applies_to,body,concerns,facts,impacts,perspectives,question,related_refs,summary,thought_start,unconfirmed") return fail("required_fields");
  if (!text(raw.summary, 1000)) return fail("summary");
  const sectionFailure = briefingSectionFailure(raw);
  if (sectionFailure) return fail(sectionFailure);
  if (!validThoughtStart(raw.thought_start)) return fail("thought_start");
  const impacts: BriefingImpact[] = (raw.impacts as Record<string, unknown>[]).map(impact => ({
    situation: (impact.situation as string).trim(), change: (impact.change as string).trim(),
    worry: (impact.worry as string).trim(), unknown: (impact.unknown as string).trim(),
  }));
  if (!text(raw.applies_to, 480) || sentences(raw.applies_to) < 1 || sentences(raw.applies_to) > 2
    || !/요[.!?]$/u.test(raw.applies_to.trim())) return fail("applies_to");
  if (!Array.isArray(raw.body) || raw.body.length < 1 || raw.body.length > 8) return fail("body_count");
  if (!raw.body.every(item => text(item, 600))) return fail("body_text");
  if (!raw.body.every(item => sentences(item as string) >= 1 && sentences(item as string) <= 2)) return fail("body_sentence_count");
  if (!Array.isArray(raw.unconfirmed) || raw.unconfirmed.length > 10 || !raw.unconfirmed.every(item => text(item, 240))) return fail("unconfirmed");
  if (!Array.isArray(raw.perspectives) || raw.perspectives.length > 8) return fail("perspectives_count");
  if (!Array.isArray(raw.concerns) || raw.concerns.length > 4 || !raw.concerns.every(item => text(item, CONCERN_MAX_CHARS))) return fail("concerns_count");
  const sources = new Set(sourceIds);
  const perspectives: BriefingPerspectiveDraft[] = [];
  for (const item of raw.perspectives) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return fail("perspective_shape");
    const perspective = item as Record<string, unknown>;
    if (Object.keys(perspective).sort().join(",") !== "alternative,claim,evidence,keyword,name,source_ref") return fail("perspective_shape");
    if (!text(perspective.name, 60) || !text(perspective.keyword, 32) || !text(perspective.claim, 500)
      || !text(perspective.evidence, 500) || !(perspective.alternative === null || text(perspective.alternative, 400))) return fail("perspective_text");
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
  return {
    summary: raw.summary.trim(), body: (raw.body as string[]).map(item => item.trim()),
    unconfirmed: (raw.unconfirmed as string[]).map(item => item.trim()), perspectives,
    concerns: [...new Set((raw.concerns as string[]).map(item => item.trim()))], related_refs: related as number[],
    question: (raw.question as string).trim(), thought_start: normalizeThoughtStart(raw.thought_start),
    facts: (raw.facts as string[]).map(item => item.trim()) as [string, string],
    impacts: impacts as BriefingDraft["impacts"], applies_to: raw.applies_to.trim(),
  };
}

export function parseCachedBriefing(value: unknown, sourceIds: number[], relatedIds: number[]): StoredBriefingData | null {
  if (typeof value !== "string" || value.length > 64_000) return null;
  try {
    const raw: unknown = JSON.parse(value);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const data = raw as Record<string, unknown>;
    const keys = Object.keys(data).sort().join(",");
    const allowedKeys = new Set(["body", "concerns", "perspectives", "related", "unconfirmed", "question", "facts", "impacts", "applies_to", "thought_start"]);
    if (Object.keys(data).some(key => !allowedKeys.has(key))) return null;
    if (!["body,perspectives,related,unconfirmed", "body,concerns,perspectives,related,unconfirmed"].includes(
      keys.split(",").filter(key => !["question", "facts", "impacts", "applies_to", "thought_start"].includes(key)).join(","))) return null;
    if (!Array.isArray(data.body) || data.body.length < 1 || data.body.length > 8
      || !data.body.every(item => text(item, 600) && sentences(item) >= 1 && sentences(item) <= 2)
      || !Array.isArray(data.unconfirmed) || data.unconfirmed.length > 10 || !data.unconfirmed.every(item => text(item, 240))
      || !Array.isArray(data.perspectives) || data.perspectives.length > 8
      || !Array.isArray(data.related) || data.related.length > 8) return null;
    const allowedSources = new Set(sourceIds);
    const allowedRelated = new Set(relatedIds);
    if (!data.perspectives.every(item => cachedPerspective(item, allowedSources)) || !data.related.every(cachedArticle)
      || !data.related.every(item => allowedRelated.has(item.id) && !allowedSources.has(item.id))
      || new Set(data.related.map(item => item.id)).size !== data.related.length) return null;
    if (data.concerns !== undefined && (!Array.isArray(data.concerns) || data.concerns.length > 4 || !data.concerns.every(item => text(item, CONCERN_MAX_CHARS)))) return null;
    // Cached rows keep the older, looser rules: a briefing generated before the
    // "-ㄹ까요?" question contract, or with topic chips, must stay readable.
    if (data.question != null && (!text(data.question, 160) || sentences(data.question) !== 1
      || (data.question.match(/\?/gu) ?? []).length !== 1 || !data.question.trim().endsWith("요?"))) return null;
    if (data.facts != null && (!Array.isArray(data.facts) || data.facts.length !== 2 || !data.facts.every(item => haeyoParagraph(item, 300)))) return null;
    if (data.impacts != null && (!Array.isArray(data.impacts) || data.impacts.length < 3 || data.impacts.length > 4
      || !data.impacts.every(cachedImpact) || new Set(data.impacts.map(item => (item as BriefingImpact).situation)).size !== data.impacts.length)) return null;
    if (data.applies_to != null && (!text(data.applies_to, 480) || sentences(data.applies_to) < 1 || sentences(data.applies_to) > 2
      || !/요[.!?]$/u.test(data.applies_to.trim()))) return null;
    if (data.thought_start != null && !validThoughtStart(data.thought_start)) return null;
    return {
      ...data,
      concerns: (data.concerns as string[] | undefined) ?? [],
      question: (data.question as string | null | undefined) ?? null,
      facts: (data.facts as string[] | null | undefined) ?? null,
      impacts: (data.impacts as BriefingImpact[] | null | undefined) ?? null,
      applies_to: (data.applies_to as string | null | undefined) ?? null,
      thought_start: data.thought_start == null ? null : normalizeThoughtStart(data.thought_start),
    } as unknown as StoredBriefingData;
  } catch { return null; }
}

function validThoughtStart(value: unknown): value is BriefingThoughtStart {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join(",") === "issues,question"
    && text(item.question, 200) && sentences(item.question) === 1
    && (item.question.match(/\?/gu) ?? []).length === 1 && item.question.trim().endsWith("요?")
    && Array.isArray(item.issues) && item.issues.length === 4
    && item.issues.every(issue => text(issue, 32))
    && new Set((item.issues as string[]).map(issue => issue.trim())).size === 4;
}

function normalizeThoughtStart(value: unknown): BriefingThoughtStart {
  const item = value as BriefingThoughtStart;
  return { question: item.question.trim(), issues: item.issues.map(issue => issue.trim()) };
}

function cachedImpact(value: unknown): value is BriefingImpact {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join(",") === "change,situation,unknown,worry"
    && text(item.situation, 32) && haeyoSentence(item.change, 240)
    && haeyoSentence(item.worry, 240) && haeyoSentence(item.unknown, 240);
}

function cachedPerspective(value: unknown, sources: Set<number>): value is BriefingPerspective {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join(",") === "alternative,claim,evidence,keyword,name,source_ref"
    && text(item.name, 60) && text(item.keyword, 32) && text(item.claim, 500) && text(item.evidence, 500)
    && (item.alternative === null || text(item.alternative, 400))
    && Number.isSafeInteger(item.source_ref) && sources.has(item.source_ref as number);
}

function cachedArticle(value: unknown): value is Article {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).sort().join(",") === "ai_generated,category,id,provider,published_at,summary,summary_model,title,url"
    && Number.isSafeInteger(item.id) && text(item.url, 2048) && text(item.title, 400) && text(item.provider, 120)
    && text(item.category, 40) && text(item.published_at, 80)
    && (item.summary === null || text(item.summary, 4000)) && typeof item.ai_generated === "boolean"
    && (item.summary_model === null || text(item.summary_model, 160));
}
