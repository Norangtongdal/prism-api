import type { Env } from "../types";
import { CATEGORIES } from "../types";
import { article, records } from "../adapters/db";
import { listIssues } from "../adapters/issues";
import { advanceHomeView, homeFeed } from "../adapters/home";
import { limitAuth, login, logout, owner, register } from "../adapters/auth";
import { charCount, emailPattern, validCategory } from "../core/validation";

const MAX_BODY = 8192;

export function reply(request: Request, env: Env, status: number, payload: unknown): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const origin = request.headers.get("Origin");
  const allowed = env.PRISM_CORS_ORIGIN.split(",").map(value => value.trim());
  if (origin && allowed.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  const body = status === 204 ? null : JSON.stringify(payload);
  return new Response(body, { status, headers });
}

async function body(request: Request): Promise<Record<string, unknown> | null> {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null && !/^\d+$/.test(contentLength)) return null;
  if (contentLength !== null && Number(contentLength) > MAX_BODY) return null;
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  if (size === 0) return null;

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function methodPathAllowed(path: string, method: string): boolean {
  if (["/health", "/v1/categories", "/v1/articles", "/v1/issues", "/v1/home"].includes(path)) return method === "GET";
  if (["/v1/auth/register", "/v1/auth/login", "/v1/auth/logout"].includes(path)) return method === "POST";
  if (path === "/v1/me/home-view") return method === "POST";
  if (path === "/v1/me/interests") return ["GET", "PUT"].includes(method);
  if (path === "/v1/me/saved") return method === "GET";
  if (path === "/v1/me/thoughts") return ["GET", "POST"].includes(method);
  if (/^\/v1\/articles\/\d+$/.test(path)) return method === "GET";
  if (/^\/v1\/articles\/\d+\/perspectives$/.test(path)) return method === "GET";
  if (/^\/v1\/articles\/\d+\/comments$/.test(path)) return ["GET", "POST"].includes(method);
  if (/^\/v1\/me\/saved\/\d+$/.test(path)) return ["POST", "DELETE"].includes(method);
  return false;
}

async function authenticate(request: Request, env: Env): Promise<number | null> {
  return owner(env, request);
}

async function authRoute(request: Request, env: Env, path: string): Promise<Response> {
  if (!await limitAuth(env.DB, request.headers.get("CF-Connecting-IP") ?? "unknown")) {
    return reply(request, env, 429, { error: "rate_limited" });
  }
  const data = await body(request);
  const email = typeof data?.email === "string" ? data.email.trim().toLowerCase() : "";
  const password = data?.password;
  if (!emailPattern.test(email) || typeof password !== "string" || charCount(password) < 12 || charCount(password) > 128) {
    return reply(request, env, 400, { error: "invalid_input" });
  }
  if (path.endsWith("register")) {
    const registration = await register(env, email, password);
    if (registration.kind === "rate_limited") return reply(request, env, 429, { error: "rate_limited" });
    if (registration.kind === "duplicate") return reply(request, env, 409, { error: "account_unavailable" });
  }
  const result = await login(env, email, password);
  if (result.kind === "rate_limited") return reply(request, env, 429, { error: "rate_limited" });
  if (result.kind === "invalid") return reply(request, env, 401, { error: "invalid_credentials" });
  return reply(request, env, 200, { token: result.token });
}

async function articleRoute(request: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  if (parts.length === 2) return listArticles(request, env, url);
  const id = Number(parts[2]);
  if (!Number.isSafeInteger(id)) return reply(request, env, 404, { error: "not_found" });
  const item = await article(env.DB, id);
  if (!item) return reply(request, env, 404, { error: "not_found" });
  if (parts.length === 3) return reply(request, env, 200, item);
  if (parts[3] === "perspectives") return listPerspectives(request, env, item.category, id);
  const user = await authenticate(request, env);
  if (!user) return reply(request, env, 401, { error: "login_required" });
  return recordRoute(request, env, user, "comments", id);
}

