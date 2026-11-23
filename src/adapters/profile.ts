import { DEFAULT_NICKNAME } from "../core/validation";
import { claimNickname, normalizeNickname } from "./nickname";

/** Public profile and recommendation settings, read/written through the account
 *  boundary. The public nickname is intentionally separate from `users.email`
 *  so no response path can fall back to the email local part. */
export type Profile = { nickname: string };
export type RecommendationSettings = { personalization: boolean };

/** The stored nickname, or the neutral default when an account never set one
 *  (also covers rows created before the nickname column existed). */
export function displayNickname(stored: string | null | undefined): string {
  const trimmed = typeof stored === "string" ? stored.trim() : "";
  return trimmed.length === 0 ? DEFAULT_NICKNAME : trimmed;
}

export async function getProfile(db: D1Database, userId: number): Promise<Profile> {
  const row = await db.prepare("SELECT nickname FROM users WHERE id=?")
    .bind(userId).first<{ nickname: string | null }>();
  return { nickname: displayNickname(row?.nickname) };
}

export async function updateProfile(db: D1Database, userId: number, nickname: string): Promise<Profile | null> {
  const value = normalizeNickname(nickname);
  if (!await claimNickname(db, userId, value)) return null;
  return { nickname: value };
}

/** Personalization defaults to on when the account has no stored preference, so
 *  existing accounts keep today's interest-first ordering until they opt out. */
export async function getRecommendationSettings(db: D1Database, userId: number): Promise<RecommendationSettings> {
  const row = await db.prepare("SELECT personalization FROM user_recommendation_settings WHERE user_id=?")
    .bind(userId).first<{ personalization: number }>();
  return { personalization: row ? row.personalization !== 0 : true };
}

export async function updateRecommendationSettings(db: D1Database, userId: number, personalization: boolean): Promise<RecommendationSettings> {
  await db.prepare(`INSERT INTO user_recommendation_settings(user_id,personalization) VALUES(?,?)
    ON CONFLICT(user_id) DO UPDATE SET personalization=excluded.personalization`)
    .bind(userId, personalization ? 1 : 0).run();
  return { personalization };
}
