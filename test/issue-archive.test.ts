/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Env, HomeFeed } from "../src/types";
import worker from "../src/index";
import { assignIssueIds } from "../src/core/issue-identities";
import { backfillIssueArchive } from "../src/adapters/backfill";
import { rebuildIssueClusters } from "../src/adapters/issues";
import { ISSUES_PAGE_LIMIT } from "../src/adapters/issues";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

const CLIMATE_TITLE = "정부 새 기후 정책 발표";
const CLIMATE_BODY = "정부가 새 기후 정책을 발표했다. 기후 변화 대응과 탄소 배출 감축이 핵심이다.";
const BUDGET_TITLE = "국회 예산안 심사 일정 합의";
const BUDGET_BODY = "여야가 내년도 예산안 심사 일정을 합의하고 상임위 일정을 조정했다.";
const LIMIT_TITLE = "지자체 주말 통행 제한 검토";
const LIMIT_BODY = "지자체가 대기질 개선을 위해 주말 도심 차량 통행 제한을 검토 중이다.";

function iso(epoch: number): string {
  return new Date(epoch * 1000).toISOString();
}

async function insertArticles(rows: Array<{ id: number; category: string; title: string; body: string; published: number }>): Promise<void> {
  await env.DB.batch(rows.map(row => env.DB.prepare(`INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body,body_fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?)`)
    .bind(row.id, `https://v.daum.net/v/${row.id}`, row.title, "Daum · 연합뉴스", row.category, iso(row.published), row.published, row.body, row.published)));
}

function climate(id: number, published: number) {
  return { id, category: "과학·기술", title: CLIMATE_TITLE, body: CLIMATE_BODY, published };
}
function budget(id: number, published: number) {
  return { id, category: "사회", title: BUDGET_TITLE, body: BUDGET_BODY, published };
}
function limit(id: number, published: number) {
  return { id, category: "교육", title: LIMIT_TITLE, body: LIMIT_BODY, published };
}

async function cleanRange(start: number, end: number): Promise<void> {
  await env.DB.prepare("DELETE FROM archived_issues WHERE issue_id BETWEEN ? AND ?").bind(start, end).run();
  await env.DB.prepare("DELETE FROM issue_generation_issues WHERE issue_id BETWEEN ? AND ?").bind(start, end).run();
  await env.DB.prepare("DELETE FROM articles WHERE id BETWEEN ? AND ?").bind(start, end).run();
}

async function cachedBriefing(): Promise<string> {
  return JSON.stringify({ body: ["기존 출처에 기반한 요약입니다."], unconfirmed: ["예외 범위는 미확인이다."], perspectives: [], related: [] });
}

type IssuePayload = { items: Array<{ id: number; title: string; category: string; summary: string | null; briefing: { body: string[]; unconfirmed: string[] } | null; articles: Array<{ id: number }> }> };

function mine(items: Array<{ id: number }>): Array<{ id: number }> {
  return items.filter(item => (item.id >= 60000 && item.id < 70000) || (item.id >= 70000 && item.id < 80000)
    || (item.id >= 80000 && item.id < 90000) || (item.id >= 85000 && item.id < 86000));
}

beforeAll(() => initializeSchema(env.DB));

afterAll(async () => {
  await cleanRange(60000, 69999);
  await cleanRange(70000, 79999);
});

