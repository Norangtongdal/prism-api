import type { Article, Env } from "../types";
import { MIN_PUBLIC_COMMENTS } from "../core/opinion-map";
import { ACTIVE_CATEGORIES, isTeamOnlyFeed } from "../types";
import { article, articleDetail, records } from "../adapters/db";
import { anchorArticleForIssue, getIssue, isPublicIssue, issueIdForArticle, issuePoolHeader, listIssues, publicMapIssue } from "../adapters/issues";
import { advanceHomeView, homeFeed } from "../adapters/home";
import { blockUser, commentsInLastMinute, createComment, deleteComment, editComment, getReplies, listBlocks, listComments, profileStats, reportComment, toggleReaction, unblockUser, validReason } from "../adapters/comments";
import { aiRewriteOpenRouter, aiSuggestionsOpenRouter, aiToneCheckCached, aiCommentDraft } from "../adapters/comments_ai";
import { limitAuth, login, logout, owner, register, anonymousLogin } from "../adapters/auth";
import { charCount, emailPattern, validCategory, validDeviceKey, validNickname } from "../core/validation";
import { nicknameAvailable, suggestNicknames } from "../adapters/nickname";
import { validateConsents } from "../core/consent";
import { validateAppEvents } from "../core/events";
import { recordAppEvents } from "../adapters/events";
import { adminOverview } from "../adapters/admin-overview";
import { exportTable, isExportTable } from "../adapters/admin-export";
import { getProfile, getRecommendationSettings, updateProfile, updateRecommendationSettings } from "../adapters/profile";
import { cachedGroupAssignments, intersection as opinionIntersection, opinionMap, requestCorrection } from "../adapters/opinion-map";
import { createThought, deleteThought, listThoughts, myComments, savedArticles, savedIssues, toggleSavedIssue, updateThought } from "../adapters/activity";
import { adminDeleteComment, adminTokenMatches, createTeamIssue, deleteTeamIssue, getTeamIssue, listAdminComments, listTeamIssues, scheduleTeamBriefingRegeneration, setCommentHidden, setTeamIssueStatus, teamIssueBriefingError, updateTeamIssue, validateTeamIssue } from "../adapters/admin";
import { dashboard, deleteNotice, getAdminUser, isUserSuspended, listAdminNotices, listAdminReports, listAdminUsers, listAuditLog, listCrawledIssues, listNotices, mutateNotice, resolveReport, scheduleBriefingRegeneration, setCrawledIssueState, setUserSuspended, validateNotice } from "../adapters/admin-extended";
import { aiThoughtDraft, aiThoughtNext, aiThoughtPolish, aiThoughtWhy } from "../adapters/thought-ai";
import { THOUGHT_STEP1_UNSURE, THOUGHT_UNSURE, validateThoughtDraftRequest, validateThoughtNextRequest } from "../core/thought-flow";
import { authoredNext } from "../core/thought-authored";
import { validateBoothEvents, validateBoothSurvey } from "../core/booth";
import { boothStatus, recordBoothEvents, saveBoothSurvey } from "../adapters/booth";

const MAX_BODY = 8192;

// Demo team-only mode (PUBLIC_TEAM_ONLY="1"): a discovery list keeps only the
// articles that are sources of a published team issue.
const TEAM_ONLY_ARTICLE_FILTER = `AND EXISTS(SELECT 1 FROM team_issue_sources ts JOIN team_issues tt ON tt.id=ts.issue_id
      WHERE ts.article_id=articles.id AND tt.status='published')`;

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

