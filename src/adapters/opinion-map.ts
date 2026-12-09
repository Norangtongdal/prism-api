import type { Env } from "../types";
import { MIN_PUBLIC_COMMENTS, RUN_LOCK_SECONDS, pairKey, shouldRegenerate, signatureOf, supportedCommonGround, type OpinionCommonGround, type OpinionMapDraft, type OpinionMapGroup } from "../core/opinion-map";
import { utcMonth } from "../core/summaries";
import { generateOpinionMapAI } from "./openrouter";
import { reserveSummaryBudget, settleSummaryBudget, configuredCapMicros } from "./summaries";
import { settleCharge } from "./openrouter";

type CommentRow = { id: number; user_id: number; body: string; created_at: number; edited_at: number | null };
type AnalysisRow = { analyzed_at: number; public_comment_count: number; result: string; signature: string | null };
type HeaderRow = { title: string; category: string; updated_at: number; source_count: number };
type Stored = { groups: OpinionMapGroup[]; intersections: OpinionMapDraft["intersections"]; common_ground: OpinionCommonGround[] };
const PAGE_SIZE = 2;
const SHORTAGE_COMMENT_PAGE_SIZE = 20;
const MAX_ANALYSIS_INPUT_BYTES = 48_000;
// Bound unauthenticated Opinion Map comment reads to avoid unbounded D1/memory/CPU use.
const MAX_PUBLIC_COMMENTS = 200;

async function publicComments(db: D1Database, issueId: number, viewerId: number | null): Promise<CommentRow[]> {
  const blocked = viewerId === null ? "" : "AND c.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id=?)";
  const statement = db.prepare(`SELECT c.id,c.user_id,c.body,c.created_at,c.edited_at FROM comments c WHERE c.issue_id=? AND c.deleted_at IS NULL AND c.admin_hidden_at IS NULL ${blocked} ORDER BY c.created_at DESC,c.id DESC LIMIT ?`);
  return (viewerId === null ? await statement.bind(issueId, MAX_PUBLIC_COMMENTS).all<CommentRow>() : await statement.bind(issueId, viewerId, MAX_PUBLIC_COMMENTS).all<CommentRow>()).results;
}

async function cached(db: D1Database, issueId: number): Promise<AnalysisRow | null> {
  return db.prepare("SELECT analyzed_at,public_comment_count,result,signature FROM opinion_map_analyses WHERE issue_id=?")
    .bind(issueId).first<AnalysisRow>();
}

async function acquireLock(db: D1Database, issueId: number, now: number): Promise<boolean> {
  const result = await db.prepare(`INSERT INTO opinion_map_locks(issue_id,locked_at) VALUES(?,?)
    ON CONFLICT(issue_id) DO UPDATE SET locked_at=excluded.locked_at WHERE opinion_map_locks.locked_at<=?`)
    .bind(issueId, now, now - RUN_LOCK_SECONDS).run();
  return (result.meta.changes ?? 0) === 1;
}

async function releaseLock(db: D1Database, issueId: number): Promise<void> {
  await db.prepare("DELETE FROM opinion_map_locks WHERE issue_id=?").bind(issueId).run();
}

function stored(result: string): Stored | null {
  try {
    const parsed = JSON.parse(result) as { groups?: OpinionMapGroup[]; intersections?: OpinionMapDraft["intersections"]; common_ground?: OpinionCommonGround[] };
    if (!Array.isArray(parsed.groups) || !Array.isArray(parsed.intersections)) return null;
    // Analyses stored before common ground existed simply have none.
    return { groups: parsed.groups, intersections: parsed.intersections, common_ground: Array.isArray(parsed.common_ground) ? parsed.common_ground : [] };
  } catch { return null; }
}

/** Ids stored with an analysis; null when that result cannot be read, which
 *  counts as a change so a broken cache is replaced instead of pinned. */
function analyzedCommentIds(result: string): Set<number> | null {
  const parsed = stored(result);
  return parsed ? new Set(parsed.groups.flatMap(group => group.comment_ids)) : null;
}

