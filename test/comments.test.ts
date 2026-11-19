/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { aiRewriteOpenRouter } from "../src/adapters/comments_ai";
import backfill from "../migrations/0011_comments_issue_backfill.sql?raw";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), env);
}

async function signup(email: string): Promise<{ token: string; id: number }> {
  const response = await call("/v1/auth/register", {
    method: "POST",
    headers: { "CF-Connecting-IP": email },
    body: JSON.stringify({ email, password: "strong-passphrase-1" }),
  });
  expect(response.status).toBe(200);
  const { token } = await response.json() as { token: string };
  const user = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first<{ id: number }>();
  return { token, id: user!.id };
}

async function issue(): Promise<{ issueId: number; articleId: number }> {
  await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
    .bind(`https://example.com/comment-${crypto.randomUUID()}`, "Comments issue", "test", "사회", "today", 1).run();
  const article = await env.DB.prepare("SELECT id FROM articles ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(`comments-${crypto.randomUUID()}`, "Comments issue", "사회", 1, 1).run();
  const issueRow = await env.DB.prepare("SELECT id FROM issues ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueRow!.id, article!.id).run();
  return { issueId: issueRow!.id, articleId: article!.id };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(() => initializeSchema(env.DB));

describe("issue comments", () => {
  it("returns edited timestamps on root and reply list responses", async () => {
    const author = await signup("edited-root@example.org");
    const replyAuthor = await signup("edited-reply@example.org");
    const { issueId } = await issue();
    const post = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "root" }),
    });
    const root = await post.json() as { id: number };
    const replyPost = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(replyAuthor.token), body: JSON.stringify({ body: "reply", parent_id: root.id }),
    });
    const reply = await replyPost.json() as { id: number };
    await call(`/v1/comments/${root.id}`, { method: "PATCH", headers: auth(author.token), body: JSON.stringify({ body: "edited root" }) });
    await call(`/v1/comments/${reply.id}`, { method: "PATCH", headers: auth(replyAuthor.token), body: JSON.stringify({ body: "edited reply" }) });
    const roots = await call(`/v1/issues/${issueId}/comments?tone_filter=false`);
    const rootItem = (await roots.json() as { items: Array<{ id: number; edited_at: number | null; replies: Array<{ id: number; edited_at: number | null }> }> }).items[0];
    expect(rootItem.edited_at).toBeGreaterThan(0);
    expect(rootItem.replies[0].edited_at).toBeGreaterThan(0);
    const replies = await call(`/v1/comments/${root.id}/replies`);
    expect((await replies.json() as { items: Array<{ edited_at: number | null }> }).items[0].edited_at).toBeGreaterThan(0);
  });

  it("orders replies oldest-first and inlines only the first two on the root", async () => {
    const author = await signup("reply-order-root@example.org");
    const replier = await signup("reply-order-reply@example.org");
    const { issueId } = await issue();
    const root = await (await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "root" }),
    })).json() as { id: number };
    const ids: number[] = [];
    for (const text of ["first", "second", "third"]) {
      const created = await call(`/v1/issues/${issueId}/comments`, {
        method: "POST", headers: auth(replier.token), body: JSON.stringify({ body: text, parent_id: root.id }),
      });
      ids.push((await created.json() as { id: number }).id);
    }
    const full = await call(`/v1/comments/${root.id}/replies`);
    expect((await full.json() as { items: Array<{ id: number }> }).items.map(item => item.id)).toEqual(ids);
    const roots = await call(`/v1/issues/${issueId}/comments?tone_filter=false`);
    const rootItem = (await roots.json() as { items: Array<{ id: number; reply_count: number; replies: Array<{ id: number }> }> }).items
      .find(item => item.id === root.id)!;
    expect(rootItem.reply_count).toBe(3);
    expect(rootItem.replies.map(item => item.id)).toEqual(ids.slice(0, 2));
  });

  it("returns 404 for another author's edit/delete and keeps a deleted parent when replies exist", async () => {
    const author = await signup("comment-author@example.org");
    const other = await signup("comment-other@example.org");
    const { issueId } = await issue();
    const created = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "parent" }),
    });
    const parent = await created.json() as { id: number; edited_at: number | null };
    expect(created.status).toBe(201);
    expect(parent.edited_at).toBeNull();
    expect((await call(`/v1/comments/${parent.id}`, {
      method: "PATCH", headers: auth(other.token), body: JSON.stringify({ body: "not mine" }),
    })).status).toBe(404);
    const edited = await call(`/v1/comments/${parent.id}`, {
      method: "PATCH", headers: auth(author.token), body: JSON.stringify({ body: "edited by owner" }),
    });
    expect(edited.status).toBe(200);
    expect((await edited.json() as { edited_at: number | null }).edited_at).toBeGreaterThan(0);
    expect((await call(`/v1/comments/${parent.id}`, { method: "DELETE", headers: auth(other.token) })).status).toBe(404);
    expect((await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(other.token), body: JSON.stringify({ body: "reply", parent_id: parent.id }),
    })).status).toBe(201);
    expect((await call(`/v1/comments/${parent.id}`, { method: "DELETE", headers: auth(author.token) })).status).toBe(200);
    const listing = await call(`/v1/issues/${issueId}/comments`);
    const item = (await listing.json() as { items: Array<{ id: number; deleted: boolean; reply_count: number }> }).items[0];
    expect(item).toMatchObject({ id: parent.id, deleted: true, reply_count: 1 });
  });

  it("excludes comments and replies by blocked users for the viewer", async () => {
    const author = await signup("blocked-author@example.org");
    const viewer = await signup("blocked-viewer@example.org");
    const { issueId } = await issue();
    const post = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "hidden" }),
    });
    const comment = await post.json() as { id: number };
    expect((await call(`/v1/users/${author.id}/block`, { method: "POST", headers: auth(viewer.token) })).status).toBe(200);
    const response = await call(`/v1/issues/${issueId}/comments`, { headers: auth(viewer.token) });
    expect((await response.json() as { items: unknown[] }).items).toEqual([]);
    expect(comment.id).toBeGreaterThan(0);
  });

  it("lists blocks as count plus items with user_id, nickname and created_at", async () => {
    const blocker = await signup("blocks-lister@example.org");
    const first = await signup("blocked-one@example.org");
    const second = await signup("blocked-two@example.org");
    expect((await call(`/v1/users/${first.id}/block`, { method: "POST", headers: auth(blocker.token) })).status).toBe(200);
    expect((await call(`/v1/users/${second.id}/block`, { method: "POST", headers: auth(blocker.token) })).status).toBe(200);
    const response = await call("/v1/me/blocks", { headers: auth(blocker.token) });
    const body = await response.json() as { count: number; items: Array<{ user_id: number; nickname: string; created_at: number }> };
    expect(response.status).toBe(200);
    expect(body.count).toBe(2);
    expect(body.items).toHaveLength(2);
    const localparts = ["blocks-lister", "blocked-one", "blocked-two"];
    for (const item of body.items) {
      expect(item).toMatchObject({ nickname: expect.any(String), created_at: expect.any(Number) });
      expect(item.nickname.length).toBeGreaterThan(0);
      for (const localpart of localparts) expect(item.nickname).not.toContain(localpart);
    }
    const ids = body.items.map(item => item.user_id).sort((a, b) => a - b);
    expect(ids).toEqual([first.id, second.id].sort((a, b) => a - b));
  });

  it("requires authentication to list blocks", async () => {
    const response = await call("/v1/me/blocks");
    expect(response.status).toBe(401);
  });

  it("removes a block via DELETE /v1/users/:id/block and stays idempotent", async () => {
    const blocker = await signup("blocks-unlister@example.org");
    const target = await signup("blocked-unlister@example.org");
    expect((await call(`/v1/users/${target.id}/block`, { method: "POST", headers: auth(blocker.token) })).status).toBe(200);
    const listed = await call("/v1/me/blocks", { headers: auth(blocker.token) });
    expect((await listed.json() as { count: number }).count).toBe(1);
    const unblock = await call(`/v1/users/${target.id}/block`, { method: "DELETE", headers: auth(blocker.token) });
    expect(unblock.status).toBe(200);
    expect(await unblock.json()).toEqual({ unblocked: true });
    const after = await call("/v1/me/blocks", { headers: auth(blocker.token) });
    expect(await after.json()).toEqual({ count: 0, items: [] });
    const again = await call(`/v1/users/${target.id}/block`, { method: "DELETE", headers: auth(blocker.token) });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ unblocked: true });
  });

  it("does not remove another account's block when unblocking", async () => {
    const blocker = await signup("owner-block@example.org");
    const other = await signup("other-block@example.org");
    const target = await signup("shared-target@example.org");
    expect((await call(`/v1/users/${target.id}/block`, { method: "POST", headers: auth(blocker.token) })).status).toBe(200);
    expect((await call(`/v1/users/${target.id}/block`, { method: "DELETE", headers: auth(other.token) })).status).toBe(200);
    const listing = await call("/v1/me/blocks", { headers: auth(blocker.token) });
    const body = await listing.json() as { count: number; items: Array<{ user_id: number }> };
    expect(body.count).toBe(1);
    expect(body.items.map(item => item.user_id)).toContain(target.id);
  });

  it("returns profile stats without comment bodies and counts lightbulbs received", async () => {
    const author = await signup("profile-author@example.org");
    const viewer = await signup("profile-viewer@example.org");
    const { issueId, articleId } = await issue();
    const post = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "profile count" }),
    });
    const comment = await post.json() as { id: number };
    await call(`/v1/comments/${comment.id}/reactions`, { method: "POST", headers: auth(viewer.token) });
    const response = await call(`/v1/users/${author.id}/profile-stats?article_id=${articleId}`, { headers: auth(viewer.token) });
    const stats = await response.json() as Record<string, unknown>;
    expect(stats).toMatchObject({ commentCount: 1, reactionCount: 1, issueCommentCount: 1 });
    expect(stats).not.toHaveProperty("items");
    expect(JSON.stringify(stats)).not.toContain("profile count");
  });

  it("validates report reasons and optional note length", async () => {
    const author = await signup("report-author@example.org");
    const reporter = await signup("reporter@example.org");
    const { issueId } = await issue();
    const post = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "report me" }),
    });
    const comment = await post.json() as { id: number };
    expect((await call(`/v1/comments/${comment.id}/report`, {
      method: "POST", headers: auth(reporter.token), body: JSON.stringify({ reason: "invented" }),
    })).status).toBe(400);
    expect((await call(`/v1/comments/${comment.id}/report`, {
      method: "POST", headers: auth(reporter.token), body: JSON.stringify({ reason: "기타", note: "x".repeat(501) }),
    })).status).toBe(400);
    expect((await call(`/v1/comments/${comment.id}/report`, {
      method: "POST", headers: auth(reporter.token), body: JSON.stringify({ reason: "기타", note: "확인 요청" }),
    })).status).toBe(200);
  });

  it("toggles one unique lightbulb reaction per user", async () => {
    const author = await signup("reaction-author@example.org");
    const viewer = await signup("reaction-viewer@example.org");
    const { issueId } = await issue();
    const post = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "react" }),
    });
    const comment = await post.json() as { id: number };
    const path = `/v1/comments/${comment.id}/reactions`;
    expect(await (await call(path, { method: "POST", headers: auth(viewer.token) })).json()).toEqual({ reacted: true, count: 1 });
    expect(await (await call(path, { method: "POST", headers: auth(viewer.token) })).json()).toEqual({ reacted: false, count: 0 });
    const rows = await env.DB.prepare("SELECT COUNT(*) AS n FROM comment_reactions WHERE comment_id=? AND user_id=?")
      .bind(comment.id, viewer.id).first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });

  it("backfills existing article comments to the mapped issue", async () => {
    const author = await signup("backfill@example.org");
    const { issueId, articleId } = await issue();
    await env.DB.prepare("INSERT INTO comments(user_id,article_id,body,created_at) VALUES(?,?,?,?)")
      .bind(author.id, articleId, "legacy", 1).run();
    await env.DB.prepare(backfill.replace(/^--.*$/gmu, "").trim()).run();
    const row = await env.DB.prepare("SELECT issue_id FROM comments WHERE body='legacy'").first<{ issue_id: number }>();
    expect(row?.issue_id).toBe(issueId);
  });

  it("hides flagged comments and returns a toned body when the viewer enables tone filtering", async () => {
    const author = await signup("tone-author@example.org");
    const viewer = await signup("tone-viewer@example.org");
    const { issueId } = await issue();
    const post = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "바보 같은 의견" }),
    });
    expect(post.status).toBe(201);
    const hiddenResponse = await call(`/v1/issues/${issueId}/comments?tone_filter=true`, { headers: auth(viewer.token) });
    const hidden = (await hiddenResponse.json() as { items: Array<{ body: string; tone_flagged: boolean; toned_body: string }> }).items[0];
    expect(hidden).toMatchObject({ body: "", tone_flagged: true, toned_body: "어리석은 같은 의견" });
    const visibleResponse = await call(`/v1/issues/${issueId}/comments?tone_filter=false`, { headers: auth(viewer.token) });
    expect((await visibleResponse.json() as { items: Array<{ body: string }> }).items[0].body).toBe("바보 같은 의견");
  });

  it("uses rule-based rewrite fallback at the shared monthly cap without calling OpenRouter", async () => {
    const now = Math.floor(Date.now() / 1000);
    const month = new Date(now * 1000).toISOString().slice(0, 7);
    await env.DB.prepare("INSERT OR REPLACE INTO summary_budget(month,spent_micros,reserved_micros) VALUES(?,?,0)")
      .bind(month, 20_000_000).run();
    const provider = vi.spyOn(globalThis, "fetch");
    const result = await aiRewriteOpenRouter({ ...env, SUMMARY_MONTHLY_CAP_MICROS: "20000000" }, "찬성하는 사람들은 바보 같아요.");
    expect(result.fallback).toBe(true);
    expect(result.toned).toContain("어리석은");
    expect(provider).not.toHaveBeenCalled();
    provider.mockRestore();
  });
});
