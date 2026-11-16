//! Derived AI rewrite pipeline core: sentence splitting, attribution/licence
//! exclusion, the seeded 10% removal, payload validation, and the verbatim-copy
//! guard. Pure data in, pure data out — the adapters own D1, provider calls and
//! billing.
//!
//! Data flow (DEC-261116-article-rewrite-pipeline-4a7e):
//! `body` (crawled, unchanged, private) → sentences → excluded sentences
//! removed (`cleaned`) → 10% of `cleaned` removed by a persisted seed
//! (`degraded`, transient) → report → report + `cleaned` → rewritten article.

export const ARTICLE_REPORT_MAX_INPUT_BYTES = 12_000;
export const ARTICLE_REWRITE_SOURCE_MAX_BYTES = 24_000;
export const ARTICLE_REWRITE_MAX_INPUT_BYTES = 32_000;
export const REWRITE_VERBATIM_RATIO_LIMIT = 0.65;
export const REWRITE_VERBATIM_SENTENCE_MIN_LENGTH = 30;
const REWRITE_VERBATIM_NGRAM = 5;
const REWRITE_PARAGRAPH_MIN = 2;
const REWRITE_PARAGRAPH_MAX = 12;
const REWRITE_PARAGRAPH_MAX_LENGTH = 600;
const REPORT_SUMMARY_MAX_LENGTH = 600;
const REPORT_KEY_POINT_MIN = 2;
const REPORT_KEY_POINT_MAX = 6;
const REPORT_KEY_POINT_MAX_LENGTH = 300;
const REPORT_CONTEXT_MAX_LENGTH = 800;
const REPORT_UNCONFIRMED_MAX = 8;
const REPORT_UNCONFIRMED_MAX_LENGTH = 240;

export type ArticleReport = {
  summary: string;
  key_points: string[];
  context: string;
  unconfirmed: string[];
};

export type RewritePrep = {
  /** Sentences with byline/licence/dateline/credit sentences removed. */
  cleaned: string[];
  /** Number of eligible sentences (`cleaned.length`). */
  eligible: number;
  /** Sentences the seeded 10% removal took out of `cleaned`. */
  removed: number;
  /** `cleaned` minus the removed sentences; transient, never stored. */
  degraded: string[];
};

const SENTENCE_TERMINATORS: ReadonlySet<string> = new Set([".", "!", "?", "。", "！", "？"]);
const CLOSING_CHARACTERS: ReadonlySet<string> = new Set([
  '"', "'", "”", "’", "»", ")", "]", "}", "」", "』", "》", "】",
]);

const BYLINE_TITLE = /(?:기자|특파원|통신원|논설위원)(?=\s|$|[.,·)\]])/u;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/u;
const LICENCE = /copyright|©|ⓒ|무단\s*전재|재배포\s*금지|AI\s*학습|저작권자|all rights reserved/iu;
const DATELINE = /^(?:[^\s=]{1,24}=\s*)?(?:연합뉴스|뉴시스|뉴스1)/u;
const CREDIT = /^(?:사진|자료)=/u;

/// Split the crawled body into sentences. Paragraphs are separated by a blank
/// line; inside a paragraph a sentence ends at `.`/`!`/`?`/`。`/`！`/`？`
/// followed by whitespace, a closing quote, or the end of the paragraph. A dot
/// between two digits never ends a sentence, so `3.5%` and `U.S.` stay whole.
export function splitSentences(text: string): string[] {
  return text
    .split(/\n{2,}/u)
    .map(paragraph => paragraph.trim())
    .filter(Boolean)
    .flatMap(splitParagraph);
}