describe("issue archive persistence", () => {
  const now = Math.floor(Date.now() / 1000);
  const base = now - 3 * 86400;
  const retireAt = base + 3600 + 48 * 3600;

  it("retires the dropped generation into the archive and serves it from every pool", async () => {
    await cleanRange(60000, 69999);
    await insertArticles([climate(60001, base), climate(60002, base + 60)]);
    await rebuildIssueClusters(env.DB, base);
    const generation = await env.DB.prepare("SELECT generation_id FROM issue_generation_state WHERE singleton=1")
      .first<{ generation_id: string }>();
    const cached = await cachedBriefing();
    await env.DB.prepare("UPDATE issue_generation_issues SET summary=?,summary_model=?,briefing_data=? WHERE generation_id=? AND issue_id=?")
      .bind("보존된 브리핑 요약", "test/model", cached, generation!.generation_id, 60001).run();

    await insertArticles([budget(60011, base + 3600), budget(60012, base + 3660)]);
    await rebuildIssueClusters(env.DB, retireAt);

    const archived = await env.DB.prepare("SELECT * FROM archived_issues WHERE issue_id=60001").first<{ cluster_key: string; title: string; category: string; created_at: number; updated_at: number; summary: string | null; summary_model: string | null; briefing_data: string | null }>();
    expect(archived).toMatchObject({ cluster_key: "60001", title: CLIMATE_TITLE, category: "과학·기술", created_at: base, updated_at: base, summary: "보존된 브리핑 요약", summary_model: "test/model", briefing_data: cached });
    const archivedLinks = await env.DB.prepare("SELECT article_id FROM archived_issue_articles WHERE issue_id=60001 ORDER BY article_id").all<{ article_id: number }>();
    expect(archivedLinks.results.map(link => link.article_id)).toEqual([60001, 60002]);

    const list = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const payload = await list.json() as IssuePayload;
    const mineList = mine(payload.items) as IssuePayload["items"];
    expect(mineList.map(item => item.id)).toEqual([60011, 60001]);
    expect(mineList[1].summary).toBe("보존된 브리핑 요약");
    expect(mineList[1].articles.map(article => article.id)).toEqual([60001, 60002]);
    expect(JSON.stringify(payload)).not.toContain(CLIMATE_BODY);

    const detail = await worker.fetch!(new Request("https://example.com/v1/issues/60001"), env);
    expect(detail.status).toBe(200);
    const issue = await detail.json() as IssuePayload["items"][number];
    expect(issue).toMatchObject({ id: 60001, title: CLIMATE_TITLE, summary: "보존된 브리핑 요약" });
    expect(issue.briefing?.body).toEqual(["기존 출처에 기반한 요약입니다."]);
    expect(issue.briefing?.unconfirmed).toEqual(["예외 범위는 미확인이다."]);
    expect(issue.articles.map(article => article.id)).toEqual([60001, 60002]);
    expect(issue.articles.every(article => !Object.hasOwn(article, "body"))).toBe(true);
    expect((await worker.fetch!(new Request("https://example.com/v1/issues/999999"), env)).status).toBe(404);
    expect((await worker.fetch!(new Request("https://example.com/v1/issues/60001", { method: "POST" }), env)).status).toBe(404);

    const feed = await worker.fetch!(new Request(`https://example.com/v1/home?since=${base - 60}`), env);
    const home = await feed.json() as HomeFeed;
    const mineHome = mine(home.items) as HomeFeed["items"];
    expect(mineHome.map(item => item.id)).toEqual([60011, 60001]);
    expect(home.new_issue_count).toBe(2);
  });

  it("returns a re-formed cluster key to the same issue id and carries the cached summary", async () => {
    await rebuildIssueClusters(env.DB, base + 3600);
    const resurrected = await env.DB.prepare("SELECT issue_id FROM archived_issues WHERE issue_id IN (60001,60011)").all<{ issue_id: number }>();
    expect(resurrected.results).toEqual([]);
    const live = await env.DB.prepare(`SELECT summary,summary_model,briefing_data FROM issue_generation_issues
      WHERE generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1) AND issue_id=60001`)
      .first<{ summary: string | null; summary_model: string | null; briefing_data: string | null }>();
    expect(live).toMatchObject({ summary: "보존된 브리핑 요약", summary_model: "test/model" });
    expect(JSON.parse(live!.briefing_data!)).toMatchObject({ body: ["기존 출처에 기반한 요약입니다."] });

    const detail = await worker.fetch!(new Request("https://example.com/v1/issues/60001"), env);
    const issue = await detail.json() as IssuePayload["items"][number];
    expect(issue.articles.map(article => article.id)).toEqual([60001, 60002]);
    expect((await worker.fetch!(new Request("https://example.com/v1/issues/60011"), env)).status).toBe(200);
  });

  it("pages the mixed pool by issue without splitting one and caps each page at 150", async () => {
    expect(ISSUES_PAGE_LIMIT).toBe(150);
    await insertArticles([limit(60021, base + 7200), limit(60022, base + 7260)]);
    await rebuildIssueClusters(env.DB, base + 7200);
    // 48 hours later the climate and budget stories age out; only the limit
    // story stays live, so both older issues retire into the archive pool.
    await rebuildIssueClusters(env.DB, base + 7200 + 48 * 3600);

    const list = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const payload = await list.json() as IssuePayload;
    const mineList = mine(payload.items) as IssuePayload["items"];
    expect(mineList.map(item => item.id)).toEqual([60021, 60011, 60001]);
    expect(mineList[2].articles.map(article => article.id)).toEqual([60001, 60002]);

    const secondPage = await (await worker.fetch!(new Request("https://example.com/v1/issues?offset=2"), env)).json() as IssuePayload;
    expect(mine(secondPage.items).map(item => item.id)).toEqual([60001]);
    const thirdPage = await (await worker.fetch!(new Request("https://example.com/v1/issues?offset=3"), env)).json() as IssuePayload;
    expect(mine(thirdPage.items)).toEqual([]);
    expect((await worker.fetch!(new Request("https://example.com/v1/issues?offset=10001"), env)).status).toBe(400);
    expect((await worker.fetch!(new Request("https://example.com/v1/issues?offset=-1"), env)).status).toBe(400);

    const filtered = await worker.fetch!(new Request(`https://example.com/v1/home?since=${base - 60}&category=%EA%B5%90%EC%9C%A1`), env);
    const home = await filtered.json() as HomeFeed;
    expect(mine(home.items).map(item => item.id)).toEqual([60021]);
    // All three pool issues were refreshed after `base-60`, archived ones included.
    expect(home.new_issue_count).toBe(3);
    const staleBadge = await worker.fetch!(new Request(`https://example.com/v1/home?since=${base + 100000}`), env);
    expect((await staleBadge.json() as HomeFeed).new_issue_count).toBe(1);
  });
});

