import type { Env } from "../types";
import { displayNickname } from "./profile";

export type CommentUser = { id: number; nickname: string };
export type Comment = {
  id: number;
  issue_id: number | null;
  parent_id: number | null;
  user_id: number;
  nickname: string;
  author_id: number;
  mine: boolean;
  toned: boolean;
  deleted: boolean;
  body: string;
  toned_body: string | null;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
  reaction_count: number;
  reacted: boolean;
  reply_count: number;
  blocked: boolean;
  cluster?: string | null;
};

const MAX_BODY = 500;
const VALID_REASONS = ["욕설·비하", "혐오 표현", "인신공격·괴롭힘", "허위 정보", "스팸·광고", "개인정보 노출", "기타"];

export function validReason(reason: string): boolean {
  return VALID_REASONS.includes(reason);
}

export async function listComments(
  db: D1Database,
  issueId: number,
  viewerId: number | null,
  sort: "latest" | "reactions" | "diverse",
  groups?: { groupByComment: Map<number, string> },
  groupName?: string | null,
): Promise<Comment[]> {
  const groupIds = groupName == null ? null : Array.from(groups?.groupByComment ?? [])
    .filter(([, name]) => name === groupName).map(([id]) => id);
  if (groupIds?.length === 0) return [];
  const blockedIds = viewerId === null ? [] : await blockedBy(db, viewerId);
  const rows = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,COALESCE(c.nickname_snapshot,u.nickname) nickname,c.body,c.toned_body,c.created_at,c.edited_at,c.deleted_at,
      (SELECT COUNT(*) FROM comment_reactions r WHERE r.comment_id=c.id) reaction_count,
      EXISTS(SELECT 1 FROM comment_reactions r WHERE r.comment_id=c.id AND r.user_id=?) reacted,
      (SELECT COUNT(*) FROM comments r WHERE r.parent_id=c.id AND r.deleted_at IS NULL AND r.admin_hidden_at IS NULL) reply_count
    FROM comments c JOIN users u ON u.id=c.user_id
    WHERE (c.issue_id=? OR c.article_id IN (SELECT article_id FROM issue_generation_articles WHERE generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1) AND cluster_key=(SELECT cluster_key FROM issue_generation_issues WHERE issue_id=? AND generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1) LIMIT 1)))
    AND c.parent_id IS NULL ${groupIds ? "AND c.id IN (SELECT value FROM json_each(?)) AND c.deleted_at IS NULL" : ""}
    AND c.admin_hidden_at IS NULL`)
    .bind(viewerId ?? -1, issueId, issueId, ...(groupIds ? [JSON.stringify(groupIds)] : [])).all<any>();
  let comments = rows.results.map(row => toComment(row, viewerId, blockedIds));
  if (sort === "reactions") {
    comments.sort((a, b) => b.reaction_count - a.reaction_count || b.created_at - a.created_at);
  } else if (sort === "diverse") {
    if (groups?.groupByComment.size) {
      const { interleaveByGroup } = await import("../core/opinion-map");
      comments = interleaveByGroup(comments, groups.groupByComment).map(comment => ({ ...comment, cluster: groups.groupByComment.get(comment.id) ?? null }));
    } else comments.sort((a, b) => b.created_at - a.created_at);
  } else {
    comments.sort((a, b) => b.created_at - a.created_at);
  }
  // filter blocked users' content (hide entirely)
  if (viewerId !== null) {
    comments = comments.filter(c => !blockedIds.includes(c.user_id));
  }
  return groupIds ? comments.map(comment => ({ ...comment, cluster: groupName })) : comments;
}

export async function getReplies(db: D1Database, parentId: number, viewerId: number | null): Promise<Comment[]> {
  const blockedIds = viewerId === null ? [] : await blockedBy(db, viewerId);
  const rows = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,COALESCE(c.nickname_snapshot,u.nickname) nickname,c.body,c.toned_body,c.created_at,c.edited_at,c.deleted_at,
      (SELECT COUNT(*) FROM comment_reactions r WHERE r.comment_id=c.id) reaction_count,
      EXISTS(SELECT 1 FROM comment_reactions r WHERE r.comment_id=c.id AND r.user_id=?) reacted,
      0 reply_count
    FROM comments c JOIN users u ON u.id=c.user_id
    WHERE c.parent_id=? AND c.admin_hidden_at IS NULL
    ORDER BY c.created_at ASC, c.id ASC`).bind(viewerId ?? -1, parentId).all<any>();
  // Oldest-first is the MVP reply order (5-6): the inline view takes the first two.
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
    nickname: displayNickname(row.nickname),
    author_id: row.user_id,
    mine: viewerId === row.user_id,
    toned: Boolean(row.toned_body),
    deleted,
    body: deleted ? "" : row.body,
    toned_body: row.toned_body,
    created_at: row.created_at,
    edited_at: row.edited_at ?? null,
    deleted_at: row.deleted_at,
    reaction_count: row.reaction_count ?? 0,
    reacted: Boolean(row.reacted),
    reply_count: row.reply_count ?? 0,
    blocked,
  };
}

async function blockedBy(db: D1Database, userId: number): Promise<number[]> {
  const r = await db.prepare("SELECT blocked_id FROM user_blocks WHERE blocker_id=?").bind(userId).all<{ blocked_id: number }>();
  return r.results.map(x => x.blocked_id);
}