function splitParagraph(paragraph: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (let index = 0; index < paragraph.length; index += 1) {
    const character = paragraph[index];
    if (!SENTENCE_TERMINATORS.has(character)) continue;
    if (character === "." && isDigit(paragraph[index - 1]) && isDigit(paragraph[index + 1])) continue;
    // Dotted abbreviations such as `U.S` or `e.g` never end a sentence.
    if (character === "." && endsWithDottedAbbreviation(paragraph.slice(0, index))) continue;
    let end = index + 1;
    while (end < paragraph.length && CLOSING_CHARACTERS.has(paragraph[end])) end += 1;
    const next = paragraph[end];
    if (next !== undefined && !/\s/u.test(next)) continue;
    const sentence = paragraph.slice(start, end).trim();
    if (sentence) sentences.push(sentence);
    start = end;
    index = end - 1;
  }
  const tail = paragraph.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

function isDigit(value: string | undefined): boolean {
  return value !== undefined && value >= "0" && value <= "9";
}

/// `U.S`, `e.g`, `A.B` — one or more `letter.` groups closed by a letter.
function endsWithDottedAbbreviation(prefix: string): boolean {
  return /(?:^|[^\p{L}])(?:\p{L}\.)+\p{L}$/u.test(prefix);
}

/// Attribution and licence sentences are dropped before any provider call so
/// bylines, reporter emails and copyright notices never reach the model or the
/// published rewrite.
export function isExcludedSentence(sentence: string): boolean {
  const trimmed = sentence.trim();
  return BYLINE_TITLE.test(trimmed)
    || EMAIL.test(trimmed)
    || LICENCE.test(trimmed)
    || DATELINE.test(trimmed)
    || CREDIT.test(trimmed);
}

/// Sentences removed from an article: 10% of the eligible sentences rounded up
/// with a floor of one. An article with fewer than two eligible sentences is
/// excluded from the pipeline (0), because removing its only sentence would
/// leave nothing to report on.
export function removalCount(eligible: number): number {
  if (eligible < 2) return 0;
  return Math.max(1, Math.ceil(eligible * 0.1));
}

/// Deterministic 32-bit PRNG (mulberry32). The seed is persisted with the
/// article so the same removal is reproducible from the stored row.
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/// Indices of the sentences removed from `cleaned`, chosen by a partial
/// Fisher-Yates shuffle driven by the seeded PRNG.
export function removalIndices(eligible: number, removed: number, seed: number): number[] {
  if (removed <= 0 || eligible <= 0) return [];
  const random = mulberry32(seed);
  const order = Array.from({ length: eligible }, (_, index) => index);
  const picked: number[] = [];
  const take = Math.min(removed, eligible);
  for (let index = 0; index < take; index += 1) {
    const swap = index + Math.floor(random() * (eligible - index));
    const chosen = order[swap];
    order[swap] = order[index];
    order[index] = chosen;
    picked.push(chosen);
  }
  return picked.sort((left, right) => left - right);
}

/// Build `cleaned`/`degraded` for one article body. The seed is the persisted
/// `rewrite_seed`, so the same row always yields the same removal.
export function prepareRewrite(body: string, seed: number): RewritePrep {
  const cleaned = splitSentences(body).filter(sentence => !isExcludedSentence(sentence));
  const eligible = cleaned.length;
  const removed = removalCount(eligible);
  const dropped = new Set(removalIndices(eligible, removed, seed));
  const degraded = cleaned.filter((_, index) => !dropped.has(index));
  return { cleaned, eligible, removed, degraded };
}

/// Join whole sentences up to a UTF-8 byte budget, never cutting one in half.
export function trimAtSentenceBoundary(sentences: string[], maxBytes: number): string {
  const encoder = new TextEncoder();
  const kept: string[] = [];
  let bytes = 0;
  for (const sentence of sentences) {
    const size = encoder.encode(sentence).byteLength + (kept.length > 0 ? 2 : 0);
    if (bytes + size > maxBytes) break;
    kept.push(sentence);
    bytes += size;
  }
  return kept.join("\n\n");
}

/// Trim whole sentences so the wrapped JSON payload stays inside `maxBytes`.
/// JSON escaping of quotes/backslashes can exceed the estimate, so the encoded
/// payload is re-measured and whole trailing sentences are dropped until it
/// fits.
export function trimPayloadAtSentenceBoundary(
  sentences: string[],
  maxBytes: number,
  wrap: (text: string) => string,
): string {
  const overhead = new TextEncoder().encode(wrap("")).byteLength;
  let kept = trimAtSentenceBoundary(sentences, Math.max(0, maxBytes - overhead))
    .split("\n\n")
    .filter(Boolean);
  let payload = wrap(kept.join("\n\n"));
  while (utf8Bytes(payload) > maxBytes && kept.length > 0) {
    kept = kept.slice(0, -1);
    payload = wrap(kept.join("\n\n"));
  }
  return payload;
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!cleaned || Array.from(cleaned).length > maxLength) return null;
  return cleaned;
}

