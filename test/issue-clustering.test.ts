/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { rebuildIssueClusters } from "../src/adapters/issues";
import { assignIssueIds } from "../src/core/issue-identities";
import { clusterArticles, ISSUE_WINDOW_SECONDS, MAX_CLUSTER_INPUTS, MAX_PAIR_COMPARISONS, MAX_PAIR_EXPANSIONS, MAX_TEXT_CHARS, MAX_TOKEN_SCANS_PER_FIELD } from "../src/core/issue-clustering";
import { issueArticles } from "./fixtures/issue-articles";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

beforeAll(() => initializeSchema(env.DB));

describe("deterministic issue clustering", () => {
  const now = Math.floor(Date.parse("2026-10-27T12:00:00+09:00") / 1000);

  it("matches title and body across categories, not merely the same category", () => {
    const clusters = clusterArticles(issueArticles, now);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].articleIds).toEqual([201, 202]);
    expect(clusters[0].category).toBe("정치");
  });

  it("is stable for input order and excludes articles outside the 48-hour window", () => {
    expect(clusterArticles(issueArticles, now)).toEqual(clusterArticles([...issueArticles].reverse(), now));
    expect(clusterArticles([issueArticles[0], issueArticles[3]], now)).toEqual([]);
  });

  it("bounds adversarial repeated-token input before pairwise body comparison", () => {
    const repeated = Array.from({ length: 1_000 }, (_, index) => ({
      id: index + 1,
      category: "정치" as const,
      title: "정부 기후 정책 발표",
      published_at: "2026-10-27T10:00:00+09:00",
      body: "정부 ".repeat(10_000),
    }));
    expect(MAX_CLUSTER_INPUTS).toBe(150);
    expect(MAX_TEXT_CHARS).toBe(20_000);
    expect(MAX_TOKEN_SCANS_PER_FIELD).toBe(1_024);
    expect(MAX_PAIR_COMPARISONS).toBeLessThanOrEqual(2_048);
    expect(clusterArticles(repeated, now)).toEqual([]);
  });

  it("processes popular token postings instead of dropping them at a posting-size threshold", () => {
    const popular = Array.from({ length: 40 }, (_, index) => ({
      id: 10_000 + index,
      category: "정치" as const,
      title: "정부 기후 정책 공동 발표",
      published_at: "2026-10-27T10:00:00+09:00",
      body: "정부 기후 정책 공동 발표 지원 방안",
    }));
    expect(clusterArticles(popular, now)).toMatchObject([{ articleIds: popular.map(article => article.id) }]);
    expect(MAX_PAIR_EXPANSIONS).toBe(25_000);
  });

  it("selects the newest bounded inputs and applies inclusive time-window boundaries", () => {
    const staleRanked = Array.from({ length: MAX_CLUSTER_INPUTS }, (_, index) => ({
      id: index + 1,
      category: "정치" as const,
      title: `별개 기사 번호 ${index + 1}`,
      published_at: new Date((now - 1000 - index) * 1000).toISOString(),
      body: `전용본문${index + 1} 고유사건${index + 1} 독립기록${index + 1}`,
    }));
    const newestPair = [
      { id: 50_001, category: "경제" as const, title: "경계 사건 공동 발표", published_at: new Date((now - 1) * 1000).toISOString(), body: "경계 사건 정부 발표 공동 대응" },
      { id: 50_002, category: "사회" as const, title: "경계 사건 공동 발표", published_at: new Date(now * 1000).toISOString(), body: "경계 사건 정부 발표 공동 대응" },
    ];
    const selected = clusterArticles([...staleRanked, ...newestPair], now);
    expect(selected).toMatchObject([{ articleIds: [50_001, 50_002] }]);
    const boundaryPair = [
      { ...newestPair[0], id: 50_003, published_at: new Date((now - ISSUE_WINDOW_SECONDS) * 1000).toISOString() },
      newestPair[1],
      { ...newestPair[0], id: 50_006, published_at: new Date((now - ISSUE_WINDOW_SECONDS - 1) * 1000).toISOString() },
    ];
    expect(clusterArticles(boundaryPair, now)).toMatchObject([{ articleIds: [50_002, 50_003] }]);
    const futureBoundary = [
      { ...newestPair[0], id: 50_004, published_at: new Date((now + 300) * 1000).toISOString() },
      { ...newestPair[0], id: 50_005, published_at: new Date((now + 301) * 1000).toISOString() },
    ];
    expect(clusterArticles([newestPair[1], ...futureBoundary], now).flatMap(issue => issue.articleIds)).toContain(50_004);
    expect(clusterArticles([newestPair[1], ...futureBoundary], now).flatMap(issue => issue.articleIds)).not.toContain(50_005);
  });

  it("preserves continuing issue ids and allocates collision-free ids to new cluster keys", () => {
    const ids = assignIssueIds(
      [{ clusterKey: "10" }, { clusterKey: "100" }],
      [{ cluster_key: "10", issue_id: 100 }, { cluster_key: "200", issue_id: 200 }],
    );
    expect(ids.get("10")).toBe(100);
    expect(ids.get("100")).toBe(201);
    expect(new Set(ids.values()).size).toBe(2);
  });

  it("persists clusters and serves only metadata on the additive issue endpoint", async () => {
    const clustered = issueArticles.slice(0, 3);
    await env.DB.batch(clustered.map(item => env.DB.prepare("INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(item.id, `https://v.daum.net/v/${item.id}`, item.title, "Daum · 연합뉴스", item.category, item.published_at, now, item.body, now)));
    await rebuildIssueClusters(env.DB, now);

    const response = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    expect(response.status).toBe(200);
    const payload = await response.json() as { items: Array<{ id: number; title: string; category: string; articles: Array<Record<string, unknown>> }> };
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).toMatchObject({ title: issueArticles[0].title, category: "정치" });
    expect(payload.items[0].articles.map(item => item.id)).toEqual([201, 202]);
    expect(JSON.stringify(payload)).not.toContain(issueArticles[0].body);
    expect(payload.items[0].articles.every(item => !Object.hasOwn(item, "body"))).toBe(true);

    const stableId = payload.items[0].id;
    const active = await env.DB.prepare(`SELECT i.generation_id,i.cluster_key FROM issue_generation_state state
      JOIN issue_generation_issues i ON i.generation_id=state.generation_id WHERE state.singleton=1 AND i.issue_id=?`)
      .bind(stableId).first<{ generation_id: string; cluster_key: string }>();
    const cached = JSON.stringify({ body: ["기존 출처에 기반한 요약입니다."], unconfirmed: [], perspectives: [], related: [] });
    await env.DB.prepare("UPDATE issue_generation_issues SET summary=?,summary_model=?,briefing_data=? WHERE generation_id=? AND issue_id=?")
      .bind("기존 브리핑 요약", "test/model", cached, active!.generation_id, stableId).run();
    await rebuildIssueClusters(env.DB, now + 60);
    const rebuilt = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const repeated = await rebuilt.json() as typeof payload;
    expect(repeated.items[0].id).toBe(stableId);
    let cache = await env.DB.prepare("SELECT summary,summary_model,briefing_data FROM issue_generation_issues WHERE generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1) AND issue_id=?")
      .bind(stableId).first<{ summary: string | null; summary_model: string | null; briefing_data: string | null }>();
    expect(cache).toMatchObject({ summary: "기존 브리핑 요약", summary_model: "test/model", briefing_data: cached });

    await env.DB.prepare("INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(30_201, "https://v.daum.net/v/30201", "정부 새 기후 정책 발표 공동 대응", "Daum", "정치", "2026-10-27T10:00:00+09:00", now + 120,
        "정부 새 기후 정책 발표 계획은 탄소 배출 감축과 기후 변화 대응 방안을 담았다.", now + 120).run();
    await rebuildIssueClusters(env.DB, now + 120);
    cache = await env.DB.prepare("SELECT summary,summary_model,briefing_data FROM issue_generation_issues WHERE generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1) AND issue_id=?")
      .bind(stableId).first<{ summary: string | null; summary_model: string | null; briefing_data: string | null }>();
    expect(cache).toEqual({ summary: null, summary_model: null, briefing_data: null });
    await env.DB.prepare("DELETE FROM articles WHERE id=30201").run();
  });

  it("keeps the prior public generation after a failed maximum-size rebuild", async () => {
    const beforeResponse = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const before = await beforeResponse.text();
    const maxInput = Array.from({ length: MAX_CLUSTER_INPUTS }, (_, index) => {
      const id = 30_000 + index;
      return env.DB.prepare("INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .bind(id, `https://v.daum.net/v/${id}`, "최대 입력 원자 스왑 사건", "Daum", "정치", "2026-10-27T10:00:00+09:00", now, "원자 스왑 정부 정책 공동 발표", now);
    });
    await env.DB.batch(maxInput);
    try {
      await env.DB.prepare(`CREATE TRIGGER fail_staged_issue_article BEFORE INSERT ON issue_generation_articles
        WHEN NEW.generation_id!='legacy' BEGIN SELECT RAISE(ABORT,'forced staging failure'); END`).run();
      await expect(rebuildIssueClusters(env.DB, now + 120)).rejects.toThrow();
      const afterResponse = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
      expect(await afterResponse.text()).toBe(before);
      const staged = await env.DB.prepare("SELECT COUNT(*) count FROM issue_generations WHERE generation_id!='legacy' AND generation_id NOT IN (SELECT generation_id FROM issue_generation_state)")
        .first<{ count: number }>();
      expect(staged?.count).toBe(0);
      await env.DB.prepare("DROP TRIGGER fail_staged_issue_article").run();

      await env.DB.prepare(`CREATE TRIGGER fail_issue_generation_flip BEFORE UPDATE ON issue_generation_state
        BEGIN SELECT RAISE(ABORT,'forced pointer failure'); END`).run();
      await expect(rebuildIssueClusters(env.DB, now + 180)).rejects.toThrow();
      const afterFlipFailure = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
      expect(await afterFlipFailure.text()).toBe(before);
      await env.DB.prepare("DROP TRIGGER fail_issue_generation_flip").run();

      await rebuildIssueClusters(env.DB, now + 240);
      const completed = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
      const payload = await completed.json() as { items: Array<{ articles: unknown[] }> };
      // The rebuilt generation plus the issue retired into the archive pool.
      expect(payload.items).toHaveLength(2);
      expect(payload.items[0].articles).toHaveLength(MAX_CLUSTER_INPUTS);
    } finally {
      await env.DB.prepare("DROP TRIGGER IF EXISTS fail_staged_issue_article").run();
      await env.DB.prepare("DROP TRIGGER IF EXISTS fail_issue_generation_flip").run();
      await env.DB.prepare("DELETE FROM articles WHERE id BETWEEN 30000 AND 30149").run();
    }
  });
});