describe("archive backfill from stored bodies", () => {
  const now = Math.floor(Date.now() / 1000);
  const d1 = now - 2 * 86400;
  const d2 = now - 86400;

  it("reconstructs past issues per slice with slice clocks, continuity and idempotency", async () => {
    await cleanRange(60000, 69999);
    await cleanRange(70000, 79999);
    await insertArticles([climate(70001, d1), climate(70002, d1 + 60), climate(70003, d2),
      budget(70011, d1 + 3600), budget(70012, d1 + 3660)]);
    const before = await env.DB.prepare("SELECT generation_id FROM issue_generation_state WHERE singleton=1").first<{ generation_id: string }>();

    const first = await backfillIssueArchive(env.DB, { sliceSeconds: 3600, startAt: d1, endAt: d2 });
    expect(first.slices).toBe(25);
    expect(first.formed).toBe(2);
    expect(first.body_articles).toBe(5);

    const rows = await env.DB.prepare("SELECT issue_id,cluster_key,created_at,updated_at FROM archived_issues WHERE issue_id BETWEEN 70000 AND 79999 ORDER BY issue_id").all<{ issue_id: number; cluster_key: string; created_at: number; updated_at: number }>();
    expect(rows.results).toEqual([
      { issue_id: 70001, cluster_key: "70001", created_at: d2, updated_at: d2 },
      { issue_id: 70011, cluster_key: "70011", created_at: d2, updated_at: d2 },
    ]);
    expect(rows.results[0].updated_at).toBeLessThan(now);
    const links = await env.DB.prepare("SELECT issue_id,article_id FROM archived_issue_articles WHERE issue_id BETWEEN 70000 AND 79999 ORDER BY issue_id,article_id").all<{ issue_id: number; article_id: number }>();
    expect(links.results).toEqual([
      { issue_id: 70001, article_id: 70001 }, { issue_id: 70001, article_id: 70002 }, { issue_id: 70001, article_id: 70003 },
      { issue_id: 70011, article_id: 70011 }, { issue_id: 70011, article_id: 70012 },
    ]);

    // The live generation is untouched and backfilled timestamps stay out of
    // the new-issue badge.
    expect(await env.DB.prepare("SELECT generation_id FROM issue_generation_state WHERE singleton=1").first<{ generation_id: string }>()).toEqual(before);
    const badge = await worker.fetch!(new Request(`https://example.com/v1/home?since=${d2 + 3600}`), env);
    expect((await badge.json() as HomeFeed).new_issue_count).toBe(0);
    const detail = await worker.fetch!(new Request("https://example.com/v1/issues/70001"), env);
    expect((await detail.json() as IssuePayload["items"][number]).articles.map(article => article.id)).toEqual([70001, 70002, 70003]);

    const second = await backfillIssueArchive(env.DB, { sliceSeconds: 3600, startAt: d1, endAt: d2 });
    expect(second.formed).toBe(0);
    expect(second.slices).toBe(first.slices);
    const rerunRows = await env.DB.prepare("SELECT COUNT(*) count FROM archived_issues WHERE issue_id BETWEEN 70000 AND 79999").first<{ count: number }>();
    expect(rerunRows?.count).toBe(2);
    const rerunLinks = await env.DB.prepare("SELECT COUNT(*) count FROM archived_issue_articles WHERE issue_id BETWEEN 70000 AND 79999").first<{ count: number }>();
    expect(rerunLinks?.count).toBe(5);
  });
});

