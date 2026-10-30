import { CATEGORIES } from "../types";

export const emailPattern = /^[^\s@]{1,64}@[^\s@]{1,190}$/u;
export const charCount = (value: string): number => Array.from(value).length;

/** Maximum public-nickname length in Unicode code points. */
export const NICKNAME_MAX = 20;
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
  if (charCount(trimmed) > NICKNAME_MAX) return false;
  for (const point of trimmed) {
    if (NICKNAME_DISALLOWED.test(point) && !NICKNAME_ALLOWED_FORMAT.test(point)) return false;
  }
  return true;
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
