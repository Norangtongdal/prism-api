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

/** True when no account or claim owns the normalized nickname (demo check).
 *  Case is folded because the demo reserves names with COLLATE NOCASE. */
export async function nicknameAvailable(db: D1Database, value: string): Promise<boolean> {
  const nickname = normalizeNickname(value);
  const claim = await db.prepare("SELECT 1 FROM nickname_claims WHERE normalized_nickname=?").bind(nickname).first();
  if (claim) return false;
  const users = await db.prepare("SELECT nickname FROM users WHERE nickname IS NOT NULL").all<{ nickname: string }>();
  return !users.results.some(row => normalizeNickname(row.nickname).toLowerCase() === nickname.toLowerCase());
}

/** Up to `count` free variants in the demo's `name + 3 digits` shape. */
export async function suggestNicknames(db: D1Database, value: string, count = 3): Promise<string[]> {
  const base = Array.from(normalizeNickname(value)).slice(0, 9).join("");
  const out: string[] = [];
  for (let attempt = 0; attempt < 12 && out.length < count; attempt += 1) {
    const candidate = `${base}${Math.floor(10 + Math.random() * 990)}`.slice(0, 12);
    if (!out.includes(candidate) && await nicknameAvailable(db, candidate)) out.push(candidate);
  }
  return out;
}