function csvReply(request: Request, env: Env, csv: string, filename: string): Response {
  const headers = new Headers({
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const origin = request.headers.get("Origin");
  if (origin && env.PRISM_CORS_ORIGIN.split(",").map(value => value.trim()).includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return new Response(csv, { status: 200, headers });
}

async function body(request: Request, maxBytes = MAX_BODY): Promise<Record<string, unknown> | null> {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null && !/^\d+$/.test(contentLength)) return null;
  if (contentLength !== null && Number(contentLength) > maxBytes) return null;
  if (!request.body) return null;

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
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
  if (["/health", "/v1/categories", "/v1/articles", "/v1/issues", "/v1/home", "/v1/app/version", "/v1/notices", "/v1/nickname/check"].includes(path)) return method === "GET";
  if (["/v1/auth/register", "/v1/auth/login", "/v1/auth/logout", "/v1/auth/anonymous"].includes(path)) return method === "POST";
  if (path === "/v1/me/home-view") return method === "POST";
  if (path === "/v1/events") return method === "POST";
  if (path === "/admin/api/comments") return method === "GET";
  if (path === "/admin/api/overview" || path === "/admin/api/export") return method === "GET";
  if (["/admin/api/dashboard", "/admin/api/reports", "/admin/api/users", "/admin/api/crawled-issues", "/admin/api/audit-log"].includes(path)) return method === "GET";
  if (/^\/admin\/api\/reports\/\d+\/resolve$/.test(path)) return method === "POST";
  if (/^\/admin\/api\/users\/\d+$/.test(path)) return method === "GET";
  if (/^\/admin\/api\/users\/\d+\/(suspend|unsuspend)$/.test(path)) return method === "POST";
  if (/^\/admin\/api\/crawled-issues\/\d+\/(hide|unhide|pin|unpin|regenerate-briefing)$/.test(path)) return method === "POST";
  if (path === "/admin/api/notices") return ["GET","POST"].includes(method);
  if (/^\/admin\/api\/notices\/\d+$/.test(path)) return ["PUT","DELETE"].includes(method);
  if (/^\/admin\/api\/issues\/\d+\/(publish|unpublish|regenerate-briefing|regenerate-map)$/.test(path)) return method === "POST";
  if (/^\/admin\/api\/issues\/\d+$/.test(path)) return ["GET", "PUT", "DELETE"].includes(method);
  if (/^\/admin\/api\/comments\/\d+\/(hide|unhide)$/.test(path)) return method === "POST";
  if (/^\/admin\/api\/comments\/\d+$/.test(path)) return method === "DELETE";
  if (path === "/admin/api/issues") return ["GET", "POST"].includes(method);
  if (/^\/admin\/api\/issues\/\d+$/.test(path)) return ["GET", "PUT"].includes(method);
  if (path === "/v1/me/blocks") return method === "GET";
  if (path === "/v1/me/comments") return method === "GET";
  if (path === "/v1/me/interests") return ["GET", "PUT"].includes(method);
  if (path === "/v1/me/profile") return ["GET", "PUT"].includes(method);
  if (path === "/v1/me/recommendation") return ["GET", "PUT"].includes(method);
  if (path === "/v1/me/saved") return method === "GET";
  if (path === "/v1/me/saved-issues") return method === "GET";
  if (path === "/v1/me/thoughts") return ["GET", "POST"].includes(method);
  if (/^\/v1\/articles\/\d+$/.test(path)) return method === "GET";
  if (/^\/v1\/issues\/\d+$/.test(path)) return method === "GET";
  if (/^\/v1\/articles\/\d+\/perspectives$/.test(path)) return method === "GET";
  if (/^\/v1\/articles\/\d+\/comments$/.test(path)) return ["GET", "POST"].includes(method);
  if (/^\/v1\/issues\/\d+\/comments$/.test(path)) return ["GET", "POST"].includes(method);
  if (/^\/v1\/issues\/\d+\/saved$/.test(path)) return ["POST", "DELETE"].includes(method);
  if (/^\/v1\/articles\/\d+\/opinion-map$/.test(path)) return method === "GET";
  if (/^\/v1\/articles\/\d+\/opinion-map\/intersection$/.test(path)) return method === "GET";
  if (/^\/v1\/comments\/\d+\/opinion-map-correction$/.test(path)) return method === "POST";
  if (/^\/v1\/me\/thoughts\/\d+$/.test(path)) return ["PATCH", "DELETE"].includes(method);
  if (/^\/v1\/comments\/\d+$/.test(path)) return ["PATCH", "DELETE"].includes(method);
  if (/^\/v1\/comments\/\d+\/reactions$/.test(path)) return method === "POST";
  if (/^\/v1\/comments\/\d+\/replies$/.test(path)) return method === "GET";
  if (/^\/v1\/comments\/\d+\/report$/.test(path)) return method === "POST";
  if (/^\/v1\/users\/\d+\/block$/.test(path)) return ["POST", "DELETE"].includes(method);
  if (/^\/v1\/users\/\d+\/profile-stats$/.test(path)) return method === "GET";
  if (path === "/v1/ai/tone-check") return method === "POST";
  if (path === "/v1/ai/toned-rewrite") return method === "POST";
  if (path === "/v1/ai/suggestions") return method === "POST";
  if (path === "/v1/ai/comment-draft") return method === "POST";
  if (path === "/v1/ai/thought-next" || path === "/v1/ai/thought-draft") return method === "POST";
  if (path === "/v1/ai/thought-why" || path === "/v1/ai/thought-polish") return method === "POST";
  if (/^\/v1\/me\/saved\/\d+$/.test(path)) return ["POST", "DELETE"].includes(method);
  if (/^\/v1\/booth\/\d+\/me$/.test(path)) return method === "GET";
  if (/^\/v1\/booth\/\d+\/(survey|events)$/.test(path)) return method === "POST";
  return false;
}

function isUgcWritePath(path: string): boolean {
  return /^\/v1\/(articles\/\d+\/comments|issues\/\d+\/comments|comments\/\d+(?:\/(?:report|reactions|opinion-map-correction))?|me\/thoughts(?:\/\d+)?)$/.test(path);
}

async function authenticate(request: Request, env: Env): Promise<number | null> {
  return owner(env, request);
}

async function anonymousRoute(request: Request, env: Env): Promise<Response> {
  if (!await limitAuth(env.DB, request.headers.get("CF-Connecting-IP") ?? "unknown")) {
    return reply(request, env, 429, { error: "rate_limited" });
  }
  const data = await body(request);
  const deviceId = data?.device_id;
  const nickname = data?.nickname;
  const consents = data?.consents === undefined ? undefined : validateConsents(data.consents);
  if (!validDeviceKey(deviceId) || !validNickname(nickname) || (data?.consents !== undefined && !consents)) {
    return reply(request, env, 400, { error: "invalid_input" });
  }
  const result = await anonymousLogin(env, deviceId, nickname.trim(), consents ?? undefined);
  if (result.kind === "nickname_taken") {
    return reply(request, env, 409, { error: "nickname_taken", suggestions: await suggestNicknames(env.DB, nickname.trim()) });
  }
  if (result.kind === "rate_limited") return reply(request, env, 429, { error: "rate_limited" });
  if (result.kind === "invalid") return reply(request, env, 400, { error: "invalid_input" });
  return reply(request, env, 200, { token: result.token });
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

async function nicknameCheckRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const raw = url.searchParams.get("nickname") ?? "";
  const nickname = raw.trim();
  if (!validNickname(nickname)) {
    return reply(request, env, 200, {
      available: false,
      error: "닉네임은 2자 이상 12자까지 쓸 수 있어요.",
      suggestions: [],
    });
  }
  if (await nicknameAvailable(env.DB, nickname)) return reply(request, env, 200, { available: true });
  return reply(request, env, 200, {
    available: false,
    error: "이미 쓰고 있는 닉네임이에요.",
    suggestions: await suggestNicknames(env.DB, nickname),
  });
}

async function appEventsRoute(request: Request, env: Env): Promise<Response> {
  const user = await authenticate(request, env);
  if (!user) return reply(request, env, 401, { error: "login_required" });
  const events = validateAppEvents(await body(request));
  if (!events) return reply(request, env, 400, { error: "invalid_input" });
  await recordAppEvents(env.DB, user, events, async article => {
    const id = Number(article);
    return Number.isSafeInteger(id) && id > 0 ? issueIdForArticle(env.DB, id) : null;
  });
  return reply(request, env, 200, { accepted: events.length });
}

async function articleCommentsRoute(request: Request, env: Env, url: URL, articleId: number): Promise<Response> {
  // Resolve the issue that owns this article (legacy mapping, archive or the
  // live generation), then delegate to the comments adapter.
  const grouped = request.method === "GET" && url.searchParams.has("group");
  const issueId = grouped ? await publicMapIssue(env.DB, articleId) : await issueIdForArticle(env.DB, articleId);

  if (!issueId) {
    if (grouped) return reply(request, env, 404, { error: "not_found" });
    const user = await authenticate(request, env);
    if (!user) return reply(request, env, 401, { error: "login_required" });
    return recordRoute(request, env, user, "comments", articleId);
  }
  if (!await isPublicIssue(env.DB,issueId)) return reply(request,env,404,{error:"not_found"});

  const sort = url.searchParams.get("sort") ?? "latest";
  const toneFilter = url.searchParams.get("tone_filter") ?? "false";
  if (toneFilter !== "true" && toneFilter !== "false") return reply(request, env, 400, { error: "invalid_filter" });
  const user = request.headers.has("Authorization") ? await authenticate(request, env) : null;
  if (request.headers.has("Authorization") && user === null) return reply(request, env, 401, { error: "login_required" });

  if (request.method === "GET") {
    if (!["latest", "reactions", "diverse"].includes(sort)) return reply(request, env, 400, { error: "invalid_filter" });
    return commentListResponse(request, env, url, issueId, user, sort as "latest" | "reactions" | "diverse", toneFilter === "true");
  }

  if (request.method === "POST") {
    if (user === null) return reply(request, env, 401, { error: "login_required" });
    const data = await body(request);
    const text = typeof data?.body === "string" ? data.body.trim() : "";
    const parentId = data?.parent_id ?? null;
    const parsedParentId = parentId !== null ? Number(parentId) : null;
    if (!text || charCount(text) > 500) return reply(request, env, 400, { error: "invalid_input" });
    if (parsedParentId !== null && (!Number.isSafeInteger(parsedParentId) || parsedParentId <= 0)) return reply(request, env, 400, { error: "invalid_input" });
    if (await commentsInLastMinute(env.DB, user) >= 5) return reply(request, env, 429, { error: "rate_limited" });
    try {
      const comment = await createComment(env.DB, user, issueId, parsedParentId, text, articleId, {
        fromDraft: data?.fromDraft === true, draftEdited: data?.draftEdited === true,
      });
      return reply(request, env, 201, comment);
    } catch {
      return reply(request, env, 400, { error: "invalid_input" });
    }
  }

  return reply(request, env, 404, { error: "not_found" });
}

async function applyToneFilter<T extends { body: string; deleted: boolean; toned_body?: string | null; toned?: boolean }>(env: Env, comment: T, enabled: boolean): Promise<T & { tone_flagged: boolean }> {
  if (!enabled || comment.deleted || !comment.body) return { ...comment, tone_flagged: false };
  const result = await aiToneCheckCached(env, comment.body);
  if (!result.flagged) return { ...comment, tone_flagged: false };
  return { ...comment, body: "", toned_body: result.toned, toned: true, tone_flagged: true };
}

async function commentListResponse(request: Request, env: Env, url: URL, issueId: number, user: number | null,
  sort: "latest" | "reactions" | "diverse", toneFilter: boolean): Promise<Response> {
  const group = url.searchParams.get("group");
  if (group !== null && (!group.trim() || group.length > 60)) return reply(request, env, 400, { error: "invalid_filter" });
  const groups = sort === "diverse" || group !== null ? await cachedGroupAssignments(env.DB, issueId, user) : undefined;
  const items = await listComments(env.DB, issueId, user, sort, groups, group);
  return reply(request, env, 200, { items: await Promise.all(items.map(async comment => ({
    ...await applyToneFilter(env, comment, toneFilter),
    replies: await Promise.all((await getReplies(env.DB, comment.id, user)).filter(child => group === null || !child.deleted).slice(0, 2)
      .map(child => applyToneFilter(env, child, toneFilter))),
  }))) });
}

async function articleRoute(request: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  if (parts.length === 2) return listArticles(request, env, url);
  const id = Number(parts[2]);
  if (!Number.isSafeInteger(id)) return reply(request, env, 404, { error: "not_found" });
  // The detail response is the only place the derived rewrite is exposed; the
  // crawled body stays private and list responses keep their exact shape.
  if (parts.length === 3) {
    const detail = await articleDetail(env.DB, id);
    return detail ? reply(request, env, 200, detail) : reply(request, env, 404, { error: "not_found" });
  }
  const item = await article(env.DB, id);
  if (!item) return reply(request, env, 404, { error: "not_found" });
  if (parts[3] === "perspectives") return listPerspectives(request, env, item);
  if (parts[3] === "opinion-map") return parts[4] === "intersection"
    ? opinionMapIntersectionRoute(request, env, url, id)
    : opinionMapRoute(request, env, id);
  return articleCommentsRoute(request, env, url, id);
}

async function opinionMapRoute(request: Request, env: Env, articleId: number): Promise<Response> {
  const hasAuthorization = request.headers.has("Authorization");
  const user = hasAuthorization ? await authenticate(request, env) : null;
  if (hasAuthorization && user === null) return reply(request, env, 401, { error: "login_required" });
  const issueId = await publicMapIssue(env.DB, articleId);
  if (issueId === null) return reply(request, env, 404, { error: "not_found" });
  const rawOffset = new URL(request.url).searchParams.get("comments_offset") ?? "0";
  const offset = /^\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) return reply(request, env, 400, { error: "invalid_filter" });
  const detail = await getIssue(env.DB, issueId);
  if (!detail?.articles.some(source => source.id === articleId)) return reply(request, env, 404, { error: "not_found" });
  const result = await opinionMap(env, issueId, user, offset, {
    title: detail.title, category: detail.category, updated_at: detail.updated_at, source_count: detail.articles.length,
  });
  return result ? reply(request, env, 200, { ...result, minimum_public_comments: MIN_PUBLIC_COMMENTS }) : reply(request, env, 404, { error: "not_found" });
}

async function opinionMapIntersectionRoute(request: Request, env: Env, url: URL, articleId: number): Promise<Response> {
  const issueId = await publicMapIssue(env.DB, articleId);
  if (issueId === null) return reply(request, env, 404, { error: "not_found" });
  const detail = await getIssue(env.DB, issueId);
  if (!detail?.articles.some(source => source.id === articleId)) return reply(request, env, 404, { error: "not_found" });
  const groupA = url.searchParams.get("group_a") ?? "";
  const groupB = url.searchParams.get("group_b") ?? "";
  const rawPage = url.searchParams.get("page") ?? "1";
  const page = /^\d+$/.test(rawPage) ? Number(rawPage) : Number.NaN;
  if (!groupA || !groupB || groupA.length > 30 || groupB.length > 30 || !Number.isSafeInteger(page) || page < 1 || page > 100) {
    return reply(request, env, 400, { error: "invalid_filter" });
  }
  const result = await opinionIntersection(env, issueId, groupA, groupB, page);
  return result ? reply(request, env, 200, result) : reply(request, env, 404, { error: "not_found" });
}

async function listArticles(request: Request, env: Env, url: URL): Promise<Response> {
  const category = url.searchParams.get("category") ?? "";
  const query = (url.searchParams.get("q") ?? "").trim();
  const sort = url.searchParams.get("sort") ?? "newest";
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const offset = /^[+-]?\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN;
  if ((category && !validCategory(category)) || charCount(query) > 80 || !["newest", "recommended"].includes(sort) || !Number.isInteger(offset) || offset < 0 || offset > 10000) {
    return reply(request, env, 400, { error: "invalid_filter" });
  }
  const order = sort === "newest" ? "fetched_at DESC" : "id DESC";
  const categoryFilter = category ? "category=? AND " : "";
  const categoryBindings = category ? [category] : [];
  const teamOnlyFilter = isTeamOnlyFeed(env) ? TEAM_ONLY_ARTICLE_FILTER : "";
  const sql = `SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles
    WHERE NOT EXISTS(SELECT 1 FROM team_issue_sources s JOIN team_issues t ON t.id=s.issue_id
      WHERE s.article_id=articles.id AND t.status='draft' AND articles.fetched_at=0
        AND NOT EXISTS(SELECT 1 FROM issue_generation_articles l WHERE l.article_id=articles.id)
        AND NOT EXISTS(SELECT 1 FROM archived_issue_articles l WHERE l.article_id=articles.id)
        AND NOT EXISTS(SELECT 1 FROM issue_articles l WHERE l.article_id=articles.id))
      ${teamOnlyFilter}
      AND ${categoryFilter}(?='' OR instr(lower(title),lower(?))>0) ORDER BY ${order},id DESC LIMIT 20 OFFSET ?`;
  const result = await env.DB.prepare(sql).bind(...categoryBindings, query, query, offset).all<Record<string, unknown>>();
  return reply(request, env, 200, { items: result.results.map(item => ({ ...item, ai_generated: item.summary !== null })) });
}

async function listPerspectives(request: Request, env: Env, article: Article): Promise<Response> {
  const teamOnlyFilter = isTeamOnlyFeed(env) ? TEAM_ONLY_ARTICLE_FILTER : "";
  const result = await env.DB.prepare(`SELECT id,url,title,provider,category,published_at,summary,summary_model FROM articles WHERE category=? AND id!=?
    AND NOT EXISTS(SELECT 1 FROM team_issue_sources s JOIN team_issues t ON t.id=s.issue_id
      WHERE s.article_id=articles.id AND t.status='draft' AND articles.fetched_at=0
        AND NOT EXISTS(SELECT 1 FROM issue_generation_articles l WHERE l.article_id=articles.id)
        AND NOT EXISTS(SELECT 1 FROM archived_issue_articles l WHERE l.article_id=articles.id)
        AND NOT EXISTS(SELECT 1 FROM issue_articles l WHERE l.article_id=articles.id))
    ${teamOnlyFilter}
    ORDER BY fetched_at DESC,id DESC LIMIT 10`).bind(article.category, article.id).all<Omit<Article, "ai_generated">>();
  return reply(request, env, 200, { items: result.results
    .map(item => ({ ...item, ai_generated: item.summary !== null })) });
}

async function recordRoute(request: Request, env: Env, user: number, table: "comments" | "thoughts", articleId?: number): Promise<Response> {
  let text: string | undefined;
  let target = articleId;
  if (request.method === "POST") {
    const data = await body(request);
    text = typeof data?.body === "string" ? data.body.trim() : "";
    if (!text || charCount(text) > 500) return reply(request, env, 400, { error: "invalid_input" });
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
  if (url.pathname === "/v1/me/profile") return profileRoute(request, env, user);
  if (url.pathname === "/v1/me/recommendation") return recommendationRoute(request, env, user);
  if (url.pathname === "/v1/me/home-view") return homeViewRoute(request, env, user);
  if (url.pathname === "/v1/me/blocks") {
    const items = await listBlocks(env.DB, user);
    return reply(request, env, 200, { count: items.length, items });
  }
  if (url.pathname === "/v1/me/saved") return reply(request, env, 200, { items: await savedArticles(env.DB, user) });
  if (url.pathname === "/v1/me/saved-issues") return reply(request, env, 200, { items: await savedIssues(env.DB, user) });
  if (parts[2] === "saved" && parts[3]) return mutateSaved(request, env, user, parts[3]);
  if (url.pathname === "/v1/me/thoughts") return thoughtsRoute(request, env, user);
  if (url.pathname.startsWith("/v1/me/thoughts/")) return thoughtRoute(request, env, user, parts[3]);
  if (url.pathname === "/v1/me/comments") return reply(request, env, 200, { items: await myComments(env.DB, user) });
  return reply(request, env, 404, { error: "not_found" });
}

async function thoughtsRoute(request: Request, env: Env, user: number): Promise<Response> {
  if (request.method === "GET") return reply(request, env, 200, { items: await listThoughts(env.DB, user) });
  const data = await body(request);
  if (!data) return reply(request, env, 400, { error: "invalid_input" });
  if ("q2_text" in data || "q3" in data || "issue_id" in data) {
    const result = await createThought(env.DB, user, data);
    if (result === "invalid") return reply(request, env, 400, { error: "invalid_input" });
    if (result === "not_found") return reply(request, env, 404, { error: "not_found" });
    return reply(request, env, 201, result);
  }
  const text = typeof data.body === "string" ? data.body.trim() : "";
  const articleId = data.article_id === undefined || data.article_id === null ? null : Number(data.article_id);
  if (!text || charCount(text) > 1000 || (articleId !== null && (!Number.isSafeInteger(articleId) || !await article(env.DB, articleId)))) {
    return reply(request, env, 400, { error: "invalid_input" });
  }
  const mapping = articleId === null ? null : { issue_id: await issueIdForArticle(env.DB, articleId) };
  const now = Math.floor(Date.now() / 1000);
  const inserted = await env.DB.prepare(`INSERT INTO thoughts(user_id,article_id,issue_id,body,created_at,updated_at) VALUES(?,?,?,?,?,?) RETURNING id`)
    .bind(user, articleId, mapping?.issue_id ?? null, text, now, now).first<{ id: number }>();
  const record = (await listThoughts(env.DB, user)).find(item => item.id === inserted?.id);
  return record ? reply(request, env, 200, record) : reply(request, env, 500, { error: "internal_error" });
}

async function thoughtRoute(request: Request, env: Env, user: number, rawId: string): Promise<Response> {
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) return reply(request, env, 404, { error: "not_found" });
  if (request.method === "DELETE") return await deleteThought(env.DB, user, id)
    ? reply(request, env, 200, { status: "ok" }) : reply(request, env, 404, { error: "not_found" });
  const data = await body(request);
  if (!data) return reply(request, env, 400, { error: "invalid_input" });
  const result = await updateThought(env.DB, user, id, data);
  if (result === "invalid") return reply(request, env, 400, { error: "invalid_input" });
  if (result === "not_found") return reply(request, env, 404, { error: "not_found" });
  return reply(request, env, 200, result);
}

async function issueSavedRoute(request: Request, env: Env, issueId: number): Promise<Response> {
  if (!await isPublicIssue(env.DB,issueId)) return reply(request,env,404,{error:"not_found"});
  const user = await authenticate(request, env);
  if (!user) return reply(request, env, 401, { error: "login_required" });
  const result = await toggleSavedIssue(env.DB, user, issueId, request.method === "POST");
  if (request.method === "POST" && !result) return reply(request, env, 404, { error: "not_found" });
  return reply(request, env, 200, { items: await savedIssues(env.DB, user) });
}

async function issuesRoute(request: Request, env: Env, url: URL): Promise<Response> {
  const rawOffset = url.searchParams.get("offset") ?? "0";
  const offset = /^\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000) return reply(request, env, 400, { error: "invalid_filter" });
  return reply(request, env, 200, { items: await listIssues(env.DB, offset, isTeamOnlyFeed(env)) });
}

