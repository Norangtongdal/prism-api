import { safeImageUrl } from "./validation";
import { decodeHTML } from "entities";
import type { Category } from "../types";

export type DaumCandidate = { url: string; title: string; publisher: string; category: Category };
export type DaumArticle = { title: string; publisher: string; publishedAt: string; body: string; image: string | null };

const TITLE_LIMIT = 400;
const PUBLISHER_LIMIT = 120;
const BODY_LIMIT = 20_000;

export function plainText(html: string, limit: number): string {
  let withoutActiveContent = html;
  for (let depth = 0; depth < 16; depth += 1) {
    const stripped = withoutActiveContent.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
    if (stripped === withoutActiveContent) break;
    withoutActiveContent = stripped;
  }
  const unclosedActive = /<(script|style|noscript)\b[^>]*>/i.exec(withoutActiveContent);
  if (unclosedActive) {
    const closing = new RegExp(`<\\/${unclosedActive[1]}\\s*>`, "i");
    if (!closing.test(withoutActiveContent.slice(unclosedActive.index + unclosedActive[0].length))) {
      withoutActiveContent = withoutActiveContent.slice(0, unclosedActive.index);
    }
  }
  const text = decodeHTML(withoutActiveContent.replace(/<!--([\s\S]*?)-->/g, " ").replace(/<[^>]*>/g, " "));
  return Array.from(text.replace(/\s+/gu, " ").trim()).slice(0, limit).join("");
}

function attribute(attributes: string, name: string): string | null {
  const match = attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value === undefined ? null : decodeHTML(value);
}

function hasClass(attributes: string, className: string): boolean {
  return (attribute(attributes, "class") ?? "").split(/\s+/u).includes(className);
}

function elementsOf(html: string, tag: string): Array<{ attributes: string; inner: string }> {
  const tokens = new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi");
  const elements: Array<{ attributes: string; inner: string }> = [];
  let depth = 0;
  let contentStart = 0;
  let attributes = "";
  for (const token of html.matchAll(tokens)) {
    const value = token[0];
    if (value.startsWith("</")) {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0) elements.push({ attributes, inner: html.slice(contentStart, token.index) });
    } else if (!/\/\s*>$/u.test(value)) {
      if (depth === 0) {
        contentStart = (token.index ?? 0) + value.length;
        attributes = value.match(new RegExp(`^<${tag}\\b([\\s\\S]*?)>$`, "i"))?.[1] ?? "";
      }
      depth += 1;
    }
  }
  return elements;
}

function metaContent(html: string, property: string): string | null {
  for (const match of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attributes = match[1];
    if (attribute(attributes, "property") === property || attribute(attributes, "name") === property) {
      return attribute(attributes, "content");
    }
  }
  return null;
}

function matchesCategoryTitle(html: string, expectedTitle: string): boolean {
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1];
  if (title === undefined) return false;
  return plainText(title, 120).split("|").map(part => part.trim()).at(-1) === expectedTitle;
}

function publisherFromItem(html: string): string {
  for (const match of html.matchAll(/<span\b([^>]*)>([^<]*)<\/span\s*>/gi)) {
    if (!hasClass(match[1], "txt_info")) continue;
    const publisher = plainText(match[2], PUBLISHER_LIMIT);
    if (publisher) return publisher;
  }
  return "";
}

export function parseDaumList(html: string, category: Category, expectedTitle: string): DaumCandidate[] {
  if (!matchesCategoryTitle(html, expectedTitle)) throw new Error("category_page_mismatch");
  const results: DaumCandidate[] = [];
  const lists = elementsOf(html, "ul").filter(list => hasClass(list.attributes, "list_newsheadline2"));
  if (!lists.length) throw new Error("list_structure_unsupported");
  for (const list of lists) {
    for (const anchor of list.inner.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
      const attributes = anchor[1];
      if (!hasClass(attributes, "item_newsheadline2")) continue;
      const rawUrl = attribute(attributes, "href");
      const titleHtml = [...anchor[2].matchAll(/<strong\b([^>]*)>([\s\S]*?)<\/strong\s*>/gi)]
        .find(match => hasClass(match[1], "tit_txt"))?.[2];
      if (!rawUrl || !titleHtml) continue;
      const title = plainText(titleHtml, TITLE_LIMIT);
      if (title && !results.some(candidate => candidate.url === rawUrl)) {
        results.push({ url: rawUrl, title, publisher: publisherFromItem(anchor[2]), category });
      }
      if (results.length >= 20) return results;
    }
  }
  if (!results.length) throw new Error("list_structure_unsupported");
  return results;
}

export function parseDaumArticle(html: string, fallbackPublisher: string): DaumArticle {
  const titleValue = metaContent(html, "og:title") ?? html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? "";
  const title = plainText(titleValue, TITLE_LIMIT);
  const siteName = metaContent(html, "og:site_name") ?? "";
  const publisher = plainText(fallbackPublisher || siteName.replace(/^Daum\s*[|·]\s*/i, ""), PUBLISHER_LIMIT);
  const rawDate = metaContent(html, "og:regDate") ?? "";
  if (!title || !publisher || !validDaumDate(rawDate)) throw new Error("invalid_article_metadata");
  const publishedAt = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}T${rawDate.slice(8, 10)}:${rawDate.slice(10, 12)}:${rawDate.slice(12, 14)}+09:00`;

  const paragraphs = [...html.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p\s*>/gi)]
    .filter(match => /\bdmcf-ptype\s*=\s*(["'])general\1/i.test(match[1]))
    .map(match => plainText(match[2], BODY_LIMIT))
    .filter(Boolean);
  const body = Array.from(paragraphs.join("\n\n")).slice(0, BODY_LIMIT).join("");
  if (!body) throw new Error("article_body_missing");
  const ogImage = metaContent(html, "og:image");
  const image = safeImageUrl(ogImage) ? ogImage : null;
  return { title, publisher, publishedAt, body, image };
}

// Daum metadata sanity: og:regDate carries a 14-digit KST stamp; the year
// must be a plausibly real news year so a corrupted stamp can neither flow
// into the clustering window math nor fabricate ancient publish times.
const MIN_YEAR = 1996;
const MAX_YEAR = 2100;

function validDaumDate(value: string): boolean {
  if (!/^\d{14}$/u.test(value)) return false;
  const year = Number(value.slice(0, 4));
  if (year < MIN_YEAR || year > MAX_YEAR) return false;
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10));
  const minute = Number(value.slice(10, 12));
  const second = Number(value.slice(12, 14));
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    && date.getUTCHours() === hour && date.getUTCMinutes() === minute && date.getUTCSeconds() === second;
}