async function listArticles(request: Request, env: Env, url: URL): Promise<Response> {
  const category = url.searchParams.get("category") ?? "";
  const query = (url.searchParams.get("q") ?? "").trim();
  const sort = url.searchParams.get("sort") ?? "newest";
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const offset = /^[+-]?\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN;
  if ((category && !validCategory(category)) || charCount(query) > 80 || !["newest", "recommended"].includes(sort) || !Number.isInteger(offset) || offset < 0 || offset > 1000) {
    return reply(request, env, 400, { error: "invalid_filter" });
  }
  const order = sort === "newest" ? "fetched_at DESC" : "id DESC";
  const categoryFilter = category ? "category=? AND " : "";
  const categoryBindings = category ? [category] : [];
  const sql = `SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles WHERE ${categoryFilter}(?='' OR instr(lower(title),lower(?))>0) ORDER BY ${order},id DESC LIMIT 20 OFFSET ?`;
  const result = await env.DB.prepare(sql).bind(...categoryBindings, query, query, offset).all<Record<string, unknown>>();
  return reply(request, env, 200, { items: result.results.map(item => ({ ...item, ai_generated: item.summary !== null })) });
}

async function listPerspectives(request: Request, env: Env, category: string, id: number): Promise<Response> {
  const result = await env.DB.prepare("SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles WHERE category=? AND id!=? ORDER BY fetched_at DESC LIMIT 10").bind(category, id).all<Record<string, unknown>>();
  return reply(request, env, 200, { items: result.results.map(item => ({ ...item, ai_generated: item.summary !== null })) });
}

async function recordRoute(request: Request, env: Env, user: number, table: "comments" | "thoughts", articleId?: number): Promise<Response> {
  let text: string | undefined;
  let target = articleId;
  if (request.method === "POST") {
    const data = await body(request);
    text = typeof data?.body === "string" ? data.body.trim() : "";
    if (!text || charCount(text) > 1000) return reply(request, env, 400, { error: "invalid_input" });
    if (table === "thoughts" && data?.article_id !== undefined && data.article_id !== null) {
      if (!Number.isSafeInteger(data.article_id)) return reply(request, env, 400, { error: "invalid_input" });
      target = Number(data.article_id);
      if (!await article(env.DB, target)) return reply(request, env, 400, { error: "invalid_input" });
    }
  }
  return reply(request, env, 200, { items: await records(env.DB, table, user, target, text) });
}

async function privateRoute(request: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  const user = await authenticate(request, env);
  if (!user) return reply(request, env, 401, { error: "login_required" });
  if (url.pathname === "/v1/auth/logout") {
    await logout(env, request);
    return reply(request, env, 200, { status: "ok" });
  }
  if (url.pathname === "/v1/me/interests") return interestsRoute(request, env, user);
  if (url.pathname === "/v1/me/home-view") return homeViewRoute(request, env, user);
  if (url.pathname === "/v1/me/saved") return savedItems(request, env, user);
  if (parts[2] === "saved" && parts[3]) return mutateSaved(request, env, user, parts[3]);
  if (url.pathname === "/v1/me/thoughts") return recordRoute(request, env, user, "thoughts");
  return reply(request, env, 404, { error: "not_found" });
}

async function homeRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const hasAuthorization = request.headers.has("Authorization");
  const user = hasAuthorization ? await authenticate(request, env) : null;
  if (hasAuthorization && user === null) return reply(request, env, 401, { error: "login_required" });
  const category = url.searchParams.get("category") ?? "";
  const sort = url.searchParams.get("sort") ?? "recommended";
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const rawSince = url.searchParams.get("since");
  const offset = /^\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const guestSince = rawSince === null ? null : /^\d+$/.test(rawSince) ? Number(rawSince) : Number.NaN;
  if ((category && !validCategory(category)) || !["recommended", "newest"].includes(sort)
    || !Number.isSafeInteger(offset) || offset < 0 || offset > 1000
    || (rawSince !== null && (!Number.isSafeInteger(guestSince) || guestSince! < 0 || guestSince! > nowSeconds))
    || (user !== null && rawSince !== null)) {
    return reply(request, env, 400, { error: "invalid_filter" });
  }
  const result = await homeFeed(env.DB, user, guestSince, category, sort as "recommended" | "newest", offset, nowSeconds);
  return reply(request, env, 200, result);
}

