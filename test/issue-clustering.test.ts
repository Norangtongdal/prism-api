/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { rebuildIssueClusters } from "../src/adapters/issues";
import { clusterArticles, MAX_CLUSTER_INPUTS, MAX_PAIR_COMPARISONS, MAX_TEXT_CHARS, MAX_TOKEN_SCANS_PER_FIELD } from "../src/core/issue-clustering";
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
    await rebuildIssueClusters(env.DB, now + 60);
    const rebuilt = await worker.fetch!(new Request("https://example.com/v1/issues"), env);
    const repeated = await rebuilt.json() as typeof payload;
    expect(repeated.items[0].id).toBe(stableId);
  });
});
