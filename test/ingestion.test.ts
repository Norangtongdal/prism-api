/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { articleUrlAllowed, DAUM_RESEARCH_PERMISSION_EXPIRES_AT, ingestDaum, MAX_EXTERNAL_FETCHES_PER_CRON, pruneExpiredBodies, robotsAllowsPath, UNMAPPED_CATEGORIES } from "../src/adapters/daum-crawler";
import { parseDaumArticle, parseDaumList, plainText } from "../src/core/daum-html";
import { safeLink } from "../src/core/validation";
import worker from "../src/index";
import politicsHtml from "./fixtures/daum-politics.html?raw";
import articleHtml from "./fixtures/daum-article.html?raw";
import nestedListHtml from "./fixtures/daum-nested-list.html?raw";
import nestedUlListHtml from "./fixtures/daum-nested-ul-list.html?raw";
import brokenListHtml from "./fixtures/daum-broken-list.html?raw";
import maliciousArticleHtml from "./fixtures/daum-malicious-article.html?raw";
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

function mockedCrawlerFetch(options: { deniedPath?: string; deniedArticlePath?: string; robotsStatus?: number; oversizeArticle?: boolean; allSections?: boolean; listingPaddingBytes?: number } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  // Only the active sections are crawled (DEC-261202-active-categories).
  const routeLabels: Record<string, string> = { society: "사회", tech: "과학·기술" };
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
    if (url.startsWith("https://news.daum.net/") && !url.endsWith("/robots.txt")) {
      const route = url.split("/").at(-1) ?? "";
      const label = routeLabels[route] ?? route;
      if (options.allSections) {
        const routeIndex = Object.keys(routeLabels).indexOf(route);
        const ids = Array.from({ length: 3 }, (_, index) => 20_261_027_010_000 + routeIndex * 10 + index);
        return response(sectionFixture(label, ids));
      }
      // The captured list fixture is served as the 사회 section.
      const html = route === "society" ? politicsHtml.replace("<title>다음뉴스 | 정치</title>", "<title>다음뉴스 | 사회</title>") : sectionFixture(label);
      const padding = " ".repeat(options.listingPaddingBytes ?? 0);
      return response(html.replace("</html>", `${padding}</html>`));
    }
    if (url.startsWith("https://v.daum.net/v/")) {
      return options.oversizeArticle ? response(new Uint8Array(512 * 1024 + 1)) : response(articleHtml);
    }
    return response("not found", 404);
  });
  return { calls, fetchMock };
}