/** Generates one analysis and, when the visible set changed while it ran,
 *  reruns once with the finished result as the previous reference. */
async function generate(env: Env, issueId: number, comments: CommentRow[], existing: AnalysisRow | null, now: number, signature: string): Promise<AnalysisRow | null> {
  const previous = existing ? stored(existing.result) : null;
  const input = JSON.stringify({
    issue_id: issueId,
    comments: comments.map(({ id, body }) => ({ id, body })),
    // Keep the previous grouping stable when the comment set barely moved.
    previous: previous ? {
      groups: previous.groups.map(group => ({ id: group.id, name: group.name, comment_ids: group.comment_ids })),
      intersections: previous.intersections.map(pair => ({ group_a: pair.group_a, group_b: pair.group_b, common_points: pair.common_points })),
    } : null,
  });
  if (new TextEncoder().encode(input).length > MAX_ANALYSIS_INPUT_BYTES) return existing;
  const reservation = await reserveSummaryBudget(env.DB, utcMonth(now), now, configuredCapMicros(env));
  if (!reservation) return existing;
  const result = await generateOpinionMapAI(env, input, comments.map(comment => comment.id), reservation.amount);
  await settleSummaryBudget(env.DB, reservation, result.ok ? result.costMicros : settleCharge(result));
  if (!result.ok) return existing;
  const serialized = JSON.stringify(result.output);
  await env.DB.prepare(`INSERT INTO opinion_map_analyses(issue_id,analyzed_at,public_comment_count,result,signature) VALUES(?,?,?,?,?)
    ON CONFLICT(issue_id) DO UPDATE SET analyzed_at=excluded.analyzed_at,public_comment_count=excluded.public_comment_count,result=excluded.result,signature=excluded.signature`)
    .bind(issueId, now, comments.length, serialized, signature).run();
  const storedRow: AnalysisRow = { analyzed_at: now, public_comment_count: comments.length, result: serialized, signature };
  const after = await signatureOf(await publicComments(env.DB, issueId, null));
  if (after !== signature) {
    return generate(env, issueId, await publicComments(env.DB, issueId, null), storedRow, Math.floor(Date.now() / 1000), after);
  }
  return storedRow;
}

export type OpinionMapResponse = {
  state: "ready" | "insufficient" | "unavailable";
  header: HeaderRow;
  public_comment_count: number;
  analyzed_at: number | null;
  groups: Array<OpinionMapGroup & { count: number; percent: number; mine: boolean; my_comment: { id: number; body: string; mine: true; created_at: number } | null }>;
  comments: Array<{ id: number; body: string; mine: boolean; created_at: number }>;
  has_more_comments: boolean;
  cached: boolean;
  /** Points several groups share, with the evidence still visible now. */
  common_ground: Array<{ point: string; comment_count: number; group_count: number; group_ids: string[] }>;
  /** Pairs that actually have an intersection, so the app can open the first one. */
  intersections: Array<{ group_a: string; group_b: string }>;
};

