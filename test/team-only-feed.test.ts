/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Env, HomeFeed } from "../src/types";
import worker from "../src/index";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

const TEAM_ONLY: Partial<Env> = { PUBLIC_TEAM_ONLY: "1" };
const teamIds: number[] = [];
const crawledIssueIds: number[] = [];
const articleIds: number[] = [];

async function call(path: string, init?: RequestInit, extra: Partial<Env> = {}): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), {
    ...env,
    PASSWORD_HASH_LIMITER: { limit: async () => ({ success: true }) },
    ...extra,
  } as Env);
}

async function insertArticle(id: number, category: string, fetchedAt: number): Promise<void> {
  articleIds.push(id);
  await env.DB.prepare(`INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at)
    VALUES(?,?,?,?,?,?,?)`)
    .bind(id, `https://example.com/team-only/${id}`, `Team-only article ${id}`, "Test", category, "2026-12-06T00:00:00Z", fetchedAt)
    .run();
}

async function insertCrawledIssue(id: number, category: string, updatedAt: number, articleId: number): Promise<void> {
  crawledIssueIds.push(id);
  await insertArticle(articleId, category, updatedAt);
  await env.DB.prepare(`INSERT INTO issue_generation_issues
    (generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model)
    VALUES('legacy',?,?,?,?,?,?,NULL,NULL)`)
    .bind(id, `team-only-${id}`, `Crawled issue ${id}`, category, updatedAt, updatedAt)
    .run();
  await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES('legacy',?,?)")
    .bind(`team-only-${id}`, articleId)
    .run();
}

async function insertTeamIssue(
  id: number,
  category: string,
  updatedAt: number,
  sources: number[],
  status: "published" | "draft" = "published",
): Promise<void> {
  teamIds.push(id);
  await env.DB.prepare(`INSERT INTO team_issues
    (id,category,title,summary,body,thought_chips_json,created_at,updated_at,status)
    VALUES(?,?,?,?,?,?,?,?,?)`)
    .bind(id, category, `Team issue ${id}`, `Team summary ${id}`, `Team body ${id}`,
      JSON.stringify({ important: ["중요"], opposing_concerns: ["우려"] }), updatedAt, updatedAt, status)
    .run();
  for (const [position, articleId] of sources.entries()) {
    await env.DB.prepare(`INSERT INTO team_issue_sources
      (issue_id,position,article_id,provider,title,published_at,url,attribution)
      VALUES(?,?,?,?,?,?,?,?)`)
      .bind(id, position, articleId, "Test", `Team source ${articleId}`, "2026-12-06T00:00:00Z",
        `https://example.com/team-only/${articleId}`, "Test")
      .run();
  }
}

beforeAll(() => initializeSchema(env.DB));
afterEach(async () => {
  for (const id of teamIds.splice(0)) {
    await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(id).run();
    await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(id).run();
  }
  for (const id of crawledIssueIds.splice(0)) {
    await env.DB.prepare("DELETE FROM issue_generation_issues WHERE generation_id='legacy' AND issue_id=?").bind(id).run();
  }
  for (const id of articleIds.splice(0)) {
    await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(id).run();
  }
});

