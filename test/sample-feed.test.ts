/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Article, Env } from "../src/types";
import worker from "../src/index";
import seedSql from "../seeds/sample_articles.sql?raw";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

const PROVIDER = "Prism 샘플";
const PUBLISHED = "2026-10-26T09:00:00+09:00";
const FETCHED = 1792972800;
const APPROVED: ReadonlyArray<readonly [string, string, string]> = [
  ["https://example.com/prism-sample/1", "정치", "[샘플] 가상의 시의회, 회의록 공개 방식 논의"],
  ["https://example.com/prism-sample/2", "경제", "[샘플] 가상의 지역 상권, 배달 수수료 의견 수렴"],
  ["https://example.com/prism-sample/3", "사회", "[샘플] 가상의 학교, 등굣길 안전 캠페인 진행"],
  ["https://example.com/prism-sample/4", "과학·기술", "[샘플] 가상의 스타트업, 접근성 개선 앱 시범 운영"],
  ["https://example.com/prism-sample/5", "과학·기술", "[샘플] 가상의 연구팀, 개인정보 보호 가이드 초안 공유"],
  ["https://example.com/prism-sample/6", "문화", "[샘플] 가상의 도서관, 주말 독서 모임 개설"],
];

/// The seed file must consist solely of `INSERT OR IGNORE INTO articles` statements.
function seedStatements(): string[] {
  const lines = seedSql.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("--"));
  return lines;
}

async function applySeed(): Promise<void> {
  await env.DB.batch(seedStatements().map(statement => env.DB.prepare(statement)));
}

async function feed(query = ""): Promise<Article[]> {
  const response = await worker.fetch!(new Request(`https://example.com/v1/articles${query}`), env);
  expect(response.status).toBe(200);
  return (await response.json() as { items: Article[] }).items;
}

async function get<T>(path: string): Promise<T> {
  const response = await worker.fetch!(new Request(`https://example.com${path}`), env);
  expect(response.status).toBe(200);
  return await response.json() as T;
}

async function sampleId(index: number): Promise<number> {
  const row = await env.DB.prepare("SELECT id FROM articles WHERE url=?").bind(APPROVED[index][0]).first<{ id: number }>();
  return row!.id;
}

async function snapshotNonSample(): Promise<unknown[]> {
  const queries = [
    "SELECT * FROM users ORDER BY id",
    "SELECT * FROM sessions ORDER BY token_hash",
    `SELECT * FROM articles WHERE provider!='${PROVIDER}' ORDER BY id`,
    "SELECT * FROM interests ORDER BY user_id,category",
    "SELECT * FROM saved ORDER BY user_id,article_id",
    "SELECT * FROM comments ORDER BY id",
    "SELECT * FROM thoughts ORDER BY id",
    "SELECT * FROM auth_attempts ORDER BY ip",
  ];
  return Promise.all(queries.map(async sql => (await env.DB.prepare(sql).all()).results));
}

beforeAll(() => initializeSchema(env.DB));

describe("Prism sample article seed", () => {
  it("contains only six approved INSERT OR IGNORE statements", () => {
    const statements = seedStatements();
    expect(statements).toHaveLength(6);
    for (const statement of statements) {
      expect(statement.startsWith("INSERT OR IGNORE INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(")).toBe(true);
      expect(statement).not.toMatch(/\b(DELETE|UPDATE|DROP|REPLACE INTO)\b/i);
    }
  });

  it("turns an empty feed into exactly the six approved articles", async () => {
    expect(await feed()).toEqual([]);
    await applySeed();
    const items = await feed();
    expect(items).toHaveLength(6);
    expect(items.map(item => [item.url, item.category, item.title]).sort()).toEqual([...APPROVED].sort());
    for (const item of items) {
      expect(item.provider).toBe(PROVIDER);
      expect(item.published_at).toBe(PUBLISHED);
    }
    const stored = await env.DB.prepare("SELECT DISTINCT fetched_at FROM articles WHERE provider=?").bind(PROVIDER).all<{ fetched_at: number }>();
    expect(stored.results).toEqual([{ fetched_at: FETCHED }]);
  });

  it("serves the article fields the app's Article type decodes", async () => {
    await applySeed();
    const id = await sampleId(0);
    const item = await get<Record<string, unknown>>(`/v1/articles/${id}`);
    expect(Object.keys(item).sort()).toEqual(["ai_generated", "category", "id", "provider", "published_at", "rewrite", "summary", "summary_model", "title", "url"]);
    expect(item).toMatchObject({ summary: null, ai_generated: false, summary_model: null, rewrite: null });
    expect(item).toMatchObject({ id, url: APPROVED[0][0], title: APPROVED[0][2], category: APPROVED[0][1], provider: PROVIDER });
  });

  it("filters two IT-science items and relates them to each other", async () => {
    await applySeed();
    const science = await feed(`?category=${encodeURIComponent("과학·기술")}`);
    expect(science.filter(item => item.provider === PROVIDER).map(item => item.url).sort()).toEqual([APPROVED[3][0], APPROVED[4][0]]);
    const related = await get<{ items: Article[] }>(`/v1/articles/${await sampleId(3)}/perspectives`);
    expect(related.items.map(item => item.url)).toEqual([APPROVED[4][0]]);
  });

  it("finds a sample by title search", async () => {
    await applySeed();
    const found = await feed(`?q=${encodeURIComponent("도서관")}`);
    expect(found.map(item => item.url)).toEqual([APPROVED[5][0]]);
  });

  it("is idempotent and leaves unrelated rows and user references unchanged", async () => {
    await applySeed();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users(email,password_hash,created_at) VALUES('seed-guard@example.org','x',1)"),
      env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES('https://news.naver.com/seed-guard','guard','naver','문화','today',2)"),
    ]);
    const user = (await env.DB.prepare("SELECT id FROM users WHERE email='seed-guard@example.org'").first<{ id: number }>())!.id;
    const other = (await env.DB.prepare("SELECT id FROM articles WHERE url='https://news.naver.com/seed-guard'").first<{ id: number }>())!.id;
    const sample = await sampleId(5);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO interests(user_id,category) VALUES(?,?)").bind(user, "문화"),
      env.DB.prepare("INSERT INTO saved(user_id,article_id) VALUES(?,?)").bind(user, sample),
      env.DB.prepare("INSERT INTO saved(user_id,article_id) VALUES(?,?)").bind(user, other),
      env.DB.prepare("INSERT INTO comments(user_id,article_id,body,created_at) VALUES(?,?,?,?)").bind(user, sample, "c", 3),
      env.DB.prepare("INSERT INTO thoughts(user_id,article_id,body,created_at) VALUES(?,?,?,?)").bind(user, sample, "t", 4),
    ]);
    const sampleRows = async () => (await env.DB.prepare("SELECT * FROM articles WHERE provider=? ORDER BY id").bind(PROVIDER).all()).results;
    const beforeSample = await sampleRows();
    const beforeOther = await snapshotNonSample();
    await applySeed();
    await applySeed();
    expect(await sampleRows()).toEqual(beforeSample);
    expect(beforeSample).toHaveLength(6);
    expect(await snapshotNonSample()).toEqual(beforeOther);
  });
});