async function issueDetailRoute(request: Request, env: Env, issueId: number): Promise<Response> {
  if (!Number.isSafeInteger(issueId) || issueId <= 0) return reply(request, env, 404, { error: "not_found" });
  const issue = await getIssue(env.DB, issueId);
  return issue ? reply(request, env, 200, issue) : reply(request, env, 404, { error: "not_found" });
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
    || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000
    || (rawSince !== null && (!Number.isSafeInteger(guestSince) || guestSince! < 0 || guestSince! > nowSeconds))
    || (user !== null && rawSince !== null)) {
    return reply(request, env, 400, { error: "invalid_filter" });
  }
  const personalization = user === null ? false : (await getRecommendationSettings(env.DB, user)).personalization;
  const result = await homeFeed(env.DB, user, guestSince, category, sort as "recommended" | "newest", offset, nowSeconds, personalization, isTeamOnlyFeed(env));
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

async function issueCommentsRoute(request: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  const issueId = Number(parts[2]);
  if (!Number.isSafeInteger(issueId)) return reply(request, env, 404, { error: "not_found" });
  if (!await isPublicIssue(env.DB,issueId)) return reply(request,env,404,{error:"not_found"});
  const sort = url.searchParams.get("sort") ?? "latest";
  const toneFilter = url.searchParams.get("tone_filter") ?? "false";
  if (toneFilter !== "true" && toneFilter !== "false") return reply(request, env, 400, { error: "invalid_filter" });
  const user = request.headers.has("Authorization") ? await authenticate(request, env) : null;
  if (request.headers.has("Authorization") && user === null) return reply(request, env, 401, { error: "login_required" });
  if (request.method === "GET") {
    if (!["latest", "reactions", "diverse"].includes(sort)) return reply(request, env, 400, { error: "invalid_filter" });
    if (url.searchParams.has("group") && !await getIssue(env.DB, issueId)) return reply(request, env, 404, { error: "not_found" });
    return commentListResponse(request, env, url, issueId, user, sort as "latest" | "reactions" | "diverse", toneFilter === "true");
  }
  if (request.method === "POST") {
    if (user === null) return reply(request, env, 401, { error: "login_required" });
    const data = await body(request);
    const text = typeof data?.body === "string" ? data.body.trim() : "";
    const parentId = data?.parent_id === null || data?.parent_id === undefined ? null : Number(data.parent_id);
    if (!text || charCount(text) > 500) return reply(request, env, 400, { error: "invalid_input" });
    if (parentId !== null && (!Number.isSafeInteger(parentId) || parentId <= 0)) return reply(request, env, 400, { error: "invalid_input" });
    if (await commentsInLastMinute(env.DB, user) >= 5) return reply(request, env, 429, { error: "rate_limited" });
    const articleId = await anchorArticleForIssue(env.DB, issueId);
    if (articleId === null) return reply(request, env, 404, { error: "not_found" });
    try {
      const comment = await createComment(env.DB, user, issueId, parentId, text, articleId, {
        fromDraft: data?.fromDraft === true, draftEdited: data?.draftEdited === true,
      });
      return reply(request, env, 201, comment);
    } catch {
      return reply(request, env, 400, { error: "invalid_input" });
    }
  }
  return reply(request, env, 404, { error: "not_found" });
}

