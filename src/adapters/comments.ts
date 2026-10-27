import type { Env } from "../types";

export type CommentUser = { id: number; nickname: string };
export type Comment = {
  id: number;
  issue_id: number | null;
  parent_id: number | null;
  user_id: number;
  nickname: string;
  body: string;
  toned_body: string | null;
  created_at: number;
  deleted_at: number | null;
  reaction_count: number;
  reacted: boolean;
  reply_count: number;
  blocked: boolean;
};

const MAX_BODY = 1000;
const VALID_REASONS = ["욕설·비하", "혐오 표현", "인신공격·괴롭힘", "허위 정보", "스팸·광고", "개인정보 노출", "기타"];

export function validReason(reason: string): boolean {
  return VALID_REASONS.includes(reason);
}

export async function listComments(
  db: D1Database,
  issueId: number,
  viewerId: number | null,
  sort: "latest" | "reactions" | "diverse",
): Promise<Comment[]> {
  const blockedIds = viewerId === null ? [] : await blockedBy(db, viewerId);
  const rows = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,u.email,c.body,c.toned_body,c.created_at,c.deleted_at,
      (SELECT COUNT(*) FROM comment_reactions r WHERE r.comment_id=c.id) reaction_count,
      (SELECT COUNT(*) FROM comments r WHERE r.parent_id=c.id AND r.deleted_at IS NULL) reply_count
    FROM comments c JOIN users u ON u.id=c.user_id
    WHERE (c.issue_id=? OR c.article_id IN (SELECT article_id FROM issue_generation_articles WHERE generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1) AND cluster_key=(SELECT cluster_key FROM issue_generation_issues WHERE issue_id=? AND generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1) LIMIT 1)))
    AND c.parent_id IS NULL`)
    .bind(issueId, issueId).all<any>();
  let comments = rows.results.map(row => toComment(row, viewerId, blockedIds));
  if (sort === "reactions") {
    comments.sort((a, b) => b.reaction_count - a.reaction_count || b.created_at - a.created_at);
  } else if (sort === "diverse") {
    // consume existing opinion-map groups if present, else latest
    comments.sort((a, b) => b.created_at - a.created_at);
  } else {
    comments.sort((a, b) => b.created_at - a.created_at);
  }
  // filter blocked users' content (hide entirely)
  if (viewerId !== null) {
    comments = comments.filter(c => !blockedIds.includes(c.user_id));
  }
  return comments;
}

export async function getReplies(db: D1Database, parentId: number, viewerId: number | null): Promise<Comment[]> {
  const blockedIds = viewerId === null ? [] : await blockedBy(db, viewerId);
  const rows = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,u.email,c.body,c.toned_body,c.created_at,c.deleted_at,
      (SELECT COUNT(*) FROM comment_reactions r WHERE r.comment_id=c.id) reaction_count,
      0 reply_count
    FROM comments c JOIN users u ON u.id=c.user_id
    WHERE c.parent_id=?`).bind(parentId).all<any>();
  let replies = rows.results.map(row => toComment(row, viewerId, blockedIds));
  if (viewerId !== null) replies = replies.filter(c => !blockedIds.includes(c.user_id));
  replies.sort((a, b) => a.created_at - b.created_at);
  return replies;
}

function toComment(row: any, viewerId: number | null, blockedIds: number[]): Comment {
  const deleted = row.deleted_at !== null;
  const blocked = blockedIds.includes(row.user_id);
  return {
    id: row.id,
    issue_id: row.issue_id,
    parent_id: row.parent_id,
    user_id: row.user_id,
    nickname: nicknameFromEmail(row.email),
    body: deleted ? "" : row.body,
    toned_body: row.toned_body,
    created_at: row.created_at,
    deleted_at: row.deleted_at,
    reaction_count: row.reaction_count ?? 0,
    reacted: false,
    reply_count: row.reply_count ?? 0,
    blocked,
  };
}

function nicknameFromEmail(email: string): string {
  return email.split("@")[0];
}

