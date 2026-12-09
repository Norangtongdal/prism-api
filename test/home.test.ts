/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env, HomeFeed } from "../src/types";
import worker from "../src/index";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

async function call(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), {
    ...env,
    PASSWORD_HASH_LIMITER: { limit: async () => ({ success: true }) },
  });
}

async function signup(email: string): Promise<string> {
  const response = await call("/v1/auth/register", {
    method: "POST",
    headers: { "CF-Connecting-IP": email },
    body: JSON.stringify({ email, password: "strong-passphrase-1" }),
  });
  expect(response.status).toBe(200);
  return (await response.json() as { token: string }).token;
}

async function insertIssues(startId: number, categories: string[], updatedAt: number): Promise<number[]> {
  const ids = categories.map((_, index) => startId + index);
  const articles = ids.map((id, index) => env.DB.prepare(`INSERT INTO articles
    (id,url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?,?)`)
    .bind(id, `https://example.com/home-test/${id}`, `Home test issue ${id}`, "Test", categories[index], "2026-10-27T10:00:00Z", updatedAt));
  for (let offset = 0; offset < articles.length; offset += 80) await env.DB.batch(articles.slice(offset, offset + 80));
  const issues = ids.map((id, index) => env.DB.prepare(`INSERT INTO issue_generation_issues
    (generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model)
    VALUES('legacy',?,?,?,?,?,?,NULL,NULL)`).bind(id, `home-test-${id}`, `Home test issue ${id}`, categories[index], updatedAt, updatedAt));
  for (let offset = 0; offset < issues.length; offset += 80) await env.DB.batch(issues.slice(offset, offset + 80));
  const links = ids.map(id => env.DB.prepare(`INSERT INTO issue_generation_articles
    (generation_id,cluster_key,article_id) VALUES('legacy',?,?)`).bind(`home-test-${id}`, id));
  for (let offset = 0; offset < links.length; offset += 80) await env.DB.batch(links.slice(offset, offset + 80));
  return ids;
}

async function cleanupIssues(ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const first = Math.min(...ids);
  const last = Math.max(...ids);
  await env.DB.prepare(`DELETE FROM comments WHERE article_id BETWEEN ? AND ?`).bind(first, last).run();
  await env.DB.prepare(`DELETE FROM issue_generation_issues WHERE generation_id='legacy' AND issue_id BETWEEN ? AND ?`).bind(first, last).run();
  await env.DB.prepare("DELETE FROM articles WHERE id BETWEEN ? AND ?").bind(first, last).run();
}

beforeAll(() => initializeSchema(env.DB));

