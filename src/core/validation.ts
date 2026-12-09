import { CATEGORIES } from "../types";

export const emailPattern = /^[^\s@]{1,64}@[^\s@]{1,190}$/u;
export const charCount = (value: string): number => Array.from(value).length;

/** Minimum public-nickname length in Unicode code points (MVP: 2–10). */
export const NICKNAME_MIN = 2;
/** Maximum public-nickname length in Unicode code points (demo: 2–12). */
export const NICKNAME_MAX = 12;
/** Neutral public nickname. It never contains email data, so an account that
 *  never chose a nickname still has a non-identifying display name. */
export const DEFAULT_NICKNAME = "프리즘 사용자";
/** Control and format characters (C0/C1, DEL, bidi overrides, zero-width and
 *  other invisible formatting) that must never enter a public nickname: they
 *  let one name render as another and hide content from the reader. */
const NICKNAME_DISALLOWED = /[\p{Cc}\p{Cf}]/u;
/** The two zero-width joiners stay allowed: legitimate scripts (Indic/Arabic)
 *  and emoji sequences require them, so rejecting them would break real names. */
const NICKNAME_ALLOWED_FORMAT = /[\u200c\u200d]/u;
/** A chosen public nickname is only a display string, so duplicates are allowed.
 *  It must survive trimming and must not smuggle control or invisible format
 *  characters into comment, profile and block-list responses. */
export function validNickname(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  const count = charCount(trimmed);
  if (count < NICKNAME_MIN || count > NICKNAME_MAX) return false;
  for (const point of trimmed) {
    if (NICKNAME_DISALLOWED.test(point) && !NICKNAME_ALLOWED_FORMAT.test(point)) return false;
  }
  return true;
}

/** Device keys are app-generated opaque identifiers: 16–64 characters of
 *  `[A-Za-z0-9_-]`. Anything else is rejected so a device key cannot smuggle
 *  structure into the users table or into a response. */
export const deviceKeyPattern = /^[A-Za-z0-9_-]{16,64}$/u;
export function validDeviceKey(value: unknown): value is string {
  return typeof value === "string" && deviceKeyPattern.test(value);
}

// Representative article photos (MVP 8010:156). Only the hosts observed in a live Daum article's
// og:image are accepted: img1.daumcdn.net (resizer) and t1.daumcdn.net (origin), both https.
// A photo from any other host is dropped at the crawl boundary (no image shown), not proxied.
export const IMAGE_HOSTS = ["img1.daumcdn.net", "t1.daumcdn.net"];
const IMAGE_URL_LIMIT = 1000;

export function safeImageUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > IMAGE_URL_LIMIT || /[\x00-\x1f\s]/.test(value)) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:"
      && IMAGE_HOSTS.includes(parsed.hostname.toLowerCase())
      && !parsed.username
      && !parsed.password;
  } catch {
    return false;
  }
}

export function safeLink(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\x00-\x1f]/.test(value)) {
    return false;
  }
  try {
    const parsed = new URL(value);
    const allowed = ["v.daum.net", "news.daum.net"];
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