async function blockedBy(db: D1Database, userId: number): Promise<number[]> {
  const r = await db.prepare("SELECT blocked_id FROM user_blocks WHERE blocker_id=?").bind(userId).all<{ blocked_id: number }>();
  return r.results.map(x => x.blocked_id);
}

export async function createComment(
  db: D1Database,
  userId: number,
  issueId: number,
  parentId: number | null,
  body: string,
): Promise<Comment> {
  const now = Math.floor(Date.now() / 1000);
  await db.prepare(`INSERT INTO comments(user_id,issue_id,parent_id,body,created_at) VALUES(?,?,?,?,?)`)
    .bind(userId, issueId, parentId, body, now).run();
  const row = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,u.email,c.body,c.toned_body,c.created_at,c.deleted_at FROM comments c JOIN users u ON u.id=c.user_id WHERE c.user_id=? AND c.created_at=? ORDER BY c.id DESC LIMIT 1`)
    .bind(userId, now).first<any>();
  return toComment({ ...row, reaction_count: 0, reply_count: 0 }, userId, []);
}

export async function editComment(db: D1Database, userId: number, commentId: number, body: string): Promise<Comment | null> {
  const existing = await db.prepare("SELECT user_id FROM comments WHERE id=?").bind(commentId).first<{ user_id: number }>();
  if (!existing || existing.user_id !== userId) return null;
  await db.prepare("UPDATE comments SET body=?, toned_body=NULL WHERE id=?").bind(body, commentId).run();
  const row = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,u.email,c.body,c.toned_body,c.created_at,c.deleted_at FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=?`).bind(commentId).first<any>();
  return toComment({ ...row, reaction_count: 0, reply_count: 0 }, userId, []);
}

export async function deleteComment(db: D1Database, userId: number, commentId: number): Promise<boolean> {
  const existing = await db.prepare("SELECT user_id FROM comments WHERE id=?").bind(commentId).first<{ user_id: number }>();
  if (!existing || existing.user_id !== userId) return false;
  const replies = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE parent_id=? AND deleted_at IS NULL").bind(commentId).first<{ n: number }>();
  if ((replies?.n ?? 0) > 0) {
    await db.prepare("UPDATE comments SET deleted_at=?, body='' WHERE id=?").bind(Math.floor(Date.now() / 1000), commentId).run();
  } else {
    await db.prepare("DELETE FROM comments WHERE id=?").bind(commentId).run();
  }
  return true;
}

export async function toggleReaction(db: D1Database, userId: number, commentId: number): Promise<{ reacted: boolean; count: number }> {
  const existing = await db.prepare("SELECT 1 FROM comment_reactions WHERE comment_id=? AND user_id=?").bind(commentId, userId).first();
  if (existing) {
    await db.prepare("DELETE FROM comment_reactions WHERE comment_id=? AND user_id=?").bind(commentId, userId).run();
  } else {
    await db.prepare("INSERT INTO comment_reactions(comment_id,user_id,created_at) VALUES(?,?,?)").bind(commentId, userId, Math.floor(Date.now() / 1000)).run();
  }
  const count = await db.prepare("SELECT COUNT(*) AS n FROM comment_reactions WHERE comment_id=?").bind(commentId).first<{ n: number }>();
  return { reacted: !existing, count: count?.n ?? 0 };
}

export async function reportComment(db: D1Database, userId: number, commentId: number, reason: string, note: string | null, blockUser: boolean): Promise<boolean> {
  if (!validReason(reason)) return false;
  const comment = await db.prepare("SELECT user_id FROM comments WHERE id=?").bind(commentId).first<{ user_id: number }>();
  if (!comment) return false;
  await db.prepare("INSERT INTO comment_reports(comment_id,reporter_id,reason,note,block_user,created_at) VALUES(?,?,?,?,?,?)")
    .bind(commentId, userId, reason, note, blockUser ? 1 : 0, Math.floor(Date.now() / 1000)).run();
  if (blockUser) {
    await db.prepare("INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)")
      .bind(userId, comment.user_id, Math.floor(Date.now() / 1000)).run();
  }
  return true;
}

