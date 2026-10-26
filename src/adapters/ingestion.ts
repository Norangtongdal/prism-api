import type { Env } from "../types";
import { safeLink } from "../core/validation";
import { decodeHTML } from "entities";

const MAX_RESPONSE = 262144;

export function plain(value: unknown): string {
  if (typeof value !== "string") return "";
  const stripped = value.replace(/<[^>]*>/g, "");
  return Array.from(decodeHTML(stripped).trim()).slice(0, 400).join("");
}

async function limitedBody(response: Response, controller: AbortController): Promise<string> {
  if (!response.body) throw new Error("empty_body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_RESPONSE) {
      await reader.cancel();
      controller.abort();
      throw new Error("body_too_large");
    }
    chunks.push(value);
  }
  const output = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(output);
}

export async function search(env: Env, provider: "naver" | "daum", category: string): Promise<Array<Record<string, string>>> {
  let url: string;
  const headers: Record<string, string> = {};
  if (provider === "naver") {
    if (!env.NAVER_CLIENT_ID || !env.NAVER_CLIENT_SECRET) return [];
    const params = new URLSearchParams({ query: category, display: "20", sort: "date" });
    url = `https://openapi.naver.com/v1/search/news.json?${params}`;
    headers["X-Naver-Client-Id"] = env.NAVER_CLIENT_ID;
    headers["X-Naver-Client-Secret"] = env.NAVER_CLIENT_SECRET;
  } else {
    if (!env.KAKAO_REST_KEY) return [];
    const params = new URLSearchParams({ query: `site:v.daum.net ${category}`, size: "20", sort: "recency" });
    url = `https://dapi.kakao.com/v2/search/web?${params}`;
    headers.Authorization = `KakaoAK ${env.KAKAO_REST_KEY}`;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, { headers, redirect: "manual", signal: controller.signal });
    if (!response.ok || response.status >= 300) throw new Error("provider_status");
    const responseBody = await limitedBody(response, controller);
    const data: unknown = JSON.parse(responseBody);
    if (!data || typeof data !== "object") throw new Error("invalid_payload");
    const property = provider === "naver" ? "items" : "documents";
    const records = (data as Record<string, unknown>)[property];
    if (!Array.isArray(records)) throw new Error("invalid_records");
    return records.slice(0, 20).flatMap((item): Array<Record<string, string>> => {
      if (!item || typeof item !== "object") return [];
      const value = item as Record<string, unknown>;
      const linkProperty = provider === "naver" ? "link" : "url";
      const link = value[linkProperty];
      const title = plain(value.title);
      if (!safeLink(link, provider) || !title) return [];
      const dateProperty = provider === "naver" ? "pubDate" : "datetime";
      const published = value[dateProperty];
      const publishedAt = typeof published === "string" ? published.slice(0, 80) : "";
      return [{ url: link, title, provider, published_at: publishedAt }];
    });
  } finally {
    clearTimeout(timer);
  }
}