async function homeViewRoute(request: Request, env: Env, user: number): Promise<Response> {
  const data = await body(request);
  const snapshotAt = data?.snapshot_at;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(snapshotAt) || Number(snapshotAt) < 0 || Number(snapshotAt) > nowSeconds) {
    return reply(request, env, 400, { error: "invalid_input" });
  }
  const lastHomeViewAt = await advanceHomeView(env.DB, user, Number(snapshotAt));
  return reply(request, env, 200, { last_home_view_at: lastHomeViewAt });
}

async function interestsRoute(request: Request, env: Env, user: number): Promise<Response> {
  if (request.method === "PUT") {
    const data = await body(request);
    if (!Array.isArray(data?.items) || !data.items.every(validCategory)) return reply(request, env, 400, { error: "invalid_input" });
    const unique = [...new Set(data.items)];
    const statements = [env.DB.prepare("DELETE FROM interests WHERE user_id=?").bind(user)];
    for (const category of unique) {
      statements.push(env.DB.prepare("INSERT INTO interests(user_id,category) VALUES(?,?)").bind(user, category));
    }
    await env.DB.batch(statements);
  }
  const result = await env.DB.prepare("SELECT category FROM interests WHERE user_id=?").bind(user).all<{ category: string }>();
  return reply(request, env, 200, { items: result.results.map(row => row.category) });
}

async function mutateSaved(request: Request, env: Env, user: number, rawId: string): Promise<Response> {
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || !await article(env.DB, id)) return reply(request, env, 404, { error: "not_found" });
  const sql = request.method === "DELETE"
    ? "DELETE FROM saved WHERE user_id=? AND article_id=?"
    : "INSERT OR IGNORE INTO saved(user_id,article_id) VALUES(?,?)";
  await env.DB.prepare(sql).bind(user, id).run();
  return savedItems(request, env, user);
}

async function savedItems(request: Request, env: Env, user: number): Promise<Response> {
  const sql = "SELECT a.id,a.url,a.title,a.provider,a.category,a.published_at,a.summary,a.summary_model FROM saved s JOIN articles a ON a.id=s.article_id WHERE s.user_id=? ORDER BY a.id DESC";
  const result = await env.DB.prepare(sql).bind(user).all<Record<string, unknown>>();
  return reply(request, env, 200, { items: result.results.map(item => ({ ...item, ai_generated: item.summary !== null })) });
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (method === "OPTIONS") return preflight(request, env);
  if (!methodPathAllowed(path, method)) return reply(request, env, 404, { error: "not_found" });
  if (path === "/health") return reply(request, env, 200, { status: "ok" });
  if (path === "/v1/categories") return reply(request, env, 200, { items: CATEGORIES });
  if (path === "/v1/issues") return reply(request, env, 200, { items: await listIssues(env.DB) });
  if (path === "/v1/home") return homeRoute(request, env, url);
  if (path === "/v1/auth/register" || path === "/v1/auth/login") return authRoute(request, env, path);
  if (path === "/v1/articles") return articleRoute(request, env, url, ["v1", "articles"]);
  if (path.startsWith("/v1/articles/")) return articleRoute(request, env, url, path.split("/").filter(Boolean));
  return privateRoute(request, env, url, path.split("/").filter(Boolean));
}

function preflight(request: Request, env: Env): Response {
  const origin = request.headers.get("Origin");
  const allowed = env.PRISM_CORS_ORIGIN.split(",").map(value => value.trim());
  if (!allowed.includes(origin ?? "")) return reply(request, env, 403, { error: "origin_denied" });
  const response = reply(request, env, 204, null);
  response.headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  response.headers.set("Access-Control-Allow-Headers", "Authorization,Content-Type");
  response.headers.set("Access-Control-Max-Age", "600");
  return response;
}