describe("Daum source fixture parsing", () => {
  it("allows only v.daum.net article paths under the time-boxed research permission", () => {
    const denied = { crawlAllowed: true, text: "User-agent: *\nDisallow: /" };
    expect(DAUM_RESEARCH_PERMISSION_EXPIRES_AT).toBe(Date.parse("2026-12-31T23:59:59+09:00"));
    expect(articleUrlAllowed("https://v.daum.net/v/123", denied, DAUM_RESEARCH_PERMISSION_EXPIRES_AT - 1)?.pathname).toBe("/v/123");
    expect(articleUrlAllowed("https://v.daum.net/v/123", denied, DAUM_RESEARCH_PERMISSION_EXPIRES_AT)).toBeNull();
    expect(articleUrlAllowed("https://v.daum.net/other/123", denied, DAUM_RESEARCH_PERMISSION_EXPIRES_AT - 1)).toBeNull();
    expect(articleUrlAllowed("https://v.daum.net/v/123", { crawlAllowed: false, text: "" }, DAUM_RESEARCH_PERMISSION_EXPIRES_AT - 1)).toBeNull();
  });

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

  it("parses nested content and quoted or unquoted attribute variants, rejecting unsupported markup", () => {
    expect(parseDaumList(nestedListHtml, "경제", "경제")).toEqual([{
      url: "https://v.daum.net/v/20261027000204332", title: "중첩된 제목 & 값", publisher: "언론사", category: "경제",
    }]);
    expect(parseDaumList(nestedUlListHtml, "경제", "경제")[0].title).toBe("Nested list outer article");
    expect(() => parseDaumList(brokenListHtml, "경제", "경제")).toThrow("list_structure_unsupported");
    expect(() => parseDaumList("<title>다음뉴스 | 경제</title><ul class=list_newsheadline2><li>unrecognized markup</li></ul>", "경제", "경제"))
      .toThrow("list_structure_unsupported");
    const unquoted = `<title>다음뉴스 | 경제</title><ul class=list_newsheadline2><a href=https://v.daum.net/v/123 class=item_newsheadline2><strong class=tit_txt>변형 속성</strong></a></ul>`;
    expect(parseDaumList(unquoted, "경제", "경제")[0].title).toBe("변형 속성");
  });

  it("extracts only plain article paragraphs, bounded title and source metadata", () => {
    expect(parseDaumArticle(articleHtml, "연합뉴스")).toEqual({
      title: "연구용 테스트 기사 & 제목",
      publisher: "연합뉴스",
      publishedAt: "2026-10-27T00:02:04+09:00",
      body: "첫 번째 본문 문장 & 설명입니다.\n\n두 번째 본문 문장입니다.",
      image: null,
    });
    expect(plainText("<script>ignore me</script><p>A &amp; B</p>", 20)).toBe("A & B");
    const malicious = parseDaumArticle(maliciousArticleHtml, "언론사");
    expect(malicious.title).toBe("악성 스크립트 & 안전한 제목");
    expect(malicious.body).toBe("안전한 본문입니다.\n\n두 번째 문장입니다.");
    expect(JSON.stringify(malicious)).not.toMatch(/DO_NOT_KEEP_SCRIPT|LEAK_ME|onerror/u);
  });

  it("rejects impossible calendar dates and times in source metadata", () => {
    for (const invalid of ["20260230000204", "20261301000204", "20261027250204", "20261027006004"]) {
      expect(() => parseDaumArticle(articleHtml.replace("20261027000204", invalid), "연합뉴스"))
        .toThrow("invalid_article_metadata");
    }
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

  it("merges consecutive user-agent lines, switches groups after rules, and merges equal-specificity groups", () => {
    const consecutive = `User-agent: OtherBot\nUser-agent: PrismNewsResearchCrawler\nDisallow: /shared\n\nUser-agent: *\nAllow: /`;
    expect(robotsAllowsPath(consecutive, "/shared/private")).toBe(false);

    const switched = `User-agent: PrismNewsResearchCrawler\nDisallow: /blocked\nUser-agent: OtherBot\nDisallow: /\nUser-agent: PrismNewsResearchCrawler\nAllow: /open`;
    expect(robotsAllowsPath(switched, "/blocked/story")).toBe(false);
    expect(robotsAllowsPath(switched, "/open/story")).toBe(true);

    const equal = `User-agent: PrismNewsResearchCrawler\nDisallow: /same\nUser-agent: PrismNewsResearchCrawler\nAllow: /same`;
    expect(robotsAllowsPath(equal, "/same/path")).toBe(true);
  });
});

describe("Daum crawler fetch and body safeguards", () => {
  it("keeps Figma categories without a reliable Daum source explicitly unmapped", () => {
    expect(UNMAPPED_CATEGORIES).toEqual(["교육"]);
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
        category: "사회",
        body: "첫 번째 본문 문장 & 설명입니다.\n\n두 번째 본문 문장입니다.",
        body_fetched_at: 1_800_000_000,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("bounds the maximum scheduled fetch fan-out to robots + two active lists + 6 articles", async () => {
    const { calls, fetchMock } = mockedCrawlerFetch({ allSections: true });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_002);
      expect(calls).toHaveLength(MAX_EXTERNAL_FETCHES_PER_CRON);
      const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM articles WHERE provider='Daum · 연합뉴스' AND body_fetched_at=?")
        .bind(1_800_000_002).first<{ count: number }>();
      expect(count?.count).toBe(6);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("accepts server-rendered lists larger than 256 KiB but within the explicit response bound", async () => {
    const { fetchMock } = mockedCrawlerFetch({ listingPaddingBytes: 300 * 1024 });
    const report = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    try {
      const metrics = await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_004, report);
      expect(metrics.categories["사회"].stored).toBe(1);
      expect(report).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stops all remaining crawler fetches when the total wall-clock budget expires", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const routeLabels: Record<string, string> = { politics: "정치", society: "사회", economy: "경제", world: "국제", tech: "과학·기술", culture: "문화" };
    let listIndex = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/robots.txt")) return response("", 404);
      if (url.startsWith("https://news.daum.net/") && !url.endsWith("/robots.txt")) {
        const base = 20261027000204330 + listIndex++ * 10;
        return response(sectionFixture(routeLabels[url.split("/").at(-1) ?? ""] ?? "", [base + 1, base + 2, base + 3]));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const pending = ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" });
      await vi.advanceTimersByTimeAsync(25_000);
      await pending;
      expect(calls.filter(url => url.startsWith("https://v.daum.net/v/")).length).toBeLessThan(5);
      expect(calls.some(url => url === "https://news.daum.net/economy")).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("prunes retention in scheduled execution even when robots deny crawling", async () => {
    const oldFetched = 1_700_000_000;
    const nowSeconds = oldFetched + 31 * 24 * 60 * 60;
    await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(?,?,?,?,?,?,?,?)")
      .bind("https://v.daum.net/v/scheduled-retention", "old", "Daum", "정치", "2026-01-01T00:00:00Z", oldFetched, "expired body", oldFetched).run();
    const fetchMock = vi.fn(async () => response("denied", 503));
    vi.stubGlobal("fetch", fetchMock);
    const scheduledPromises: Promise<unknown>[] = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowSeconds * 1000));
    try {
      worker.scheduled!( {} as ScheduledController, { ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, { waitUntil: (promise: Promise<unknown>) => scheduledPromises.push(promise) } as unknown as ExecutionContext);
      await Promise.all(scheduledPromises);
      const article = await env.DB.prepare("SELECT body FROM articles WHERE url=?").bind("https://v.daum.net/v/scheduled-retention").first<{ body: string | null }>();
      expect(article?.body).toBeNull();
      const run = await env.DB.prepare("SELECT status,summary_json FROM scheduled_run_summaries ORDER BY id DESC LIMIT 1")
        .first<{status:string;summary_json:string}>();
      expect(run?.status).toBe("ok");
      expect(JSON.parse(run!.summary_json)).toMatchObject({status:"ok",bodyRowsPruned:1});
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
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
    const { calls, fetchMock } = mockedCrawlerFetch({ deniedPath: "/politics" });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_000);
      expect(calls.some(call => call.url === "https://news.daum.net/politics")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails closed on robots 5xx and applies the scoped research exception to article disallow", async () => {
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
      expect(deniedArticle.calls.some(call => call.url === "https://v.daum.net/v/20261027000204331")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not follow redirects or ingest oversized article responses", async () => {
    const redirectFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) return response("", 404);
      if (url.endsWith("/politics")) return response("", 302);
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

  it("requests the current Daum section paths directly without following redirects", async () => {
    const { calls, fetchMock } = mockedCrawlerFetch();
    vi.stubGlobal("fetch", fetchMock);
    try {
      await ingestDaum({ ...env, ARTICLE_BODY_RETENTION_DAYS: "30" }, 1_800_000_003);
      const sectionCalls = calls.filter(call => call.url.startsWith("https://news.daum.net/") && !call.url.endsWith("/robots.txt"));
      expect(sectionCalls.map(call => new URL(call.url).pathname)).toEqual(["/society", "/tech"]);
      expect(sectionCalls.every(call => call.init?.redirect === "manual")).toBe(true);
      expect(calls.some(call => call.url.includes("/news/"))).toBe(false);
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
