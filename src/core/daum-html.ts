import { decodeHTML } from "entities";
import type { Category } from "../types";

export type DaumCandidate = { url: string; title: string; publisher: string; category: Category };
export type DaumArticle = { title: string; publisher: string; publishedAt: string; body: string };

const TITLE_LIMIT = 400;
const PUBLISHER_LIMIT = 120;
const BODY_LIMIT = 20_000;

export function plainText(html: string, limit: number): string {
  const withoutActiveContent = html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  const text = decodeHTML(withoutActiveContent.replace(/<!--([\s\S]*?)-->/g, " ").replace(/<[^>]*>/g, " "));
  return Array.from(text.replace(/\s+/gu, " ").trim()).slice(0, limit).join("");
}

function attribute(attributes: string, name: string): string | null {
  const match = attributes.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"));
  return match ? decodeHTML(match[2]) : null;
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
    if (!/\bclass=["'][^"']*\btxt_info\b[^"']*["']/i.test(match[1])) continue;
    const publisher = plainText(match[2], PUBLISHER_LIMIT);
    if (publisher) return publisher;
  }
  return "";
}

export function parseDaumList(html: string, category: Category, expectedTitle: string): DaumCandidate[] {
  if (!matchesCategoryTitle(html, expectedTitle)) throw new Error("category_page_mismatch");
  const results: DaumCandidate[] = [];
  for (const list of html.matchAll(/<ul\b[^>]*class=["'][^"']*\blist_newsheadline2\b[^"']*["'][^>]*>([\s\S]*?)<\/ul\s*>/gi)) {
    for (const anchor of list[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
      const attributes = anchor[1];
      if (!/\bclass=["'][^"']*\bitem_newsheadline2\b[^"']*["']/i.test(attributes)) continue;
      const rawUrl = attribute(attributes, "href");
      const titleHtml = anchor[2].match(/<strong\b[^>]*class=["'][^"']*\btit_txt\b[^"']*["'][^>]*>([\s\S]*?)<\/strong\s*>/i)?.[1];
      if (!rawUrl || !titleHtml) continue;
      const title = plainText(titleHtml, TITLE_LIMIT);
      if (title) results.push({ url: rawUrl, title, publisher: publisherFromItem(anchor[2]), category });
      if (results.length >= 20) return results;
    }
  }
  return results;
}

export function parseDaumArticle(html: string, fallbackPublisher: string): DaumArticle {
  const titleValue = metaContent(html, "og:title") ?? html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? "";
  const title = plainText(titleValue, TITLE_LIMIT);
  const siteName = metaContent(html, "og:site_name") ?? "";
  const publisher = plainText(fallbackPublisher || siteName.replace(/^Daum\s*[|·]\s*/i, ""), PUBLISHER_LIMIT);
  const rawDate = metaContent(html, "og:regDate") ?? "";
  if (!title || !publisher || !/^\d{14}$/.test(rawDate)) throw new Error("invalid_article_metadata");
  const publishedAt = `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}T${rawDate.slice(8, 10)}:${rawDate.slice(10, 12)}:${rawDate.slice(12, 14)}+09:00`;

  const paragraphs = [...html.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p\s*>/gi)]
    .filter(match => /\bdmcf-ptype\s*=\s*(["'])general\1/i.test(match[1]))
    .map(match => plainText(match[2], BODY_LIMIT))
    .filter(Boolean);
  const body = Array.from(paragraphs.join("\n\n")).slice(0, BODY_LIMIT).join("");
  if (!body) throw new Error("article_body_missing");
  return { title, publisher, publishedAt, body };
}