async function commentRoute(request: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  const id = Number(parts[2]);
  if (!Number.isSafeInteger(id)) return reply(request, env, 404, { error: "not_found" });
  const hasAuthorization = request.headers.has("Authorization");
  const user = hasAuthorization ? await authenticate(request, env) : null;
  if (hasAuthorization && user === null) return reply(request, env, 401, { error: "login_required" });
  if (parts[3] === "replies" && request.method === "GET") {
    const replies = await getReplies(env.DB, id, user);
    return reply(request, env, 200, { items: replies });
  }
  if (user === null) return reply(request, env, 401, { error: "login_required" });
  if (parts[3] === "opinion-map-correction" && request.method === "POST") {
    const data = await body(request);
    const requested = data?.requested_group;
    if (!(requested === null || (typeof requested === "string" && requested.trim().length > 0 && requested.length <= 30))) {
      return reply(request, env, 400, { error: "invalid_input" });
    }
    const result = await requestCorrection(env.DB, user, id, typeof requested === "string" ? requested.trim() : null);
    if (result === "invalid_group") return reply(request, env, 400, { error: "invalid_input" });
    return result === "ok" ? reply(request, env, 201, { status: "ok" }) : reply(request, env, 404, { error: "not_found" });
  }
  if (parts[3] === "reactions") {
    const result = await toggleReaction(env.DB, user, id);
    return reply(request, env, 200, result);
  }
  if (parts[3] === "report") {
    const data = await body(request);
    const reason = typeof data?.reason === "string" ? data.reason : "";
    const note = typeof data?.note === "string" ? data.note.trim() : null;
    const blockUser = data?.block_user === true;
    if (!validReason(reason) || (note !== null && charCount(note) > 500)) return reply(request, env, 400, { error: "invalid_input" });
    const ok = await reportComment(env.DB, user, id, reason, note, blockUser);
    if (!ok) return reply(request, env, 404, { error: "not_found" });
    return reply(request, env, 200, { status: "ok" });
  }
  if (request.method === "PATCH") {
    const data = await body(request);
    const text = typeof data?.body === "string" ? data.body.trim() : "";
    if (!text || charCount(text) > 500) return reply(request, env, 400, { error: "invalid_input" });
    const result = await editComment(env.DB, user, id, text);
    if (!result) return reply(request, env, 404, { error: "not_found" });
    return reply(request, env, 200, result);
  }
  if (request.method === "DELETE") {
    const ok = await deleteComment(env.DB, user, id);
    if (!ok) return reply(request, env, 404, { error: "not_found" });
    return reply(request, env, 200, { status: "ok" });
  }
  return reply(request, env, 404, { error: "not_found" });
}

