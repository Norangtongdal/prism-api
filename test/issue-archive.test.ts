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
  return { id, category: "정치", title: CLIMATE_TITLE, body: CLIMATE_BODY, published };
}
function budget(id: number, published: number) {
  return { id, category: "사회", title: BUDGET_TITLE, body: BUDGET_BODY, published };
}
function limit(id: number, published: number) {
  return { id, category: "환경", title: LIMIT_TITLE, body: LIMIT_BODY, published };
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
  return items.filter(item => (item.id >= 60000 && item.id < 70000) || (item.id >= 70000 && item.id < 80000));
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
    expect(archived).toMatchObject({ cluster_key: "60001", title: CLIMATE_TITLE, category: "정치", created_at: base, updated_at: base, summary: "보존된 브리핑 요약", summary_model: "test/model", briefing_data: cached });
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

    const filtered = await worker.fetch!(new Request(`https://example.com/v1/home?since=${base - 60}&category=%ED%99%98%EA%B2%BD`), env);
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