export async function opinionMap(env: Env, issueId: number, viewerId: number | null, commentOffset: number, issueHeader: HeaderRow): Promise<OpinionMapResponse> {
  // Captured before the snapshot read: a comment added or edited during the
  // analysis (or in the same second as this timestamp) still counts next time.
  const now = Math.floor(Date.now() / 1000);
  const [comments, allComments, previous] = await Promise.all([
    publicComments(env.DB, issueId, viewerId), publicComments(env.DB, issueId, null), cached(env.DB, issueId),
  ]);
  if (comments.length < MIN_PUBLIC_COMMENTS) return {
    state: "insufficient", header: issueHeader, public_comment_count: comments.length, analyzed_at: previous?.analyzed_at ?? null,
    groups: [], comments: comments.slice(commentOffset, commentOffset + SHORTAGE_COMMENT_PAGE_SIZE).map(comment => ({ id: comment.id, body: comment.body, mine: comment.user_id === viewerId, created_at: comment.created_at })),
    has_more_comments: commentOffset + SHORTAGE_COMMENT_PAGE_SIZE < comments.length, cached: false, common_ground: [], intersections: [],
  };
  const signature = await signatureOf(allComments);
  const shouldUpdate = shouldRegenerate(previous?.signature ?? null, signature);
  let analysis = previous;
  if (shouldUpdate) {
    // One regeneration at a time per issue; a caller that loses the lock keeps
    // serving the last finished analysis while the run finishes.
    if (await acquireLock(env.DB, issueId, now)) {
      try { analysis = await generate(env, issueId, allComments, previous, now, signature); }
      finally { await releaseLock(env.DB, issueId); }
    }
  }
  const result = analysis && stored(analysis.result);
  if (!analysis || !result) return {
    state: "unavailable", header: issueHeader, public_comment_count: comments.length, analyzed_at: previous?.analyzed_at ?? null,
    groups: [], comments: [], has_more_comments: false, cached: false, common_ground: [], intersections: [],
  };
  const groups = visibleGroups(result, comments, viewerId);
  if (!groups.length) return {
    state: "unavailable", header: issueHeader, public_comment_count: comments.length, analyzed_at: analysis.analyzed_at,
    groups: [], comments: [], has_more_comments: false, cached: true, common_ground: [], intersections: [],
  };
  return { state: "ready", header: issueHeader, public_comment_count: comments.length, analyzed_at: analysis.analyzed_at,
    groups, comments: [], has_more_comments: false, cached: !shouldUpdate || analysis.analyzed_at !== now,
    common_ground: visibleCommonGround(result.common_ground ?? [], groups),
    intersections: visibleIntersections(result, groups) };
}

function visibleIntersections(result: Stored, groups: OpinionMapResponse["groups"]): OpinionMapResponse["intersections"] {
  const names = new Set(groups.map(group => group.name));
  return result.intersections
    .filter(pair => names.has(pair.group_a) && names.has(pair.group_b))
    .map(pair => ({ group_a: pair.group_a, group_b: pair.group_b }));
}

/** Recounts each point against the comments visible now (hidden ones drop out). */
function visibleCommonGround(points: OpinionCommonGround[], groups: OpinionMapResponse["groups"]): OpinionMapResponse["common_ground"] {
  return supportedCommonGround(points, groups).map(item => {
    const groupIds = [...new Set(item.comment_ids.map(id => groups.find(group => group.comment_ids.includes(id))?.id).filter((id): id is string => !!id))];
    return { point: item.point, comment_count: item.comment_ids.length, group_count: groupIds.length, group_ids: groupIds };
  });
}

function visibleGroups(result: Stored, comments: CommentRow[], viewerId: number | null): OpinionMapResponse["groups"] {
  if (comments.length < MIN_PUBLIC_COMMENTS) return [];
  const byId = new Map(comments.map(comment => [comment.id, comment]));
  const mappedGroups = result.groups.map((group, index) => {
    const ids = group.comment_ids.filter(id => byId.has(id));
    const own = ids.map(id => byId.get(id)).find(comment => comment?.user_id === viewerId);
    // Cached reasons may quote a now-hidden comment. Without per-reason
    // provenance only a wholly visible group's reasons can be served as-is.
    const reasons = ids.length === group.comment_ids.length ? group.reasons : [];
    return { ...group, reasons, id: `g${index + 1}`, comment_ids: ids, count: ids.length, percent: Math.round(ids.length / Math.max(1, comments.length) * 100), mine: own !== undefined, my_comment: own ? { id: own.id, body: own.body, mine: true as const, created_at: own.created_at } : null };
  }).filter(group => group.count > 0);
  const retainedGroups = mappedGroups.filter(group => group.name !== "기타" && group.count >= 3);
  const retainedIds = new Set(retainedGroups.flatMap(group => group.comment_ids));
  const remainderIds = comments.map(comment => comment.id).filter(id => !retainedIds.has(id));
  if (retainedGroups.length < 2) return [];
  if (remainderIds.length > 0) {
    // Comments whose group fell below the three-comment floor are folded into
    // the largest remaining group, matching how a fresh analysis assigns
    // leftovers. The map never drops a visible comment's share.
    const largest = [...retainedGroups].sort((a, b) => b.count - a.count)[0];
    const own = remainderIds.map(id => byId.get(id)).find(comment => comment?.user_id === viewerId);
    largest.comment_ids = [...largest.comment_ids, ...remainderIds];
    largest.count = largest.comment_ids.length;
    largest.percent = Math.round(largest.count / comments.length * 100);
    if (own) {
      largest.mine = true;
      largest.my_comment = { id: own.id, body: own.body, mine: true as const, created_at: own.created_at };
    }
  }
  // Shares must add to 100%: the last group absorbs the rounding remainder.
  let accumulated = 0;
  retainedGroups.forEach((group, index) => {
    if (index === retainedGroups.length - 1) group.percent = Math.max(0, 100 - accumulated);
    else { group.percent = Math.round(group.count / comments.length * 100); accumulated += group.percent; }
  });
  return retainedGroups;
}