async function userRoute(request: Request, env: Env, url: URL, parts: string[]): Promise<Response> {
  const id = Number(parts[2]);
  if (!Number.isSafeInteger(id)) return reply(request, env, 404, { error: "not_found" });
  const user = await authenticate(request, env);
  if (!user) return reply(request, env, 401, { error: "login_required" });
  if (parts[3] === "block") {
    if (request.method === "DELETE") {
      // Unblock is idempotent: removing a non-blocked user still succeeds.
      await unblockUser(env.DB, user, id);
      return reply(request, env, 200, { unblocked: true });
    }
    if (id === user) return reply(request, env, 400, { error: "invalid_input" });
    try { await blockUser(env.DB, user, id); } catch { return reply(request, env, 404, { error: "not_found" }); }
    return reply(request, env, 200, { status: "ok" });
  }
  if (parts[3] === "profile-stats") {
    const blocked = await env.DB.prepare("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)")
      .bind(user, id, id, user).first();
    if (blocked) return reply(request, env, 404, { error: "not_found" });
    const articleId = Number(url.searchParams.get("article_id") ?? "0");
    if (!Number.isSafeInteger(articleId) || articleId <= 0) return reply(request, env, 400, { error: "invalid_input" });
    const mapping = { issue_id: await issueIdForArticle(env.DB, articleId) };
    const stats = await profileStats(env.DB, id, mapping?.issue_id ?? 0);
    return reply(request, env, 200, stats);
  }
  return reply(request, env, 404, { error: "not_found" });
}