describe("issue identity allocation with a persistent archive", () => {
  it("never mints an id that an archived issue already holds under another key", () => {
    const ids = assignIssueIds([{ clusterKey: "910" }], [{ cluster_key: "old-key", issue_id: 910 }]);
    expect(ids.get("910")).not.toBe(910);
    expect(new Set(ids.values()).size).toBe(1);
  });
});

describe("archive backfill safety", () => {
  const now = Math.floor(Date.now() / 1000);
  const d1 = now - 2 * 86400;
  const d2 = now - 86400;

  it("rejects invalid bounds and budgets", async () => {
    await expect(backfillIssueArchive(env.DB, { startAt: -1 })).rejects.toThrow("invalid_backfill_bound");
    await expect(backfillIssueArchive(env.DB, { endAt: Number.NaN })).rejects.toThrow("invalid_backfill_bound");
    await expect(backfillIssueArchive(env.DB, { sliceSeconds: 30 })).rejects.toThrow("invalid_slice_seconds");
    await expect(backfillIssueArchive(env.DB, { maxSlices: 0 })).rejects.toThrow("invalid_slice_budget");
  });

  it("never overwrites a cached summary and never archives a live issue", async () => {
    await cleanRange(60000, 69999);
    await cleanRange(70000, 79999);
    // Story X spans d1..d2 (climate); story L (live) is a distinct budget
    // story publishing after d2 so the two never merge into one cluster.
    await insertArticles([climate(70001, d1), climate(70002, d1 + 60), climate(70003, d2),
      budget(70004, d2 + 3600), budget(70005, d2 + 3660)]);
    await rebuildIssueClusters(env.DB, d2 + 3600);
    const generation = await env.DB.prepare("SELECT generation_id FROM issue_generation_state WHERE singleton=1")
      .first<{ generation_id: string }>();
    const cached = await cachedBriefing();
    await env.DB.prepare("UPDATE issue_generation_issues SET summary=?,summary_model=?,briefing_data=? WHERE generation_id=? AND issue_id=?")
      .bind("보존된 백필 요약", "test/model", cached, generation!.generation_id, 70001).run();
    // Retire X by moving past its window; L stays live.
    await rebuildIssueClusters(env.DB, d2 + 3600 + 48 * 3600);
    const archived = await env.DB.prepare("SELECT summary FROM archived_issues WHERE issue_id=70001").first<{ summary: string | null }>();
    expect(archived?.summary).toBe("보존된 백필 요약");
    expect((await env.DB.prepare("SELECT issue_id FROM archived_issues WHERE issue_id IN (70004,70005)").all()).results).toEqual([]);

    const first = await backfillIssueArchive(env.DB, { sliceSeconds: 3600, startAt: d1, endAt: d2 + 7200 });
    // L's cluster re-forms on-grid at the last two slices and must be skipped,
    // not duplicated into the archive.
    expect(first.skipped_live).toBe(2);
    expect((await env.DB.prepare("SELECT issue_id FROM archived_issues WHERE issue_id=70004").all()).results).toEqual([]);
    // Intermediate slices with different source sets must not NULL the cache.
    const after = await env.DB.prepare("SELECT summary,summary_model,briefing_data FROM archived_issues WHERE issue_id=70001").first<{ summary: string | null; summary_model: string | null; briefing_data: string | null }>();
    expect(after).toMatchObject({ summary: "보존된 백필 요약", summary_model: "test/model", briefing_data: cached });
    const second = await backfillIssueArchive(env.DB, { sliceSeconds: 3600, startAt: d1, endAt: d2 + 7200 });
    expect(second.formed).toBe(0);
    expect((await env.DB.prepare("SELECT summary FROM archived_issues WHERE issue_id=70001").first<{ summary: string | null }>())?.summary).toBe("보존된 백필 요약");
  });

  it("resumes across invocations until the span completes and then clears the cursor", async () => {
    await cleanRange(70000, 79999);
    await insertArticles([climate(71001, d1), climate(71002, d1 + 60)]);
    const partial = await backfillIssueArchive(env.DB, { sliceSeconds: 3600, startAt: d1, endAt: d1 + 4 * 3600, maxSlices: 2 });
    expect(partial.slices).toBe(2);
    expect(partial.resumable).toBe(false);
    expect((await env.DB.prepare("SELECT cursor_at FROM backfill_state WHERE singleton=1").first<{ cursor_at: number }>())?.cursor_at).toBe(d1 + 3600);
    const resumed = await backfillIssueArchive(env.DB, { sliceSeconds: 3600, startAt: d1, endAt: d1 + 4 * 3600 });
    expect(resumed.slices).toBe(3);
    expect(resumed.resumable).toBe(true);
    expect((await env.DB.prepare("SELECT COUNT(*) count FROM backfill_state").first<{ count: number }>())?.count).toBe(0);
    const links = await env.DB.prepare("SELECT COUNT(*) count FROM archived_issue_articles WHERE issue_id=71001").first<{ count: number }>();
    expect(links?.count).toBe(2);
  });
});

