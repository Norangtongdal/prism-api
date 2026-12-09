import { hashPassword, verifyPassword } from "../core/security";
import type { Env } from "../types";
import { claimNickname, normalizeNickname } from "./nickname";
import type { Consents } from "../core/consent";
import { CONSENT_VERSION } from "../core/consent";

const now = (): number => Math.floor(Date.now() / 1000);
const encode = (value: Uint8Array): string => btoa(String.fromCharCode(...value))
  .replaceAll("+", "-")
  .replaceAll("/", "_")
  .replace(/=+$/, "");

export type RegisterResult =
  | { kind: "created" }
  | { kind: "duplicate" }
  | { kind: "rate_limited" };
export type LoginResult =
  | { kind: "authenticated"; token: string }
  | { kind: "invalid" }
  | { kind: "rate_limited" };

async function digest(value: string): Promise<string> {
  const input = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", input);
  return encode(new Uint8Array(hash));
}

export async function limitAuth(db: D1Database, ip: string): Promise<boolean> {
  const time = now();
  await db.prepare("DELETE FROM auth_attempts WHERE window_start<=?")
    .bind(time - 900)
    .run();
  const row = await db.prepare(`INSERT INTO auth_attempts(ip,window_start,count) VALUES(?,?,1)
    ON CONFLICT(ip) DO UPDATE SET
    window_start=CASE WHEN auth_attempts.window_start<=? THEN excluded.window_start ELSE auth_attempts.window_start END,
    count=CASE WHEN auth_attempts.window_start<=? THEN 1 ELSE auth_attempts.count+1 END
    RETURNING count`)
    .bind(ip, time, time - 900, time - 900)
    .first<{ count: number }>();
  return (row?.count ?? 16) <= 15;
}

export async function pruneExpiredAuthData(db: D1Database, nowSeconds: number): Promise<{ sessions: number; attempts: number }> {
  const [sessions, attempts] = await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at<=?").bind(nowSeconds),
    db.prepare("DELETE FROM auth_attempts WHERE window_start<=?").bind(nowSeconds - 900),
  ]);
  return { sessions: sessions.meta.changes, attempts: attempts.meta.changes };
}

export async function register(env: Env, email: string, password: string): Promise<RegisterResult> {
  if (!await allowPasswordHash(env, email)) return { kind: "rate_limited" };
  const passwordHash = await hashPassword(password, crypto.getRandomValues(new Uint8Array(16)));
  const result = await env.DB.prepare("INSERT OR IGNORE INTO users(email,password_hash,created_at) VALUES(?,?,?)")
    .bind(email, passwordHash, now())
    .run();
  return result.meta.changes === 1 ? { kind: "created" } : { kind: "duplicate" };
}

export async function login(env: Env, email: string, password: string): Promise<LoginResult> {
  const user = await env.DB.prepare("SELECT id,password_hash FROM users WHERE email=?")
    .bind(email)
    .first<{ id: number; password_hash: string }>();
  if (!await allowPasswordHash(env, email)) return { kind: "rate_limited" };
  const valid = await verifyPassword(password, user?.password_hash ?? "missing");
  if (!user || !valid) return { kind: "invalid" };
  const token = encode(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await digest(token);
  await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
    .bind(tokenHash, user.id, now() + 86400)
    .run();
  return { kind: "authenticated", token };
}

export type AnonymousResult =
  | { kind: "authenticated"; token: string; userId: number }
  | { kind: "nickname_taken" }
  | { kind: "invalid" }
  | { kind: "rate_limited" };

/** Issue a session for a device-scoped anonymous account (MVP: no login).
 *
 *  A first call creates the row with a synthetic non-routable email and an
 *  unusable random password hash, so `users.email`/`password_hash` keep their
 *  NOT NULL contract and `verifyPassword` can never authenticate the account.
 *  Re-calling with the same device key returns the same user id with a fresh
 *  session token, which is what makes a reinstalled app keep its comments.
 */
export async function anonymousLogin(env: Env, deviceKey: string, nickname: string, consents?: Consents): Promise<AnonymousResult> {
  nickname = normalizeNickname(nickname);
  if (!await allowPasswordHash(env, `device:${deviceKey}`)) return { kind: "rate_limited" };
  const existing = await env.DB.prepare("SELECT id FROM users WHERE device_key=?")
    .bind(deviceKey).first<{ id: number }>();
  let userId = existing?.id ?? null;
  if (userId === null) {
    // A random 43-char base64url value never matches the scrypt hash pattern,
    // so it is unusable for login while still costing nothing to generate.
    const passwordHash = encode(crypto.getRandomValues(new Uint8Array(32)));
    const email = `anon+${crypto.randomUUID()}@local.invalid`;
    await env.DB.prepare(`INSERT OR IGNORE INTO users(email,password_hash,created_at,is_anonymous,device_key,nickname)
      VALUES(?,?,?,1,?,NULL)`)
      .bind(email, passwordHash, now(), deviceKey).run();
    // A concurrent first call may have won the insert; the device key is
    // unique, so re-reading resolves to the single row either way.
    const created = await env.DB.prepare("SELECT id FROM users WHERE device_key=?")
      .bind(deviceKey).first<{ id: number }>();
    userId = created?.id ?? null;
  }
  if (userId === null) return { kind: "invalid" };
  if (!await claimNickname(env.DB, userId, nickname)) return { kind: "nickname_taken" };
  if (consents) {
    await env.DB.prepare("UPDATE users SET consents_json=?,consent_version=? WHERE id=?")
      .bind(JSON.stringify(consents), CONSENT_VERSION, userId).run();
  }
  const token = encode(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await digest(token);
  await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
    .bind(tokenHash, userId, now() + 86400)
    .run();
  return { kind: "authenticated", token, userId };
}

export async function owner(env: Env, request: Request): Promise<number | null> {
  const header = request.headers.get("Authorization") ?? "";
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header)?.[1];
  if (!token) return null;
  const tokenHash = await digest(token);
  const row = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?")
    .bind(tokenHash, now())
    .first<{ user_id: number }>();
  return row?.user_id ?? null;
}

export async function logout(env: Env, request: Request): Promise<void> {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!token) return;
  const tokenHash = await digest(token);
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(tokenHash).run();
}

async function allowPasswordHash(env: Env, email: string): Promise<boolean> {
  try {
    return (await env.PASSWORD_HASH_LIMITER.limit({ key: `account:${await digest(email)}` })).success;
  } catch {
    return false;
  }
}