async function aiRoute(request: Request, env: Env, path: string): Promise<Response> {
  const user = await authenticate(request, env);
  if (!user) return reply(request, env, 401, { error: "login_required" });
  const data = await body(request);
  if (path === "/v1/ai/tone-check") {
    const text = typeof data?.body === "string" ? data.body : "";
    if (!text.trim() || charCount(text) > 1000) return reply(request, env, 400, { error: "invalid_input" });
    const result = await aiToneCheckCached(env, text);
    return reply(request, env, 200, result);
  }
  if (path === "/v1/ai/toned-rewrite") {
    const text = typeof data?.body === "string" ? data.body : "";
    if (!text.trim() || charCount(text) > 1000) return reply(request, env, 400, { error: "invalid_input" });
    return reply(request, env, 200, await aiRewriteOpenRouter(env, text));
  }
  if (path === "/v1/ai/suggestions") {
    const articleId = data?.article_id;
    if (!Number.isSafeInteger(articleId) || Number(articleId) <= 0) return reply(request, env, 400, { error: "invalid_input" });
    const issueId = await issueIdForArticle(env.DB, Number(articleId));
    const issue = issueId === null ? null : await issuePoolHeader(env.DB, issueId);
    if (!issue) return reply(request, env, 404, { error: "not_found" });
    return reply(request, env, 200, await aiSuggestionsOpenRouter(env, `${issue.category}: ${issue.title}`));
  }
  if (path === "/v1/ai/comment-draft") {
    // The private buffer is untrusted input; only its length is enforced here
    // and the provider prompt wraps it as data. A null draft is a normal
    // response: the composer keeps the user's own text and stays usable.
    const issueId = data?.issue_id;
    const buffer = typeof data?.body === "string" ? data.body.trim() : "";
    if (!Number.isSafeInteger(issueId) || Number(issueId) <= 0 || charCount(buffer) > 1000) {
      return reply(request, env, 400, { error: "invalid_input" });
    }
    const issue = await issuePoolHeader(env.DB, Number(issueId));
    if (!issue) return reply(request, env, 404, { error: "not_found" });
    const draft = await aiCommentDraft(env, { title: issue.title, category: issue.category }, buffer);
    return reply(request, env, 200, { draft });
  }
  if (path === "/v1/ai/thought-next") {
    const input = validateThoughtNextRequest(data);
    if (!input) return reply(request, env, 400, { error: "invalid_input" });
    const issue = await getIssue(env.DB, input.issue_id);
    if (!issue) return reply(request, env, 404, { error: "not_found" });
    // A team-authored flow is served as written; AI only fills issues without one.
    const authored = (await getTeamIssue(env.DB, input.issue_id, false))?.thought_flow ?? null;
    if (authored) {
      const step1 = input.answers.step1;
      if (step1.kind === "choice" && ![THOUGHT_STEP1_UNSURE, THOUGHT_UNSURE].includes(step1.value) && !authored.issues.includes(step1.value as never)) {
        return reply(request, env, 400, { error: "invalid_input" });
      }
      return reply(request, env, 200, { step: input.step, ...authoredNext(authored, input), fallback: false, source: "authored" });
    }
    const selectedIssue = input.answers.step1.value;
    if (input.answers.step1.kind === "choice" && !["아직 잘 모르겠어요", "아직 모르겠어요"].includes(selectedIssue)
      && !issue.briefing?.thought_start?.issues.includes(selectedIssue)) {
      return reply(request, env, 400, { error: "invalid_input" });
    }
    const result = await aiThoughtNext(env, {
      title: issue.title,
      category: issue.category,
      summary: issue.summary,
      briefing: issue.briefing ? {
        question: issue.briefing.question ?? null,
        facts: issue.briefing.facts ?? null,
        impacts: issue.briefing.impacts ?? null,
      } : null,
    }, input);
    return reply(request, env, 200, { step: input.step, ...result });
  }
  if (path === "/v1/ai/thought-why") {
    const answers = Object.keys(data ?? {}).join(",") === "answers" ? validateThoughtDraftRequest(data)?.answers : null;
    if (!answers) return reply(request, env, 400, { error: "invalid_input" });
    return reply(request, env, 200, await aiThoughtWhy(env, answers));
  }
  if (path === "/v1/ai/thought-polish") {
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    if (!text || charCount(text) > 500 || Object.keys(data ?? {}).join(",") !== "text") return reply(request, env, 400, { error: "invalid_input" });
    return reply(request, env, 200, await aiThoughtPolish(env, text));
  }
  if (path === "/v1/ai/thought-draft") {
    const draftRequest = validateThoughtDraftRequest(data);
    if (!draftRequest) return reply(request, env, 400, { error: "invalid_input" });
    return reply(request, env, 200, await aiThoughtDraft(env, draftRequest));
  }
  return reply(request, env, 404, { error: "not_found" });
}

// Booth mode (event QR flow, DEC-261202-booth-mode): private survey answers
// and behaviour-event logging per user and public issue.
async function boothRoute(request: Request, env: Env, parts: string[]): Promise<Response> {
  const user = await authenticate(request, env);
  if (!user) return reply(request, env, 401, { error: "login_required" });
  const issueId = Number(parts[2]);
  if (!Number.isSafeInteger(issueId) || issueId <= 0 || !await isPublicIssue(env.DB, issueId)) {
    return reply(request, env, 404, { error: "not_found" });
  }
  const action = parts[3];
  if (action === "me") return reply(request, env, 200, await boothStatus(env.DB, user, issueId));
  const data = await body(request);
  if (action === "survey") {
    const answers = validateBoothSurvey(data);
    if (!answers) return reply(request, env, 400, { error: "invalid_input" });
    return reply(request, env, 200, { submitted_at: await saveBoothSurvey(env.DB, user, issueId, answers) });
  }
  const events = validateBoothEvents(data);
  if (!events) return reply(request, env, 400, { error: "invalid_input" });
  await recordBoothEvents(env.DB, user, issueId, events);
  return reply(request, env, 200, { accepted: events.length });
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

async function profileRoute(request: Request, env: Env, user: number): Promise<Response> {
  if (request.method === "PUT") {
    const data = await body(request);
    const nickname = data?.nickname;
    if (!validNickname(nickname)) return reply(request, env, 400, { error: "invalid_input" });
    const result = await updateProfile(env.DB, user, nickname);
    if (!result) {
      const exists = await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(user).first();
      return exists ? reply(request, env, 409, { error: "nickname_taken" }) : reply(request, env, 404, { error: "not_found" });
    }
    return reply(request, env, 200, result);
  }
  return reply(request, env, 200, await getProfile(env.DB, user));
}

async function recommendationRoute(request: Request, env: Env, user: number): Promise<Response> {
  if (request.method === "PUT") {
    const data = await body(request);
    const personalization = data?.personalization;
    if (typeof personalization !== "boolean") return reply(request, env, 400, { error: "invalid_input" });
    return reply(request, env, 200, await updateRecommendationSettings(env.DB, user, personalization));
  }
  return reply(request, env, 200, await getRecommendationSettings(env.DB, user));
}

async function mutateSaved(request: Request, env: Env, user: number, rawId: string): Promise<Response> {
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || !await article(env.DB, id)) return reply(request, env, 404, { error: "not_found" });
  if (request.method === "DELETE") await env.DB.prepare("DELETE FROM saved WHERE user_id=? AND article_id=?").bind(user, id).run();
  else {
    const savedIssueId = await issueIdForArticle(env.DB, id);
    await env.DB.prepare("INSERT OR IGNORE INTO saved(user_id,article_id,issue_id,saved_at) VALUES(?,?,?,?)")
      .bind(user, id, savedIssueId, Math.floor(Date.now() / 1000)).run();
  }
  return reply(request, env, 200, { items: await savedArticles(env.DB, user) });
}

