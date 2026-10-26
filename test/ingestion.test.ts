/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { ingestDaum, MAX_EXTERNAL_FETCHES_PER_CRON, pruneExpiredBodies, robotsAllowsPath, UNMAPPED_CATEGORIES } from "../src/adapters/daum-crawler";
import { parseDaumArticle, parseDaumList, plainText } from "../src/core/daum-html";
import { safeLink } from "../src/core/validation";
import politicsHtml from "./fixtures/daum-politics.html?raw";
import articleHtml from "./fixtures/daum-article.html?raw";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

beforeAll(() => initializeSchema(env.DB));

function response(body: string | Uint8Array, status = 200): Response {
  const payload = typeof body === "string" ? body : new Uint8Array(body);
  return new Response(payload, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

function sectionFixture(label: string, articleIds: number[] = []): string {
  const routeItems = articleIds.map(id => `<li><a class="item_newsheadline2" href="https://v.daum.net/v/${id}"><div class="cont_thumb"><strong class="tit_txt">Research story ${id}</strong><p class="desc_txt">Fixture excerpt.</p><span class="info_txt"><span class="con_txt"><span class="txt_info">연합뉴스</span><span class="txt_info">방금 전</span></span></span></div></a></li>`).join("");
  return `<html><head><title>다음뉴스 | ${label}</title></head><body><ul class="list_newsheadline2">${routeItems}</ul></body></html>`;
}

function mockedCrawlerFetch(options: { deniedPath?: string; deniedArticlePath?: string; robotsStatus?: number; oversizeArticle?: boolean; allSections?: boolean } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const routeLabels: Record<string, string> = {
    politics: "정치", economy: "경제", society: "사회", world: "국제", tech: "IT/과학", culture: "문화", life: "생활",
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/robots.txt")) {
      if (url.startsWith("https://news.daum.net")) {
        if (options.robotsStatus) return response("unavailable", options.robotsStatus);
        return options.deniedPath
          ? response(`User-agent: *\nDisallow: ${options.deniedPath}\n`, 200)
          : response("", 404);
      }
      if (options.deniedArticlePath) return response(`User-agent: *\nDisallow: ${options.deniedArticlePath}\n`, 200);
      return response("", 404);
    }
    if (url.startsWith("https://news.daum.net/news/")) {
      const route = url.split("/").at(-1) ?? "";
      const label = routeLabels[route] ?? route;
      if (options.allSections) {
        const routeIndex = Object.keys(routeLabels).indexOf(route);
        const ids = Array.from({ length: 3 }, (_, index) => 20_261_027_010_000 + routeIndex * 10 + index);
        return response(sectionFixture(label, ids));
      }
      return response(route === "politics" ? politicsHtml : sectionFixture(label));
    }
    if (url.startsWith("https://v.daum.net/v/")) {
      return options.oversizeArticle ? response(new Uint8Array(512 * 1024 + 1)) : response(articleHtml);
    }
    return response("not found", 404);
  });
  return { calls, fetchMock };
}

describe("Daum source fixture parsing", () => {
  it("extracts server-rendered category items and publisher attribution", () => {
    expect(parseDaumList(politicsHtml, "정치", "정치")).toEqual([{
      url: "https://v.daum.net/v/20261027000204331",
      title: "연구용 테스트 기사 & 제목",
      publisher: "연합뉴스",
      category: "정치",
    }]);
  });

  it("rejects generic or misrouted pages instead of misclassifying them", () => {
    expect(() => parseDaumList(politicsHtml, "경제", "경제")).toThrow("category_page_mismatch");
    expect(() => parseDaumList("<html><title>다음뉴스 | 홈</title></html>", "정치", "정치"))
      .toThrow("category_page_mismatch");
  });

  it("extracts only plain article paragraphs, bounded title and source metadata", () => {
    expect(parseDaumArticle(articleHtml, "연합뉴스")).toEqual({
      title: "연구용 테스트 기사 & 제목",
      publisher: "연합뉴스",
      publishedAt: "2026-10-27T00:02:04+09:00",
      body: "첫 번째 본문 문장 & 설명입니다.\n\n두 번째 본문 문장입니다.",
    });
    expect(plainText("<script>ignore me</script><p>A &amp; B</p>", 20)).toBe("A & B");
  });

  it("accepts only fixed Daum HTTPS hosts and article path shape", () => {
    expect(safeLink("https://news.daum.net/news/politics")).toBe(true);
    expect(safeLink("https://v.daum.net/v/20261027000204331")).toBe(true);
    expect(safeLink("https://v.daum.net.evil.example/v/1")).toBe(false);
    expect(safeLink("https://sports.daum.net/article/1")).toBe(false);
    expect(safeLink("https://news.naver.com/section/100")).toBe(false);
    expect(safeLink("http://v.daum.net/v/1")).toBe(false);
  });

  it("honors robots disallow, longest path match, allow override, and user-agent groups", () => {
    const robots = `User-agent: OtherBot\nDisallow: /\n\nUser-agent: *\nDisallow: /news/\nAllow: /news/open/\n`;
    expect(robotsAllowsPath(robots, "/news/politics")).toBe(false);
    expect(robotsAllowsPath(robots, "/news/open/story")).toBe(true);
    expect(robotsAllowsPath(robots, "/public")).toBe(true);
    expect(robotsAllowsPath("User-agent: *\nDisallow: /news/*/private$", "/news/a/private")).toBe(false);
  });
});

