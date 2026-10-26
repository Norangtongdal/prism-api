import { CATEGORIES } from "../types";

export const emailPattern = /^[^\s@]{1,64}@[^\s@]{1,190}$/u;
export const charCount = (value: string): number => Array.from(value).length;

export function safeLink(value: unknown, provider: string): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\x00-\x1f]/.test(value)) {
    return false;
  }
  try {
    const parsed = new URL(value);
    const allowed = provider === "naver"
      ? ["news.naver.com", "n.news.naver.com"]
      : ["v.daum.net", "news.daum.net"];
    return parsed.protocol === "https:"
      && allowed.includes(parsed.hostname.toLowerCase())
      && !parsed.username
      && !parsed.password;
  } catch {
    return false;
  }
}

export function validCategory(value: unknown): boolean {
  return typeof value === "string" && CATEGORIES.includes(value as typeof CATEGORIES[number]);
}