async function adminRoute(request: Request, env: Env, url: URL, path: string): Promise<Response> {
  if (!env.ADMIN_TOKEN) return reply(request, env, 404, { error: "not_found" });
  if (!await adminTokenMatches(env.ADMIN_TOKEN, request.headers.get("Authorization"))) {
    return reply(request, env, 401, { error: "unauthorized" });
  }
  if (path === "/admin/api/comments") {
    const mode = url.searchParams.get("status") ?? "recent";
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (!["recent", "reported"].includes(mode) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100
      || !Number.isSafeInteger(offset) || offset < 0 || offset > 10_000) {
      return reply(request, env, 400, { error: "invalid_input" });
    }
    return reply(request, env, 200, { items: await listAdminComments(env.DB, mode === "reported", limit, offset) });
  }
  if (path === "/admin/api/dashboard") return reply(request,env,200,await dashboard(env.DB));
  if (path === "/admin/api/overview") return reply(request, env, 200, await adminOverview(env.DB));
  if (path === "/admin/api/export") {
    const table = url.searchParams.get("table") ?? "";
    if (!isExportTable(table)) return reply(request, env, 400, { error: "invalid_input" });
    const { csv } = await exportTable(env.DB, table);
    return csvReply(request, env, csv, `prism-${table}.csv`);
  }
  if (path === "/admin/api/reports") {
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000) {
      return reply(request,env,400,{error:"invalid_input"});
    }
    return reply(request,env,200,{items:await listAdminReports(env.DB,limit,offset)});
  }
  const reportMatch = path.match(/^\/admin\/api\/reports\/(\d+)\/resolve$/);
  if (reportMatch) {
    const id = Number(reportMatch[1]);
    const data = await body(request);
    if (!Number.isSafeInteger(id) || id <= 0 || !["processed","rejected"].includes(String(data?.resolution))) return reply(request,env,400,{error:"invalid_input"});
    const ok = await resolveReport(env.DB,id,data!.resolution as "processed" | "rejected");
    return ok ? reply(request,env,200,{status:"ok",resolution:data!.resolution,resolved_by:"ADMIN"}) : reply(request,env,404,{error:"not_found"});
  }
  if (path === "/admin/api/users") {
    const q = (url.searchParams.get("q") ?? "").trim();
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (q.length > 100 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000) return reply(request,env,400,{error:"invalid_input"});
    return reply(request,env,200,{items:await listAdminUsers(env.DB,q,limit,offset)});
  }
  const userMatch = path.match(/^\/admin\/api\/users\/(\d+)(?:\/(suspend|unsuspend))?$/);
  if (userMatch) {
    const id = Number(userMatch[1]);
    if (!Number.isSafeInteger(id) || id <= 0) return reply(request,env,404,{error:"not_found"});
    if (!userMatch[2]) {
      const item = await getAdminUser(env.DB,id);
      return item ? reply(request,env,200,{item}) : reply(request,env,404,{error:"not_found"});
    }
    if (userMatch[2] === "unsuspend") {
      const ok = await setUserSuspended(env.DB,id,false,null,null);
      return ok ? reply(request,env,200,{status:"ok",suspended:false}) : reply(request,env,404,{error:"not_found"});
    }
    const data = await body(request);
    const reason = data?.reason === undefined || data.reason === null ? null : data.reason;
    const until = data?.until === undefined || data.until === null ? null : data.until;
    if ((reason !== null && (typeof reason !== "string" || Array.from(reason).length > 240))
      || (until !== null && (!Number.isSafeInteger(until) || Number(until) <= Math.floor(Date.now()/1000)))) return reply(request,env,400,{error:"invalid_input"});
    const ok = await setUserSuspended(env.DB,id,true,typeof reason === "string" ? reason.trim() : null,typeof until === "number" ? until : null);
    return ok ? reply(request,env,200,{status:"ok",suspended:true,suspended_until:until}) : reply(request,env,404,{error:"not_found"});
  }
  if (path === "/admin/api/crawled-issues") {
    const q = (url.searchParams.get("q") ?? "").trim();
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (q.length > 120 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000) return reply(request,env,400,{error:"invalid_input"});
    return reply(request,env,200,{items:await listCrawledIssues(env.DB,q,limit,offset)});
  }
  const crawlMatch = path.match(/^\/admin\/api\/crawled-issues\/(\d+)\/(hide|unhide|pin|unpin|regenerate-briefing)$/);
  if (crawlMatch) {
    const id = Number(crawlMatch[1]);
    if (!Number.isSafeInteger(id) || id <= 0) return reply(request,env,404,{error:"not_found"});
    if (crawlMatch[2] === "regenerate-briefing") {
      const ok = await scheduleBriefingRegeneration(env.DB,id);
      return ok ? reply(request,env,200,{status:"ok",action:crawlMatch[2]}) : reply(request,env,404,{error:"not_found"});
    }
    const result = await setCrawledIssueState(env.DB,id,crawlMatch[2] as "hide" | "unhide" | "pin" | "unpin");
    return result === "ok" ? reply(request,env,200,{status:"ok",action:crawlMatch[2]})
      : result === "pin_limit" ? reply(request,env,409,{error:"pin_limit"}) : reply(request,env,404,{error:"not_found"});
  }
  if (path === "/admin/api/notices" && request.method === "GET") return reply(request,env,200,{items:await listAdminNotices(env.DB)});
  if (path === "/admin/api/notices" && request.method === "POST") {
    const input = validateNotice(await body(request,48_000));
    if (!input) return reply(request,env,400,{error:"invalid_input"});
    const id = await mutateNotice(env.DB,null,input);
    if (id === null) return reply(request,env,409,{error:"pin_limit"});
    return reply(request,env,201,{item:(await listAdminNotices(env.DB)).find((x:any)=>x.id===id)});
  }
  const noticeMatch = path.match(/^\/admin\/api\/notices\/(\d+)$/);
  if (noticeMatch) {
    const id = Number(noticeMatch[1]);
    if (!Number.isSafeInteger(id) || id <= 0) return reply(request,env,404,{error:"not_found"});
    if (request.method === "DELETE") return await deleteNotice(env.DB,id) ? reply(request,env,200,{status:"ok"}) : reply(request,env,404,{error:"not_found"});
    const input = validateNotice(await body(request,48_000));
    if (!input) return reply(request,env,400,{error:"invalid_input"});
    const updated = await mutateNotice(env.DB,id,input);
    return updated === null ? reply(request,env,409,{error:"pin_limit"}) : updated === 0 ? reply(request,env,404,{error:"not_found"}) :
      reply(request,env,200,{item:(await listAdminNotices(env.DB)).find((x:any)=>x.id===id)});
  }
  if (path === "/admin/api/audit-log") {
    const limit = Number(url.searchParams.get("limit") ?? "50");
    const offset = Number(url.searchParams.get("offset") ?? "0");
    const targetType = url.searchParams.get("target_type") ?? "";
    const action = url.searchParams.get("action") ?? "";
    const targetId = url.searchParams.get("target_id") ?? "";
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000
      || targetType.length > 40 || action.length > 80 || targetId.length > 80) return reply(request,env,400,{error:"invalid_input"});
    return reply(request,env,200,{items:await listAuditLog(env.DB,limit,offset,targetType,action,targetId)});
  }
  if (path === "/admin/api/issues" && request.method === "GET") {
    return reply(request, env, 200, { items: await listTeamIssues(env.DB,true) });
  }
  if (path === "/admin/api/issues" && request.method === "POST") {
    const data = await body(request, 128_000);
    const briefingError = teamIssueBriefingError(data);
    if (briefingError) return reply(request, env, 400, { error: "invalid_briefing", detail: briefingError });
    const input = validateTeamIssue(data);
    if (!input) return reply(request, env, 400, { error: "invalid_input" });
    const requestedStatus = data?.status;
    if (requestedStatus !== undefined && requestedStatus !== "draft" && requestedStatus !== "published") return reply(request,env,400,{error:"invalid_input"});
    const id = await createTeamIssue(env.DB, input, requestedStatus === "published" ? "published" : "draft");
    if (typeof id !== "number") return reply(request, env, 400, { error: "invalid_briefing", detail: id.briefing_error });
    return reply(request, env, 201, { item: await getTeamIssue(env.DB, id) });
  }
  const commentMatch = path.match(/^\/admin\/api\/comments\/(\d+)(?:\/(hide|unhide))?$/);
  if (commentMatch) {
    const id = Number(commentMatch[1]);
    if (!Number.isSafeInteger(id) || id <= 0) return reply(request, env, 404, { error: "not_found" });
    if (request.method === "DELETE") {
      return await adminDeleteComment(env.DB, id)
        ? reply(request, env, 200, { status: "ok" }) : reply(request, env, 404, { error: "not_found" });
    }
    const hidden = commentMatch[2] === "hide";
    return await setCommentHidden(env.DB, id, hidden)
      ? reply(request, env, 200, { status: "ok", hidden })
      : reply(request, env, 404, { error: "not_found" });
  }
  const issueMatch = path.match(/^\/admin\/api\/issues\/(\d+)$/);
  if (issueMatch) {
    const id = Number(issueMatch[1]);
    if (!Number.isSafeInteger(id) || id <= 0) return reply(request, env, 404, { error: "not_found" });
    if (request.method === "GET") {
      const item = await getTeamIssue(env.DB, id);
      return item ? reply(request, env, 200, { item }) : reply(request, env, 404, { error: "not_found" });
    }
    if (request.method === "DELETE") return await deleteTeamIssue(env.DB,id) ? reply(request,env,200,{status:"ok"}) : reply(request,env,404,{error:"not_found"});
    const data = await body(request, 128_000);
    const briefingError = teamIssueBriefingError(data);
    if (briefingError) return reply(request, env, 400, { error: "invalid_briefing", detail: briefingError });
    const input = validateTeamIssue(data);
    if (!input) return reply(request, env, 400, { error: "invalid_input" });
    const updated = await updateTeamIssue(env.DB, id, input);
    if (typeof updated === "object") return reply(request, env, 400, { error: "invalid_briefing", detail: updated.briefing_error });
    if (!updated) return reply(request, env, 404, { error: "not_found" });
    return reply(request, env, 200, { item: await getTeamIssue(env.DB, id) });
  }
  const teamStatusMatch = path.match(/^\/admin\/api\/issues\/(\d+)\/(publish|unpublish|regenerate-briefing|regenerate-map)$/);
  if (teamStatusMatch) {
    const id = Number(teamStatusMatch[1]);
    if (teamStatusMatch[2] === "regenerate-briefing") {
      return await scheduleTeamBriefingRegeneration(env.DB,id)
        ? reply(request,env,200,{status:"ok",action:"regenerate-briefing"})
        : reply(request,env,404,{error:"not_found"});
    }
    if (teamStatusMatch[2] === "regenerate-map") {
      // The next opinion-map read rebuilds from the current visible comments.
      const issue = await getTeamIssue(env.DB, id, false);
      if (!issue) return reply(request, env, 404, { error: "not_found" });
      await env.DB.batch([
        env.DB.prepare("DELETE FROM opinion_map_analyses WHERE issue_id=?").bind(id),
        env.DB.prepare("DELETE FROM opinion_map_locks WHERE issue_id=?").bind(id),
      ]);
      return reply(request, env, 200, { status: "ok", action: "regenerate-map", started: true });
    }
    const status = teamStatusMatch[2] === "publish" ? "published" : "draft";
    return await setTeamIssueStatus(env.DB,id,status) ? reply(request,env,200,{status}) : reply(request,env,404,{error:"not_found"});
  }
  return reply(request, env, 404, { error: "not_found" });
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (method === "OPTIONS") return preflight(request, env);
  if (!methodPathAllowed(path, method)) return reply(request, env, 404, { error: "not_found" });
  if (path.startsWith("/admin/api/")) return adminRoute(request, env, url, path);
  if (path === "/v1/notices") return reply(request, env, 200, { items: await listNotices(env.DB) });
  if (path === "/v1/nickname/check") return nicknameCheckRoute(request, env, url);
  if (path === "/v1/events") return appEventsRoute(request, env);
  if (["POST","PATCH","DELETE"].includes(method) && isUgcWritePath(path)) {
    const user = await authenticate(request, env);
    if (user !== null && await isUserSuspended(env.DB, user)) return reply(request, env, 403, { error: "user_suspended" });
  }
  if (path === "/health") return reply(request, env, 200, { status: "ok" });
  if (path === "/v1/categories") return reply(request, env, 200, { items: ACTIVE_CATEGORIES });
  // Public, non-secret: the app compares this with its own version (DEC for MVP G).
  if (path === "/v1/app/version") return reply(request, env, 200, { latest: env.LATEST_APP_VERSION?.trim() || null });
  if (path === "/v1/issues") return issuesRoute(request, env, url);
  if (/^\/v1\/issues\/\d+$/.test(path)) return issueDetailRoute(request, env, Number(path.split("/")[3]));
  if (path === "/v1/home") return homeRoute(request, env, url);
  if (path === "/v1/auth/register" || path === "/v1/auth/login") return authRoute(request, env, path);
  if (path === "/v1/auth/anonymous") return anonymousRoute(request, env);
  if (path === "/v1/articles") return articleRoute(request, env, url, ["v1", "articles"]);
  if (path.startsWith("/v1/articles/")) return articleRoute(request, env, url, path.split("/").filter(Boolean));
  if (/^\/v1\/issues\/\d+\/saved$/.test(path)) return issueSavedRoute(request, env, Number(path.split("/")[3]));
  if (/^\/v1\/issues\/\d+\/comments$/.test(path)) return issueCommentsRoute(request, env, url, path.split("/").filter(Boolean));
  if (/^\/v1\/comments\/\d+/.test(path)) return commentRoute(request, env, url, path.split("/").filter(Boolean));
  if (/^\/v1\/users\/\d+\/(block|profile-stats)$/.test(path)) return userRoute(request, env, url, path.split("/").filter(Boolean));
  if (path.startsWith("/v1/ai/")) return aiRoute(request, env, path);
  if (path.startsWith("/v1/booth/")) return boothRoute(request, env, path.split("/").filter(Boolean));
  return privateRoute(request, env, url, path.split("/").filter(Boolean));
}

function preflight(request: Request, env: Env): Response {
  const origin = request.headers.get("Origin");
  const allowed = env.PRISM_CORS_ORIGIN.split(",").map(value => value.trim());
  if (!allowed.includes(origin ?? "")) return reply(request, env, 403, { error: "origin_denied" });
  const response = reply(request, env, 204, null);
  response.headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  response.headers.set("Access-Control-Allow-Headers", "Authorization,Content-Type");
  response.headers.set("Access-Control-Max-Age", "600");
  return response;
}