describe("pool paging and routing over archived issues", () => {
  const now = Math.floor(Date.now() / 1000);
  const base = now - 86400;

  async function seedArchivedIssues(startId: number, count: number, updatedAt: number): Promise<void> {
    const statements = [] as D1PreparedStatement[];
    for (let index = 0; index < count; index += 1) {
      const issueId = startId + index;
      const articleId = 900000 + issueId;
      statements.push(env.DB.prepare(`INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body,body_fetched_at)
        VALUES(?,?,?,?,?,?,?,?,?)`)
        .bind(articleId, `https://v.daum.net/v/${articleId}`, `풀 이슈 ${issueId}`, "Daum", "과학·기술", iso(base), base, `풀 이슈 본문 ${issueId} 고유 근거 자료`, base));
      statements.push(env.DB.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at)
        VALUES(?,?,?,?,?,?)`).bind(issueId, String(issueId), `풀 이슈 ${issueId}`, "과학·기술", updatedAt, updatedAt));
      statements.push(env.DB.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueId, articleId));
    }
    for (let offset = 0; offset < statements.length; offset += 80) await env.DB.batch(statements.slice(offset, offset + 80));
  }

  it("caps list pages at 150 issues and keeps home pages at 20 across the archive", async () => {
    await cleanRange(80000, 89999);
    await cleanRange(900000, 999999);
    await seedArchivedIssues(80001, 151, base);
    const list = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const payload = await list.json() as { items: Array<{ id: number }> };
    expect(mine(payload.items)).toHaveLength(150);
    const secondPage = await (await worker.fetch!(new Request("https://example.com/v1/issues?offset=150"), env)).json() as { items: Array<{ id: number }> };
    expect(mine(secondPage.items)).toHaveLength(2);

    const feed = await worker.fetch!(new Request("https://example.com/v1/home?since=0"), env);
    const home = await feed.json() as HomeFeed;
    expect(home.items).toHaveLength(20);
    expect(home.has_more).toBe(true);
    const nextPage = await (await worker.fetch!(new Request("https://example.com/v1/home?since=0&offset=20"), env)).json() as HomeFeed;
    expect(nextPage.items).toHaveLength(20);
    expect(nextPage.items[0].id).not.toBe(home.items[0].id);
  });

  it("anchors comments and saved-issue cards on archived issues", async () => {
    await cleanRange(85000, 85999);
    await cleanRange(86000, 86999);
    await cleanRange(910000, 919999);
    await seedArchivedIssues(85001, 1, base);
    const register = await worker.fetch!(new Request("https://example.com/v1/auth/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "archive-comments@example.org" },
      body: JSON.stringify({ email: "archive-comments@example.org", password: "strong-passphrase-1" }),
    }), { ...env, PASSWORD_HASH_LIMITER: { limit: async () => ({ success: true }) } });
    expect(register.status).toBe(200);
    const token = ((await register.json()) as { token: string }).token;

    const posted = await worker.fetch!(new Request("https://example.com/v1/issues/85001/comments", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "아카이브 이슈의 새 댓글" }),
    }), env);
    expect(posted.status).toBe(201);
    const listed = await worker.fetch!(new Request("https://example.com/v1/issues/85001/comments"), env);
    const comments = await listed.json() as { items: Array<{ body: string }> };
    expect(comments.items.some(item => item.body === "아카이브 이슈의 새 댓글")).toBe(true);

    const user = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind("archive-comments@example.org").first<{ id: number }>();
    await env.DB.prepare("INSERT INTO saved(user_id,article_id,issue_id,saved_at) VALUES(?,?,?,?)")
      .bind(user!.id, 985001, 85001, now).run();
    const saved = await worker.fetch!(new Request("https://example.com/v1/me/saved-issues", {
      headers: { Authorization: `Bearer ${token}` },
    }), env);
    const savedPayload = await saved.json() as { items: Array<{ id: number; articles: Array<{ id: number }>; briefing: unknown }> };
    const card = savedPayload.items.find(item => item.id === 85001);
    expect(card).toBeDefined();
    expect(card!.articles.map(article => article.id)).toEqual([985001]);
  });
});