describe("Daum crawler fetch and body safeguards", () => {
  it("marks sports explicitly unmapped", () => {
    expect(UNMAPPED_CATEGORIES).toEqual(["스포츠"]);
  });

  it("uses only allowed fixtures, stores body with metadata, and stays below 30 fetch subrequests", async () => {
    const { calls, fetchMock } = mockedCrawlerFetch();
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("https://v.daum.net/v/20261027000204331", "old title", "Daum", "경제", "old date", 1, "old private text", 1).run();
    vi.stubGlobal("fetch", fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_000);
      expect(calls.length).toBeLessThanOrEqual(MAX_EXTERNAL_FETCHES_PER_CRON);
      expect(calls.every(call => call.init?.redirect === "manual")).toBe(true);
      expect(calls.some(call => call.url === "https://news.naver.com/robots.txt")).toBe(false);
      const article = await env.DB.prepare("SELECT url,title,provider,category,published_at,body,body_fetched_at FROM articles WHERE url=?")
        .bind("https://v.daum.net/v/20261027000204331").first<Record<string, unknown>>();
      expect(article).toMatchObject({
        url: "https://v.daum.net/v/20261027000204331",
        title: "연구용 테스트 기사 & 제목",
        provider: "Daum · 연합뉴스",
        category: "정치",
        body: "첫 번째 본문 문장 & 설명입니다.\n\n두 번째 본문 문장입니다.",
        body_fetched_at: 1_800_000_000,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("bounds the maximum scheduled fetch fan-out to robots + seven lists + 21 articles", async () => {
    const { calls, fetchMock } = mockedCrawlerFetch({ allSections: true });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_002);
      expect(calls).toHaveLength(MAX_EXTERNAL_FETCHES_PER_CRON);
      const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM articles WHERE provider='Daum · 연합뉴스' AND body_fetched_at=?")
        .bind(1_800_000_002).first<{ count: number }>();
      expect(count?.count).toBe(21);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails closed on robots timeout and does not fetch section pages", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const pending = ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_000);
      await vi.advanceTimersByTimeAsync(8_000);
      await pending;
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("honors robots disallow before fetching the category path", async () => {
    const { calls, fetchMock } = mockedCrawlerFetch({ deniedPath: "/news/politics" });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_000);
      expect(calls.some(call => call.url === "https://news.daum.net/news/politics")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails closed on robots 5xx and honors article-host disallow", async () => {
    const unavailable = mockedCrawlerFetch({ robotsStatus: 503 });
    vi.stubGlobal("fetch", unavailable.fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_000);
      expect(unavailable.calls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }

    const deniedArticle = mockedCrawlerFetch({ deniedArticlePath: "/v/" });
    vi.stubGlobal("fetch", deniedArticle.fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_000);
      expect(deniedArticle.calls.some(call => call.url === "https://v.daum.net/v/20261027000204331")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not follow redirects or ingest oversized article responses", async () => {
    const redirectFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) return response("", 404);
      if (url.endsWith("/news/politics")) return response("", 302);
      return response("", 404);
    });
    vi.stubGlobal("fetch", redirectFetch);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_000);
      expect(redirectFetch.mock.calls.every(([, init]) => init?.redirect === "manual")).toBe(true);
      expect(redirectFetch.mock.calls.some(([input]) => String(input).includes("v.daum.net/v/"))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }

    const { fetchMock } = mockedCrawlerFetch({ oversizeArticle: true });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await env.DB.prepare("DELETE FROM articles WHERE url=?").bind("https://v.daum.net/v/20261027000204331").run();
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_001);
      const result = await env.DB.prepare("SELECT body FROM articles WHERE url=?")
        .bind("https://v.daum.net/v/20261027000204331").first<{ body: string | null }>();
      expect(result).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("nulls bodies past retention while preserving article metadata", async () => {
    const oldFetched = 1_700_000_000;
    const now = oldFetched + 31 * 24 * 60 * 60;
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("https://v.daum.net/v/retention-old", "old", "Daum · 연합뉴스", "정치", "20261027000204", oldFetched, "private body", oldFetched).run();
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("https://v.daum.net/v/retention-new", "new", "Daum · 연합뉴스", "정치", "20261027000204", now, "recent private body", now).run();
    await pruneExpiredBodies(env.DB, now, 30);
    const article = await env.DB.prepare("SELECT url,provider,body,body_fetched_at FROM articles WHERE url=?")
      .bind("https://v.daum.net/v/retention-old").first<Record<string, unknown>>();
    expect(article).toEqual({ url: "https://v.daum.net/v/retention-old", provider: "Daum · 연합뉴스", body: null, body_fetched_at: null });
    const recent = await env.DB.prepare("SELECT body FROM articles WHERE url=?")
      .bind("https://v.daum.net/v/retention-new").first<{ body: string }>();
    expect(recent?.body).toBe("recent private body");
  });
});
