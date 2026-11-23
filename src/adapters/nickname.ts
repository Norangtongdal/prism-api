export const normalizeNickname = (value: string): string => value.trim().normalize("NFC");

/** Atomically reserve a new normalized nickname without rewriting legacy users. */
export async function claimNickname(db: D1Database, userId: number, value: string): Promise<boolean> {
  const nickname = normalizeNickname(value);
  const current = await db.prepare("SELECT nickname FROM users WHERE id=?")
    .bind(userId).first<{ nickname: string | null }>();
  if (!current) return false;
  const currentNormalized = normalizeNickname(current.nickname ?? "");
  if (nickname === currentNormalized) return true; // Existing duplicate owners can keep their name.

  const legacy = await db.prepare("SELECT id,nickname FROM users WHERE id<>? AND nickname IS NOT NULL")
    .bind(userId).all<{ id: number; nickname: string }>();
  if (legacy.results.some(row => normalizeNickname(row.nickname) === nickname)) return false;

  const results = await db.batch([
    db.prepare(`DELETE FROM nickname_claims WHERE user_id=? AND normalized_nickname<>?
      AND NOT EXISTS (SELECT 1 FROM nickname_claims WHERE normalized_nickname=?)`).bind(userId, nickname, nickname),
    db.prepare("INSERT OR IGNORE INTO nickname_claims(normalized_nickname,user_id) VALUES(?,?)")
      .bind(nickname, userId),
    db.prepare(`UPDATE users SET nickname=? WHERE id=? AND EXISTS
      (SELECT 1 FROM nickname_claims WHERE normalized_nickname=? AND user_id=?)`)
      .bind(nickname, userId, nickname, userId),
  ]);
  return results[2].meta.changes === 1;
}
