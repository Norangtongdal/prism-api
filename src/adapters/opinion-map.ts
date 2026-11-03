import type { Env } from "../types";
import { MIN_PUBLIC_COMMENTS, pairKey, shouldRegenerate, validateAndNormalizeDraft, type OpinionMapDraft, type OpinionMapGroup } from "../core/opinion-map";
import { utcMonth } from "../core/summaries";
import { generateOpinionMapAI } from "./openrouter";
import { reserveSummaryBudget, settleSummaryBudget } from "./summaries";

type CommentRow = { id: number; user_id: number; body: string; created_at: number };
type AnalysisRow = { analyzed_at: number; public_comment_count: number; result: string };
type HeaderRow = { title: string; category: string; updated_at: number; source_count: number };
type Stored = OpinionMapDraft & { groups: OpinionMapGroup[] };
const PAGE_SIZE = 2;
const SHORTAGE_COMMENT_PAGE_SIZE = 20;
const MAX_ANALYSIS_INPUT_BYTES = 48_000;
// Bound unauthenticated Opinion Map comment reads to avoid unbounded D1/memory/CPU use.
const MAX_PUBLIC_COMMENTS = 200;

async function publicComments(db: D1Database, issueId: number, viewerId: number | null): Promise<CommentRow[]> {
  const blocked = viewerId === null ? "" : "AND c.user_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id=?)";
  const statement = db.prepare(`SELECT c.id,c.user_id,c.body,c.created_at FROM comments c WHERE c.issue_id=? AND c.deleted_at IS NULL ${blocked} ORDER BY c.created_at DESC,c.id DESC LIMIT ?`);
  return (viewerId === null ? await statement.bind(issueId, MAX_PUBLIC_COMMENTS).all<CommentRow>() : await statement.bind(issueId, viewerId, MAX_PUBLIC_COMMENTS).all<CommentRow>()).results;
}

async function header(db: D1Database, issueId: number): Promise<HeaderRow | null> {
  // Pool-aware: the live generation first, then the archive, then the legacy
  // `issues` table (which holds only pre-0006 rows that tests still target).
  return db.prepare(`SELECT issue_title title,issue_category category,issue_updated_at updated_at,
      (SELECT COUNT(*) FROM issue_generation_articles iga
        JOIN issue_generation_issues i ON i.generation_id=iga.generation_id AND i.cluster_key=iga.cluster_key
        JOIN issue_generation_state state ON i.generation_id=state.generation_id
        WHERE state.singleton=1 AND i.issue_id=selected.issue_id) +
      (SELECT COUNT(*) FROM archived_issue_articles WHERE issue_id=selected.issue_id) +
      (SELECT COUNT(*) FROM issue_articles WHERE issue_id=selected.issue_id) source_count
    FROM (
      SELECT 2 live,i.issue_id,i.title issue_title,i.category issue_category,i.updated_at issue_updated_at
        FROM issue_generation_issues i JOIN issue_generation_state state ON i.generation_id=state.generation_id
        WHERE state.singleton=1 AND i.issue_id=?
      UNION ALL
      SELECT 1,a.issue_id,a.title,a.category,a.updated_at FROM archived_issues a WHERE a.issue_id=?
      UNION ALL
      SELECT 0,i2.id,i2.title,i2.category,i2.updated_at FROM issues i2 WHERE i2.id=?
    ) selected ORDER BY live DESC LIMIT 1`)
    .bind(issueId, issueId, issueId).first<HeaderRow>();
}

async function cached(db: D1Database, issueId: number): Promise<AnalysisRow | null> {
  return db.prepare("SELECT analyzed_at,public_comment_count,result FROM opinion_map_analyses WHERE issue_id=?")
    .bind(issueId).first<AnalysisRow>();
}

function stored(result: string): Stored | null {
  try {
    const parsed = JSON.parse(result) as { groups?: OpinionMapGroup[]; intersections?: OpinionMapDraft["intersections"] };
    if (!Array.isArray(parsed.groups) || !Array.isArray(parsed.intersections)) return null;
    return { groups: parsed.groups, intersections: parsed.intersections };
  } catch { return null; }
}

async function generate(env: Env, issueId: number, comments: CommentRow[], existing: AnalysisRow | null, now: number): Promise<AnalysisRow | null> {
  const input = JSON.stringify({ issue_id: issueId, comments: comments.map(({ id, body }) => ({ id, body })) });
  if (new TextEncoder().encode(input).length > MAX_ANALYSIS_INPUT_BYTES) return existing;
  const reservation = await reserveSummaryBudget(env.DB, utcMonth(now), now);
  if (!reservation) return existing;
  const result = await generateOpinionMapAI(env, input, comments.map(comment => comment.id), reservation.amount);
  await settleSummaryBudget(env.DB, reservation, result.costMicros);
  if (!result.ok) return existing;
  const serialized = JSON.stringify(result.output);
  await env.DB.prepare(`INSERT INTO opinion_map_analyses(issue_id,analyzed_at,public_comment_count,result) VALUES(?,?,?,?)
    ON CONFLICT(issue_id) DO UPDATE SET analyzed_at=excluded.analyzed_at,public_comment_count=excluded.public_comment_count,result=excluded.result`)
    .bind(issueId, now, comments.length, serialized).run();
  return { analyzed_at: now, public_comment_count: comments.length, result: serialized };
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
};