describe("Home feed and account cursor", () => {
  it("shows only the active categories (사회·과학·기술·교육) in the feed", async () => {
    const now = Math.floor(Date.now() / 1000);
    const ids = await insertIssues(80_000, ["정치", "사회", "경제", "교육"], now + 50);
    try {
      const feed = await (await call("/v1/home")).json() as HomeFeed;
      const mine = feed.items.filter(issue => ids.includes(issue.id));
      expect(mine.map(issue => issue.category).sort()).toEqual(["교육", "사회"]);
      const filtered = await (await call("/v1/home?category=%EC%A0%95%EC%B9%98")).json() as HomeFeed;
      expect(filtered.items.filter(issue => ids.includes(issue.id))).toEqual([]);
      // The new-issue badge counts only what the feed can show.
      const { countNewIssues } = await import("../src/adapters/home");
      expect(await countNewIssues(env.DB, now + 49)).toBe(2);
    } finally {
      await cleanupIssues(ids);
    }
  });

  it("counts every updated issue independently of page size and category filter", async () => {
    const now = Math.floor(Date.now() / 1000);
    const categories = Array.from({ length: 155 }, (_, index) => index < 151 ? "과학·기술" : "교육");
    const ids = await insertIssues(20_000, categories, now - 5);
    try {
      const feed = await call(`/v1/home?category=%EA%B5%90%EC%9C%A1&since=${now - 30}`);
      expect(feed.status).toBe(200);
      const result = await feed.json() as HomeFeed;
      expect(result.items).toHaveLength(4);
      expect(result.new_issue_count).toBe(155);
      expect(result.has_more).toBe(false);
      expect(result.last_home_view_at).toBe(now - 30);
      expect(result.items.every(issue => issue.category === "교육")).toBe(true);
      expect(JSON.stringify(result)).not.toContain("body");
    } finally {
      await cleanupIssues(ids);
    }
  });

  it("returns a paginated Home feed while counting more than the former 150-issue cap", async () => {
    const now = Math.floor(Date.now() / 1000);
    const ids = await insertIssues(30_000, Array.from({ length: 155 }, () => "과학·기술"), now - 10);
    try {
      const first = await call(`/v1/home?since=${now - 60}`);
      expect(first.status).toBe(200);
      const page = await first.json() as HomeFeed;
      expect(page.items).toHaveLength(20);
      expect(page.new_issue_count).toBe(155);
      expect(page.has_more).toBe(true);

      const second = await call(`/v1/home?since=${now - 60}&offset=20`);
      const nextPage = await second.json() as HomeFeed;
      expect(nextPage.items).toHaveLength(20);
      expect(nextPage.new_issue_count).toBe(155);
      expect(nextPage.items[0].id).not.toBe(page.items[0].id);
    } finally {
      await cleanupIssues(ids);
    }
  });

  it("updates only the authenticated owner's cursor after a successful feed snapshot", async () => {
    const tokenA = await signup("home-owner-a@example.org");
    const tokenB = await signup("home-owner-b@example.org");
    const now = Math.floor(Date.now() / 1000);
    const ids = await insertIssues(40_000, ["교육"], now - 2);
    try {
      const first = await call("/v1/home", { headers: { Authorization: `Bearer ${tokenA}` } });
      expect(first.status).toBe(200);
      const payload = await first.json() as HomeFeed;
      expect(payload.last_home_view_at).toBeNull();
      expect(payload.new_issue_count).toBe(0);

      const marked = await call("/v1/me/home-view", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
        body: JSON.stringify({ snapshot_at: payload.snapshot_at }),
      });
      expect(marked.status).toBe(200);
      expect(await marked.json()).toEqual({ last_home_view_at: payload.snapshot_at });

      const afterA = await call("/v1/home", { headers: { Authorization: `Bearer ${tokenA}` } });
      expect((await afterA.json() as HomeFeed).new_issue_count).toBe(0);
      const afterB = await call("/v1/home", { headers: { Authorization: `Bearer ${tokenB}` } });
      const accountB = await afterB.json() as HomeFeed;
      expect(accountB.last_home_view_at).toBeNull();
      expect(accountB.new_issue_count).toBe(0);

      const newId = 40_001;
      const laterIds = await insertIssues(newId, ["교육"], payload.snapshot_at + 1);
      try {
        const nextA = await call("/v1/home", { headers: { Authorization: `Bearer ${tokenA}` } });
        expect((await nextA.json() as HomeFeed).new_issue_count).toBe(1);
      } finally {
        await cleanupIssues(laterIds);
      }
    } finally {
      await cleanupIssues(ids);
    }
  });

  it("sorts matching interests first and gives no reason to unmatched issues", async () => {
    const token = await signup("home-recommendation@example.org");
    const user = await env.DB.prepare("SELECT id FROM users WHERE email=?")
      .bind("home-recommendation@example.org").first<{ id: number }>();
    const interest = await call("/v1/me/interests", {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: ["사회"] }),
    });
    expect(interest.status).toBe(200);
    const now = Math.floor(Date.now() / 1000);
    const ids = await insertIssues(50_000, ["과학·기술", "사회"], now - 10);
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO comments(user_id,article_id,body,created_at) VALUES(?,?,?,?)")
          .bind(user!.id, ids[1], "첫 댓글", now),
        env.DB.prepare("INSERT INTO comments(user_id,article_id,body,created_at) VALUES(?,?,?,?)")
          .bind(user!.id, ids[1], "둘째 댓글", now),
      ]);
      await env.DB.prepare("UPDATE issue_generation_issues SET updated_at=? WHERE generation_id='legacy' AND issue_id=?")
        .bind(now - 1, ids[0]).run();
      const response = await call("/v1/home?sort=recommended", { headers: { Authorization: `Bearer ${token}` } });
      const feed = await response.json() as HomeFeed;
      expect(feed.items.map(issue => issue.category)).toEqual(["사회", "과학·기술"]);
      expect(feed.items[0].recommendation_interest).toBe("사회");
      expect(feed.items[1].recommendation_interest).toBeNull();
      expect(feed.items[0].comment_count).toBe(2);
      expect(feed.interests).toEqual(["사회"]);

      const newest = await call("/v1/home?sort=newest", { headers: { Authorization: `Bearer ${token}` } });
      const newestFeed = await newest.json() as HomeFeed;
      expect(newestFeed.items[0].id).toBe(50_000);
      expect(newestFeed.items[0].recommendation_interest).toBeNull();
      expect(newestFeed.items[1].recommendation_interest).toBe("사회");
    } finally {
      await cleanupIssues(ids);
    }
  });

  it("rejects invalid authorization and protects cursor writes", async () => {
    expect((await call("/v1/home", { headers: { Authorization: "Bearer invalid" } })).status).toBe(401);
    expect((await call("/v1/me/home-view", { method: "POST", body: JSON.stringify({ snapshot_at: 1 }) })).status).toBe(401);
    const token = await signup("home-invalid-snapshot@example.org");
    const future = await call("/v1/me/home-view", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ snapshot_at: Math.floor(Date.now() / 1000) + 100 }),
    });
    expect(future.status).toBe(400);
  });
});