export async function cachedGroupAssignments(db: D1Database, issueId: number, viewerId: number | null): Promise<{ groupByComment: Map<number, string>; nameById: Map<string, string> }> {
  const row = await cached(db, issueId);
  const result = row && stored(row.result);
  const groupByComment = new Map<number, string>();
  const nameById = new Map<string, string>();
  const visible = new Set(result ? (await publicComments(db, issueId, viewerId)).map(comment => comment.id) : []);
  if (visible.size < MIN_PUBLIC_COMMENTS) return { groupByComment, nameById };
  for (const group of result?.groups ?? []) {
    nameById.set(group.id, group.name);
    for (const id of group.comment_ids) if (visible.has(id)) groupByComment.set(id, group.name);
  }
  return { groupByComment, nameById };
}

export async function intersection(env: Env, issueId: number, groupA: string, groupB: string, page: number): Promise<{ group_a: string; group_b: string; common_points: string[]; divergence: string; page: number; pages: number; none: boolean } | null> {
  const row = await cached(env.DB, issueId);
  const result = row && stored(row.result);
  if (!result || groupA === groupB) return null;
  const a = result.groups.find(group => group.name === groupA);
  const b = result.groups.find(group => group.name === groupB);
  if (!a || !b) return null;
  const pair = result.intersections.find(item => pairKey(item.group_a, item.group_b) === pairKey(groupA, groupB));
  if (!pair) return null;
  const points = pair.common_points;
  const pages = Math.max(1, Math.ceil(points.length / PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), pages);
  return { group_a: groupA, group_b: groupB, common_points: points.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE), divergence: pair.divergence, page: safePage, pages, none: points.length === 0 };
}

export async function requestCorrection(db: D1Database, userId: number, commentId: number, requestedGroup: string | null): Promise<"ok" | "not_found" | "invalid_group"> {
  const comment = await db.prepare("SELECT c.issue_id FROM comments c WHERE c.id=? AND c.user_id=? AND c.deleted_at IS NULL")
    .bind(commentId, userId).first<{ issue_id: number | null }>();
  if (!comment?.issue_id) return "not_found";
  const snapshot = await cached(db, comment.issue_id);
  const data = snapshot && stored(snapshot.result);
  const current = data?.groups.find(group => group.comment_ids.includes(commentId));
  if (!current) return "not_found";
  if (requestedGroup !== null && !data?.groups.some(group => group.name === requestedGroup)) return "invalid_group";
  const note = JSON.stringify({ kind: "opinion_map_correction", current_group: current.name, requested_group: requestedGroup });
  await db.prepare("INSERT INTO comment_reports(comment_id,reporter_id,reason,note,block_user,created_at) VALUES(?,?,'기타',?,0,?)")
    .bind(commentId, userId, note, Math.floor(Date.now() / 1000)).run();
  return "ok";
}