describe("team-only public feed mode", () => {
  it("limits /v1/home and /v1/issues to published team issues while details stay reachable", async () => {
    const now = Math.floor(Date.now() / 1000);
    await insertCrawledIssue(90_001, "사회", now - 10, 91_001);
    await insertArticle(91_002, "사회", 0);
    await insertTeamIssue(90_002, "사회", now - 5, [91_002]);

    const offIssues = await (await call("/v1/issues")).json() as { items: Array<{ id: number }> };
    expect(offIssues.items.map(item => item.id)).toEqual(expect.arrayContaining([90_001, 90_002]));
    const offHome = await (await call("/v1/home")).json() as HomeFeed;
    expect(offHome.items.map(item => item.id)).toEqual(expect.arrayContaining([90_001, 90_002]));

    const onIssues = await (await call("/v1/issues", undefined, TEAM_ONLY)).json() as { items: Array<{ id: number; kind?: string }> };
    expect(onIssues.items.map(item => item.id)).toEqual([90_002]);
    expect(onIssues.items.every(item => item.kind === "team")).toBe(true);
    const onHome = await (await call("/v1/home", undefined, TEAM_ONLY)).json() as HomeFeed;
    expect(onHome.items.map(item => item.id)).toEqual([90_002]);

    // The new-issue badge counts only what the visible feed can show.
    const offBadge = await (await call(`/v1/home?since=${now - 100}`)).json() as HomeFeed;
    expect(offBadge.new_issue_count).toBe(2);
    const onBadge = await (await call(`/v1/home?since=${now - 100}`, undefined, TEAM_ONLY)).json() as HomeFeed;
    expect(onBadge.new_issue_count).toBe(1);

    // Detail routes keep resolving crawled issues and articles reached by old links.
    expect((await call("/v1/issues/90001", undefined, TEAM_ONLY)).status).toBe(200);
    expect((await call("/v1/articles/91001", undefined, TEAM_ONLY)).status).toBe(200);
  });

  it("limits /v1/articles and perspectives to sources of published team issues", async () => {
    const now = Math.floor(Date.now() / 1000);
    await insertArticle(92_001, "교육", 500);
    await insertArticle(92_002, "교육", 0);
    await insertArticle(92_003, "교육", 0);
    await insertArticle(92_004, "교육", 400);
    await insertTeamIssue(92_010, "교육", now, [92_002]);
    await insertTeamIssue(92_011, "교육", now, [92_003], "draft");

    const offList = await (await call("/v1/articles?category=%EA%B5%90%EC%9C%A1")).json() as { items: Array<{ id: number }> };
    const offIds = offList.items.map(item => item.id);
    expect(offIds).toEqual(expect.arrayContaining([92_001, 92_002, 92_004]));
    expect(offIds).not.toContain(92_003);

    const onList = await (await call("/v1/articles?category=%EA%B5%90%EC%9C%A1", undefined, TEAM_ONLY)).json() as { items: Array<{ id: number }> };
    expect(onList.items.map(item => item.id)).toEqual([92_002]);

    const offPerspectives = await (await call("/v1/articles/92001/perspectives")).json() as { items: Array<{ id: number }> };
    expect(offPerspectives.items.map(item => item.id)).toEqual(expect.arrayContaining([92_002, 92_004]));
    const onPerspectives = await (await call("/v1/articles/92001/perspectives", undefined, TEAM_ONLY)).json() as { items: Array<{ id: number }> };
    expect(onPerspectives.items.map(item => item.id)).toEqual([92_002]);
  });

  it("keeps offset pagination valid for the visible team issues", async () => {
    const now = Math.floor(Date.now() / 1000);
    for (let index = 0; index < 21; index++) {
      await insertArticle(93_100 + index, "과학·기술", 0);
      await insertTeamIssue(93_000 + index, "과학·기술", now - index, [93_100 + index]);
    }

    const firstHome = await (await call("/v1/home?offset=0", undefined, TEAM_ONLY)).json() as HomeFeed;
    expect(firstHome.items).toHaveLength(20);
    expect(firstHome.has_more).toBe(true);
    const secondHome = await (await call("/v1/home?offset=20", undefined, TEAM_ONLY)).json() as HomeFeed;
    expect(secondHome.items).toHaveLength(1);
    expect(secondHome.has_more).toBe(false);
    expect(secondHome.items[0].id).not.toBe(firstHome.items[0].id);

    const firstIssues = await (await call("/v1/issues?offset=0", undefined, TEAM_ONLY)).json() as { items: Array<{ id: number }> };
    expect(firstIssues.items).toHaveLength(21);
    const secondIssues = await (await call("/v1/issues?offset=20", undefined, TEAM_ONLY)).json() as { items: Array<{ id: number }> };
    expect(secondIssues.items).toHaveLength(1);
    const emptyPage = await (await call("/v1/issues?offset=21", undefined, TEAM_ONLY)).json() as { items: unknown[] };
    expect(emptyPage.items).toEqual([]);
  });
});