/** Demo anti-spam: at most five comments per user in the last minute. */
export async function commentsInLastMinute(db: D1Database, userId: number, now = Math.floor(Date.now() / 1000)): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE user_id=? AND created_at>?")
    .bind(userId, now - 60).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function createComment(
  db: D1Database,
  userId: number,
  issueId: number,
  parentId: number | null,
  body: string,
  articleId: number,
  draft: { fromDraft?: boolean; draftEdited?: boolean } = {},
): Promise<Comment> {
  const now = Math.floor(Date.now() / 1000);
  if (parentId !== null) {
    const parent = await db.prepare("SELECT issue_id,parent_id FROM comments WHERE id=?").bind(parentId).first<{ issue_id: number | null; parent_id: number | null }>();
    if (!parent || parent.issue_id !== issueId || parent.parent_id !== null) throw new Error("invalid_parent");
  }
  await db.prepare(`INSERT INTO comments(user_id,article_id,issue_id,parent_id,body,created_at,nickname_snapshot,from_draft,draft_edited)
    VALUES(?,?,?,?,?,?,(SELECT nickname FROM users WHERE id=?),?,?)`)
    .bind(userId, articleId, issueId, parentId, body, now, userId, draft.fromDraft ? 1 : 0, draft.draftEdited ? 1 : 0).run();
  const row = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,COALESCE(c.nickname_snapshot,u.nickname) nickname,c.body,c.toned_body,c.created_at,c.edited_at,c.deleted_at FROM comments c JOIN users u ON u.id=c.user_id WHERE c.user_id=? AND c.created_at=? ORDER BY c.id DESC LIMIT 1`)
    .bind(userId, now).first<any>();
  return toComment({ ...row, reaction_count: 0, reply_count: 0 }, userId, []);
}

export async function editComment(db: D1Database, userId: number, commentId: number, body: string): Promise<Comment | null> {
  const existing = await db.prepare("SELECT user_id FROM comments WHERE id=? AND deleted_at IS NULL").bind(commentId).first<{ user_id: number }>();
  if (!existing || existing.user_id !== userId) return null;
  const editedAt = Math.floor(Date.now() / 1000);
  await db.prepare("UPDATE comments SET body=?, toned_body=NULL, edited_at=? WHERE id=?").bind(body, editedAt, commentId).run();
  const row = await db.prepare(`SELECT c.id,c.issue_id,c.parent_id,c.user_id,COALESCE(c.nickname_snapshot,u.nickname) nickname,c.body,c.toned_body,c.created_at,c.edited_at,c.deleted_at FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=?`).bind(commentId).first<any>();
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
  if (userId === targetId) return;
  const target = await db.prepare("SELECT 1 FROM users WHERE id=?").bind(targetId).first();
  if (!target) throw new Error("user_not_found");
  await db.prepare("INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)")
    .bind(userId, targetId, Math.floor(Date.now() / 1000)).run();
}

export type BlockItem = { user_id: number; nickname: string; created_at: number };

export async function listBlocks(db: D1Database, userId: number): Promise<BlockItem[]> {
  // The block list shows each blocked account's public nickname, which is
  // decoupled from the email and defaults to the neutral value, so no path here
  // can fall back to the account email or a shared placeholder.
  const rows = await db.prepare(`SELECT block.blocked_id, block.created_at, u.nickname
    FROM user_blocks block JOIN users u ON u.id=block.blocked_id
    WHERE block.blocker_id=? ORDER BY block.created_at DESC, block.blocked_id DESC`)
    .bind(userId).all<{ blocked_id: number; created_at: number; nickname: string | null }>();
  return rows.results.map(row => ({ user_id: row.blocked_id, nickname: displayNickname(row.nickname), created_at: row.created_at }));
}

// Idempotent unblock: removes the given user from the caller's block list when present.
export async function unblockUser(db: D1Database, userId: number, targetId: number): Promise<void> {
  if (userId === targetId) return;
  await db.prepare("DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?").bind(userId, targetId).run();
}

export async function profileStats(db: D1Database, userId: number, issueId: number): Promise<{ nickname: string; commentCount: number; reactionCount: number; issueCommentCount: number; lastActive: number }> {
  const user = await db.prepare("SELECT nickname,created_at FROM users WHERE id=?").bind(userId).first<{ nickname: string | null; created_at: number }>();
  const commentCount = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE user_id=? AND deleted_at IS NULL AND admin_hidden_at IS NULL").bind(userId).first<{ n: number }>();
  const reactionCount = await db.prepare("SELECT COUNT(*) AS n FROM comment_reactions r JOIN comments c ON c.id=r.comment_id WHERE c.user_id=? AND c.admin_hidden_at IS NULL").bind(userId).first<{ n: number }>();
  const issueCommentCount = await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE user_id=? AND issue_id=? AND deleted_at IS NULL AND admin_hidden_at IS NULL").bind(userId, issueId).first<{ n: number }>();
  const last = await db.prepare("SELECT created_at FROM comments WHERE user_id=? ORDER BY created_at DESC LIMIT 1").bind(userId).first<{ created_at: number }>();
  return {
    nickname: displayNickname(user?.nickname),
    commentCount: commentCount?.n ?? 0,
    reactionCount: reactionCount?.n ?? 0,
    issueCommentCount: issueCommentCount?.n ?? 0,
    lastActive: last?.created_at ?? (user?.created_at ?? 0),
  };
}