export async function blockUser(db: D1Database, userId: number, targetId: number): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)")
    .bind(userId, targetId, Math.floor(Date.now() / 1000)).run();
}

export async function profileStats(db: D1Database, userId: number, issueId: number): Promise<{ nickname: string; commentCount: number; reactionCount: number; issueCommentCount: number; lastActive: number }> {
  const user = await db.prepare("SELECT email,created_at FROM users WHERE id=?").bind(userId).first<{ email: string; created_at: number }>();
  const commentCount = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE user_id=? AND deleted_at IS NULL").bind(userId).first<{ n: number }>();
  const reactionCount = await db.prepare("SELECT COUNT(*) AS n FROM comment_reactions WHERE user_id=?").bind(userId).first<{ n: number }>();
  const issueCommentCount = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE user_id=? AND issue_id=? AND deleted_at IS NULL").bind(userId, issueId).first<{ n: number }>();
  const last = await db.prepare("SELECT created_at FROM comments WHERE user_id=? ORDER BY created_at DESC LIMIT 1").bind(userId).first<{ created_at: number }>();
  return {
    nickname: user ? nicknameFromEmail(user.email) : "",
    commentCount: commentCount?.n ?? 0,
    reactionCount: reactionCount?.n ?? 0,
    issueCommentCount: issueCommentCount?.n ?? 0,
    lastActive: last?.created_at ?? (user?.created_at ?? 0),
  };
}

// AI helpers: rule-based fallback. OpenRouter integration shares the existing cap ledger.
export function toneCheck(body: string): { flagged: boolean; reason: string } {
  const banned = ["바보", "멍청", "죽어", "꺼져"];
  const lower = body.toLowerCase();
  for (const w of banned) {
    if (lower.includes(w)) return { flagged: true, reason: "공격적인 표현이 포함되어 숨겨졌어요." };
  }
  return { flagged: false, reason: "" };
}

export function tonedRewrite(body: string): string {
  // Simple rule-based softening
  return body.replace(/바보/g, "어리석은").replace(/멍청/g, "미숙한");
}

export function suggestionQuestions(): string[] {
  return ["통행 제한, 누구에게 어떤 변화가 생길까요?", "대기질 개선을 위해 무엇이 먼저 필요할까요?"];
}

export function nextPhrases(): string[] {
  return ["왜냐하면", "다만", "만약", "그래서", "혹시", "버스 배차", "대기질", "주변 도로"];
}

export function m07Phrases(): { label: string; text: string }[] {
  return [
    { label: "생각 말하기", text: "저는 이 부분이 중요하다고 생각해요." },
    { label: "이유 설명하기", text: "그렇게 생각한 이유는…" },
    { label: "다른 의견 묻기", text: "이 부분을 조금 더 설명해주실 수 있나요?" },
    { label: "공통점 찾기", text: "말씀하신 내용 중 이 부분에는 공감해요." },
    { label: "다른 입장 표현하기", text: "저는 이 점에서는 다르게 생각해요." },
    { label: "판단 유보하기", text: "아직 판단하기 어려워서 더 알아보고 싶어요." },
  ];
}

export async function aiToneCheckCached(db: D1Database, body: string): Promise<{ flagged: boolean; reason: string; toned: string | null }> {
  const key = `tone:${body}`;
  const cached = await db.prepare("SELECT result FROM comment_ai_cache WHERE cache_key=?").bind(key).first<{ result: string }>();
  if (cached) {
    try { return JSON.parse(cached.result); } catch {}
  }
  const result = toneCheck(body);
  const toned = result.flagged ? tonedRewrite(body) : null;
  const payload = { flagged: result.flagged, reason: result.reason, toned };
  await db.prepare("INSERT OR REPLACE INTO comment_ai_cache(cache_key,kind,result,created_at) VALUES(?,?,?,?)")
    .bind(key, "tone", JSON.stringify(payload), Math.floor(Date.now() / 1000)).run();
  return payload;
}