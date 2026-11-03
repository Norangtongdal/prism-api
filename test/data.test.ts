/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import categoryMigration from "../migrations/0008_figma_categories.sql?raw";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

type HashLimiter = Env["PASSWORD_HASH_LIMITER"];
function allowHashes(): HashLimiter {
  return { limit: vi.fn(async () => ({ success: true })) } as unknown as HashLimiter;
}

async function call(path: string, init?: RequestInit): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), {
    ...env,
    PASSWORD_HASH_LIMITER: allowHashes(),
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

async function seedArticle(key: string): Promise<number> {
  const url = `https://news.naver.com/${key}`;
  await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
    .bind(url, key, "naver", "과학·기술", "today", 1).run();
  const row = await env.DB.prepare("SELECT id FROM articles WHERE url=?").bind(url).first<{ id: number }>();
  return row!.id;
}

beforeAll(() => initializeSchema(env.DB));

describe("Prism Worker data contracts", () => {
  it("replaces interests atomically and preserves the old set after failure", async () => {
    const token = await signup("interest-atomic@example.org");
    const headers = { Authorization: `Bearer ${token}` };
    await call("/v1/me/interests", { method: "PUT", headers, body: JSON.stringify({ items: ["문화"] }) });
    await env.DB.exec("CREATE TRIGGER fail_interest_insert BEFORE INSERT ON interests WHEN NEW.category='경제' BEGIN SELECT RAISE(ABORT,'test_failure'); END;");
    const failed = await call("/v1/me/interests", {
      method: "PUT",
      headers,
      body: JSON.stringify({ items: ["정치", "경제"] }),
    });
    expect(failed.status).toBe(500);
    await env.DB.exec("DROP TRIGGER fail_interest_insert;");
    const existing = await call("/v1/me/interests", { headers });
    expect(await existing.json()).toEqual({ items: ["문화"] });
  });

  it("deduplicates interests and supports saved articles, thoughts and comments", async () => {
    const token = await signup("data-contract@example.org");
    const headers = { Authorization: `Bearer ${token}` };
    const articleId = await seedArticle("data-contract");
    await seedArticle("data-contract-related");
    const interests = await call("/v1/me/interests", {
      method: "PUT",
      headers,
      body: JSON.stringify({ items: ["과학·기술", "과학·기술"] }),
    });
    expect(await interests.json()).toEqual({ items: ["과학·기술"] });
    expect((await call(`/v1/me/saved/${articleId}`, { method: "POST", headers })).status).toBe(200);
    expect((await (await call("/v1/me/saved", { headers })).json() as { items: unknown[] }).items).toHaveLength(1);
    expect((await call(`/v1/articles/${articleId}/comments`, {
      method: "POST", headers, body: JSON.stringify({ body: "comment" }),
    })).status).toBe(200);
    expect((await call("/v1/me/thoughts", {
      method: "POST", headers, body: JSON.stringify({ body: "thought", article_id: articleId }),
    })).status).toBe(200);
    expect((await call(`/v1/me/saved/${articleId}`, { method: "DELETE", headers })).status).toBe(200);
    expect((await call(`/v1/articles/${articleId}/perspectives`)).status).toBe(200);
  });

  it("never exposes stored article bodies in public list, detail, or perspectives responses", async () => {
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("https://v.daum.net/v/public-body-check", "public body guard", "Daum · 연합뉴스", "정치", "2026-10-27T00:02:04+09:00", 9_999_999_999, "private research body", 9_999_999_999).run();
    const row = await env.DB.prepare("SELECT id FROM articles WHERE url=?")
      .bind("https://v.daum.net/v/public-body-check").first<{ id: number }>();
    const responses = await Promise.all([
      call("/v1/articles?category=%EC%A0%95%EC%B9%98"),
      call(`/v1/articles/${row!.id}`),
      call(`/v1/articles/${row!.id}/perspectives`),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(JSON.stringify(payload)).not.toContain("private research body");
      const items = "items" in (payload as object) ? (payload as { items: Array<Record<string, unknown>> }).items : [payload as Record<string, unknown>];
      for (const item of items) expect(item).not.toHaveProperty("body");
    }
  });

  it("keeps feed pages at 20 and enforces offset and query bounds", async () => {
    const inserts = Array.from({ length: 21 }, (_, index) => env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
      .bind(`https://news.naver.com/page-${index}`, `Page ${index}`, "naver", "과학·기술", "today", index));
    await env.DB.batch(inserts);
    const page = await call("/v1/articles");
    expect((await page.json() as { items: unknown[] }).items).toHaveLength(20);
    expect((await call("/v1/articles?offset=-1")).status).toBe(400);
    expect((await call("/v1/articles?offset=10000")).status).toBe(200);
    expect((await call("/v1/articles?offset=10001")).status).toBe(400);
    expect((await call(`/v1/articles?q=${"q".repeat(80)}`)).status).toBe(200);
    expect((await call(`/v1/articles?q=${"q".repeat(81)}`)).status).toBe(400);
  });

  it("returns only the latest 100 comments and thoughts", async () => {
    const email = "records-cap@example.org";
    const token = await signup(email);
    const user = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first<{ id: number }>();
    const articleId = await seedArticle("records-cap");
    await env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<101)
      INSERT INTO comments(user_id,article_id,body,created_at) SELECT ?,?, 'comment-'||n,n FROM seq`)
      .bind(user!.id, articleId).run();
    await env.DB.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<101)
      INSERT INTO thoughts(user_id,article_id,body,created_at) SELECT ?,?, 'thought-'||n,n FROM seq`)
      .bind(user!.id, articleId).run();
    const headers = { Authorization: `Bearer ${token}` };
    const comments = await call(`/v1/articles/${articleId}/comments`, { headers });
    const thoughts = await call("/v1/me/thoughts", { headers });
    const commentItems = (await comments.json() as { items: Array<{ body: string }> }).items;
    const thoughtItems = (await thoughts.json() as { items: Array<{ body: string }> }).items;
    expect(commentItems).toHaveLength(100);
    expect(commentItems[0].body).toBe("comment-101");
    expect(thoughtItems).toHaveLength(100);
    expect(thoughtItems[0].body).toBe("thought-101");
  });

  it("enforces D1 foreign keys", async () => {
    await expect(env.DB.prepare("INSERT INTO saved(user_id,article_id) VALUES(99999,99999)").run()).rejects.toThrow();
  });

  it("migrates legacy categories to the final Figma contract and removes retired values", async () => {
    await env.DB.prepare("INSERT INTO users(email,password_hash,created_at) VALUES(?,?,?)")
      .bind("category-migration@example.org", "x", 1).run();
    const user = (await env.DB.prepare("SELECT id FROM users WHERE email=?")
      .bind("category-migration@example.org").first<{ id: number }>())!;
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
      .bind("https://news.naver.com/category-migration", "migration", "naver", "IT과학", "today", 1).run();
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
      .bind("https://news.daum.net/category-life", "retired-life", "Daum", "생활", "today", 1).run();
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
      .bind("https://news.daum.net/category-sports", "retired-sports", "Daum", "스포츠", "today", 1).run();
    await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
      .bind("legacy-tech-issue", "legacy-tech", "IT과학", 1, 1).run();
    await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
      .bind("retired-life-issue", "retired-life", "생활", 1, 1).run();
    await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
      .bind("retired-sports-issue", "retired-sports", "스포츠", 1, 1).run();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO interests(user_id,category) VALUES(?,?)").bind(user.id, "IT과학"),
      env.DB.prepare("INSERT INTO interests(user_id,category) VALUES(?,?)").bind(user.id, "과학·기술"),
      env.DB.prepare("INSERT INTO interests(user_id,category) VALUES(?,?)").bind(user.id, "생활"),
      env.DB.prepare("INSERT INTO interests(user_id,category) VALUES(?,?)").bind(user.id, "스포츠"),
    ]);

    await env.DB.batch(categoryMigration.split(";").map(sql => sql.trim()).filter(Boolean)
      .map(sql => env.DB.prepare(sql)));

    const article = await env.DB.prepare("SELECT category FROM articles WHERE url=?")
      .bind("https://news.naver.com/category-migration").first<{ category: string }>();
    const interests = await env.DB.prepare("SELECT category FROM interests WHERE user_id=? ORDER BY category")
      .bind(user.id).all<{ category: string }>();
    const issue = await env.DB.prepare("SELECT category FROM issues WHERE cluster_key=?")
      .bind("legacy-tech-issue").first<{ category: string }>();
    expect(article?.category).toBe("과학·기술");
    expect(issue?.category).toBe("과학·기술");
    expect(interests.results).toEqual([{ category: "과학·기술" }]);
    const retiredArticles = await env.DB.prepare("SELECT id FROM articles WHERE category IN ('생활', '스포츠')").all();
    const retiredIssues = await env.DB.prepare("SELECT id FROM issues WHERE category IN ('생활', '스포츠')").all();
    expect(retiredArticles.results).toHaveLength(0);
    expect(retiredIssues.results).toHaveLength(0);
  });

  it("fails the retired-article migration atomically when user data references the article", async () => {
    await signup("category-reference@example.org");
    const user = (await env.DB.prepare("SELECT id FROM users WHERE email=?")
      .bind("category-reference@example.org").first<{ id: number }>())!;
    const url = "https://news.daum.net/category-life-referenced";
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
      .bind(url, "referenced-retired-category", "Daum", "생활", "today", 1).run();
    const article = (await env.DB.prepare("SELECT id FROM articles WHERE url=?").bind(url).first<{ id: number }>())!;
    await env.DB.prepare("INSERT INTO comments(user_id,article_id,body,created_at) VALUES(?,?,?,?)")
      .bind(user.id, article.id, "keep this user comment", 1).run();
    await env.DB.prepare("INSERT INTO interests(user_id,category) VALUES(?,?)").bind(user.id, "IT과학").run();

    const migration = categoryMigration.split(";").map(sql => sql.trim()).filter(Boolean)
      .map(sql => env.DB.prepare(sql));
    await expect(env.DB.batch(migration)).rejects.toThrow();

    const storedArticle = await env.DB.prepare("SELECT category FROM articles WHERE id=?")
      .bind(article.id).first<{ category: string }>();
    const interests = await env.DB.prepare("SELECT category FROM interests WHERE user_id=? ORDER BY category")
      .bind(user.id).all<{ category: string }>();
    const comments = await env.DB.prepare("SELECT body FROM comments WHERE article_id=?")
      .bind(article.id).all<{ body: string }>();
    expect(storedArticle?.category).toBe("생활");
    expect(interests.results).toEqual([{ category: "IT과학" }]);
    expect(comments.results).toEqual([{ body: "keep this user comment" }]);
  });
});