export async function opinionMap(env: Env, issueId: number, viewerId: number | null, commentOffset = 0): Promise<OpinionMapResponse | null> {
  const [issueHeader, comments, allComments, previous] = await Promise.all([
    header(env.DB, issueId), publicComments(env.DB, issueId, viewerId), publicComments(env.DB, issueId, null), cached(env.DB, issueId),
  ]);
  if (!issueHeader) return null;
  if (comments.length < MIN_PUBLIC_COMMENTS) return {
    state: "insufficient", header: issueHeader, public_comment_count: comments.length, analyzed_at: previous?.analyzed_at ?? null,
    groups: [], comments: comments.slice(commentOffset, commentOffset + SHORTAGE_COMMENT_PAGE_SIZE).map(comment => ({ id: comment.id, body: comment.body, mine: comment.user_id === viewerId, created_at: comment.created_at })),
    has_more_comments: commentOffset + SHORTAGE_COMMENT_PAGE_SIZE < comments.length, cached: false,
  };
  const now = Math.floor(Date.now() / 1000);
  const shouldUpdate = !previous || shouldRegenerate(previous.public_comment_count, allComments.length, previous.analyzed_at, now);
  const analysis = shouldUpdate ? await generate(env, issueId, allComments, previous, now) : previous;
  const result = analysis && stored(analysis.result);
  if (!analysis || !result) return {
    state: "unavailable", header: issueHeader, public_comment_count: comments.length, analyzed_at: previous?.analyzed_at ?? null,
    groups: [], comments: [], has_more_comments: false, cached: false,
  };
  const visibleIds = new Set(comments.map(comment => comment.id));
  const byId = new Map(comments.map(comment => [comment.id, comment]));
  const mappedGroups = result.groups.map((group, index) => {
    const ids = group.comment_ids.filter(id => visibleIds.has(id));
    const own = ids.map(id => byId.get(id)).find(comment => comment?.user_id === viewerId);
    return { ...group, id: `g${index + 1}`, comment_ids: ids, count: ids.length, percent: Math.round(ids.length / Math.max(1, comments.length) * 100), mine: own !== undefined, my_comment: own ? { id: own.id, body: own.body, mine: true as const, created_at: own.created_at } : null };
  }).filter(group => group.count > 0);
  const retainedGroups = mappedGroups.filter(group => group.name !== "기타" && group.count >= 3);
  const retainedIds = new Set(retainedGroups.flatMap(group => group.comment_ids));
  const remainderIds = comments.map(comment => comment.id).filter(id => !retainedIds.has(id));
  if (retainedGroups.length < 2) return {
    state: "unavailable", header: issueHeader, public_comment_count: comments.length, analyzed_at: analysis.analyzed_at,
    groups: [], comments: [], has_more_comments: false, cached: true,
  };
  if (remainderIds.length > 0) {
    const existingOther = mappedGroups.find(group => group.name === "기타");
    if (remainderIds.length < 3 || !existingOther) return {
      state: "unavailable", header: issueHeader, public_comment_count: comments.length, analyzed_at: analysis.analyzed_at,
      groups: [], comments: [], has_more_comments: false, cached: true,
    };
    const own = remainderIds.map(id => byId.get(id)).find(comment => comment?.user_id === viewerId);
    retainedGroups.push({ ...existingOther, comment_ids: remainderIds, count: remainderIds.length,
      percent: Math.round(remainderIds.length / comments.length * 100), mine: own !== undefined,
      my_comment: own ? { id: own.id, body: own.body, mine: true as const, created_at: own.created_at } : null });
  }
  const groups = retainedGroups;
  return { state: "ready", header: issueHeader, public_comment_count: comments.length, analyzed_at: analysis.analyzed_at,
    groups, comments: [], has_more_comments: false, cached: !shouldUpdate || analysis.analyzed_at !== now };
}

export async function cachedGroupAssignments(db: D1Database, issueId: number): Promise<{ groupByComment: Map<number, string>; nameById: Map<string, string> }> {
  const row = await cached(db, issueId);
  const result = row && stored(row.result);
  const groupByComment = new Map<number, string>();
  const nameById = new Map<string, string>();
  for (const group of result?.groups ?? []) {
    nameById.set(group.id, group.name);
    for (const id of group.comment_ids) groupByComment.set(id, group.name);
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