function cleanList(value: unknown, min: number, max: number, maxLength: number): string[] | null {
  if (!Array.isArray(value) || value.length < min || value.length > max) return null;
  const items: string[] = [];
  for (const entry of value) {
    const cleaned = cleanText(entry, maxLength);
    if (cleaned === null) return null;
    items.push(cleaned);
  }
  return items;
}

/// Validate a provider or stored report payload against the strict contract.
export function parseArticleReport(value: unknown): ArticleReport | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const summary = cleanText(record.summary, REPORT_SUMMARY_MAX_LENGTH);
  const keyPoints = cleanList(record.key_points, REPORT_KEY_POINT_MIN, REPORT_KEY_POINT_MAX, REPORT_KEY_POINT_MAX_LENGTH);
  const context = cleanText(record.context, REPORT_CONTEXT_MAX_LENGTH);
  const unconfirmed = cleanList(record.unconfirmed, 0, REPORT_UNCONFIRMED_MAX, REPORT_UNCONFIRMED_MAX_LENGTH);
  if (summary === null || keyPoints === null || context === null || unconfirmed === null) return null;
  return { summary, key_points: keyPoints, context, unconfirmed };
}

/// Re-validate the stored report JSON; a corrupt row degrades to no rewrite.
export function parseStoredReport(json: string): ArticleReport | null {
  try {
    return parseArticleReport(JSON.parse(json));
  } catch {
    return null;
  }
}

/// Validate the rewritten article body: 2–12 nonblank paragraphs.
export function parseRewriteBody(value: unknown): string[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  return cleanList(record.body, REWRITE_PARAGRAPH_MIN, REWRITE_PARAGRAPH_MAX, REWRITE_PARAGRAPH_MAX_LENGTH);
}

/// Normalize text for copy detection: lowercase letters/digits only, one space
/// between tokens, so punctuation and spacing cannot hide a copied sentence.
export function normalizeForCompare(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/// True when a normalized source sentence of at least
/// REWRITE_VERBATIM_SENTENCE_MIN_LENGTH characters survives verbatim.
export function hasVerbatimSentence(sourceSentences: string[], rewrittenBody: string[]): boolean {
  const rewritten = normalizeForCompare(rewrittenBody.join(" "));
  return sourceSentences.some((sentence) => {
    const normalized = normalizeForCompare(sentence);
    return normalized.length >= REWRITE_VERBATIM_SENTENCE_MIN_LENGTH && rewritten.includes(normalized);
  });
}

/// Share of the rewrite's 5-grams that also appear in the source (0–1). This is
/// the containment measure: a rewrite assembled from source word runs scores
/// near 1, independent prose near 0.
export function verbatimRatio(sourceSentences: string[], rewrittenBody: string[]): number {
  const rewritten = ngrams(normalizeForCompare(rewrittenBody.join(" ")).split(" ").filter(Boolean));
  if (rewritten.length === 0) return 0;
  const source = new Set(ngrams(normalizeForCompare(sourceSentences.join(" ")).split(" ").filter(Boolean)));
  const matched = rewritten.filter(gram => source.has(gram)).length;
  return matched / rewritten.length;
}

function ngrams(tokens: string[]): string[] {
  if (tokens.length < REWRITE_VERBATIM_NGRAM) return tokens.length > 0 ? [tokens.join(" ")] : [];
  const grams: string[] = [];
  for (let index = 0; index + REWRITE_VERBATIM_NGRAM <= tokens.length; index += 1) {
    grams.push(tokens.slice(index, index + REWRITE_VERBATIM_NGRAM).join(" "));
  }
  return grams;
}

/// The duplicate guard applied before a rewrite is stored.
export function rewriteDuplication(sourceSentences: string[], rewrittenBody: string[]): { verbatim: boolean; ratio: number } {
  return {
    verbatim: hasVerbatimSentence(sourceSentences, rewrittenBody),
    ratio: verbatimRatio(sourceSentences, rewrittenBody),
  };
}
