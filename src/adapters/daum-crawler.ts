import { safeLink } from "../core/validation";
import { parseDaumArticle, parseDaumList, type DaumCandidate } from "../core/daum-html";
import type { Category, Env } from "../types";

const BOT_UA = "PrismNewsResearchCrawler/1.0 (+https://prism.bdev.io/)";
const NEWS_ORIGIN = "https://news.daum.net";
const ARTICLE_ORIGIN = "https://v.daum.net";
export const DAUM_RESEARCH_PERMISSION_EXPIRES_AT = Date.parse("2026-12-31T23:59:59+09:00");
const REQUEST_TIMEOUT_MS = 8_000;
export const MAX_CRAWL_WALL_MS = 25_000;
const MAX_ROBOTS_BYTES = 64 * 1024;
const MAX_LIST_BYTES = 768 * 1024;
const MAX_ARTICLE_BYTES = 512 * 1024;
const MAX_ARTICLES_PER_SECTION = 3;
const MAX_BODY_DAYS = 30;

type Section = { category: Category; route: string; label: string };
const SECTIONS: Section[] = [
  { category: "정치", route: "/politics", label: "정치" },
  { category: "사회", route: "/society", label: "사회" },
  { category: "경제", route: "/economy", label: "경제" },
  { category: "국제", route: "/world", label: "국제" },
  { category: "과학·기술", route: "/tech", label: "과학·기술" },
  { category: "문화", route: "/culture", label: "문화" },
];
export const UNMAPPED_CATEGORIES = ["환경", "교육"] as const satisfies readonly Category[];
export const MAX_EXTERNAL_FETCHES_PER_CRON = 2 + SECTIONS.length * (1 + MAX_ARTICLES_PER_SECTION);

type Rule = { allow: boolean; pattern: string };
type RobotsPolicy = { crawlAllowed: boolean; text: string };
type FetchResult = { status: number; text: string | null };
type CrawlBudget = { deadline: number };

function matchingGroups(text: string): Array<{ agents: string[]; rules: Rule[] }> {
  const groups: Array<{ agents: string[]; rules: Rule[] }> = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let rulesStarted = false;
  for (const line of text.split(/\r?\n/u).map(value => value.split("#", 1)[0].trim()).filter(Boolean)) {
    const agent = line.match(/^user-agent\s*:\s*(.+)$/i)?.[1]?.trim();
    if (agent) {
      if (!current || rulesStarted) {
        current = { agents: [], rules: [] };
        groups.push(current);
        rulesStarted = false;
      }
      current.agents.push(agent.toLowerCase());
      continue;
    }
    const rule = line.match(/^(allow|disallow)\s*:\s*(.*)$/i);
    if (rule && current) {
      rulesStarted = true;
      if (rule[2].trim()) current.rules.push({ allow: rule[1].toLowerCase() === "allow", pattern: rule[2].trim() });
    }
  }
  return groups;
}

function ruleMatches(pattern: string, path: string): boolean {
  const endAnchored = pattern.endsWith("$");
  const source = pattern.replace(/\$$/u, "").split("*").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}${endAnchored ? "$" : ".*"}`, "u").test(path);
}

export function robotsAllowsPath(text: string, path: string): boolean {
  const groups = matchingGroups(text);
  const matching = groups.map(group => ({
    ...group,
    specificity: Math.max(-1, ...group.agents.filter(agent => agent === "*" || BOT_UA.toLowerCase().includes(agent)).map(agent => agent === "*" ? 0 : agent.length)),
  })).filter(group => group.specificity >= 0);
  if (!matching.length) return true;
  const specificity = Math.max(...matching.map(group => group.specificity));
  const rules = matching.filter(group => group.specificity === specificity).flatMap(group => group.rules);
  const matches = rules.filter(rule => ruleMatches(rule.pattern, path));
  if (!matches.length) return true;
  const longest = Math.max(...matches.map(rule => rule.pattern.replace(/[\*$]/g, "").length));
  const best = matches.filter(rule => rule.pattern.replace(/[\*$]/g, "").length === longest);
  return best.some(rule => rule.allow);
}

async function responseText(url: string, maxBytes: number, budget: CrawlBudget): Promise<FetchResult> {
  const remaining = budget.deadline - Date.now();
  if (remaining <= 0) throw new Error("crawl_budget_exhausted");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(REQUEST_TIMEOUT_MS, remaining));
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": BOT_UA, Accept: "text/html,text/plain;q=0.9" },
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel();
      return { status: response.status, text: null };
    }
    const length = Number(response.headers.get("Content-Length"));
    if (Number.isFinite(length) && length > maxBytes) {
      await response.body?.cancel();
      throw new Error("body_too_large");
    }
    if (!response.body) throw new Error("empty_response");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > maxBytes) {
        await reader.cancel();
        controller.abort();
        throw new Error("body_too_large");
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return { status: response.status, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRobots(origin: string, budget: CrawlBudget): Promise<RobotsPolicy> {
  try {
    const response = await responseText(`${origin}/robots.txt`, MAX_ROBOTS_BYTES, budget);
    if (response.status === 404) return { crawlAllowed: true, text: "" };
    if (response.status !== 200 || response.text === null) return { crawlAllowed: false, text: "" };
    return { crawlAllowed: true, text: response.text };
  } catch {
    return { crawlAllowed: false, text: "" };
  }
}

function allowed(policy: RobotsPolicy, url: URL): boolean {
  try {
    return policy.crawlAllowed && robotsAllowsPath(policy.text, `${url.pathname}${url.search}`);
  } catch {
    return false;
  }
}

export function articleUrlAllowed(value: string, policy: RobotsPolicy, now = Date.now(), onPermissionOverride: () => void = () => {}): URL | null {
  if (!safeLink(value)) return null;
  const url = new URL(value);
  if (url.hostname !== "v.daum.net" || !/^\/v\/\d+$/u.test(url.pathname)) return null;
  if (!allowed(policy, url)) {
    if (!policy.crawlAllowed || now >= DAUM_RESEARCH_PERMISSION_EXPIRES_AT) return null;
    onPermissionOverride();
  }
  return url;
}

function publisherLabel(publisher: string): string {
  return publisher ? `Daum · ${publisher}`.slice(0, 160) : "Daum";
}

async function fetchCandidate(candidate: DaumCandidate, robots: RobotsPolicy, budget: CrawlBudget): Promise<{ url: string; title: string; provider: string; category: Category; publishedAt: string; body: string; image: string | null } | null> {
  const url = articleUrlAllowed(candidate.url, robots);
  if (!url) return null;
  const response = await responseText(url.href, MAX_ARTICLE_BYTES, budget);
  if (response.status !== 200 || !response.text) return null;
  const article = parseDaumArticle(response.text, candidate.publisher);
  return {
    url: url.href,
    title: article.title,
    provider: publisherLabel(article.publisher),
    category: candidate.category,
    publishedAt: article.publishedAt,
    body: article.body,
    image: article.image,
  };
}

export function configuredRetentionDays(value: string): number {
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_BODY_DAYS) throw new Error("invalid_body_retention_days");
  return days;
}

export async function pruneExpiredBodies(db: D1Database, nowSeconds: number, retentionDays: number): Promise<number> {
  if (!Number.isSafeInteger(nowSeconds) || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > MAX_BODY_DAYS) {
    throw new Error("invalid_body_retention_policy");
  }
  const cutoff = nowSeconds - retentionDays * 24 * 60 * 60;
  const result = await db.prepare("UPDATE articles SET body=NULL,body_fetched_at=NULL WHERE body IS NOT NULL AND (body_fetched_at IS NULL OR body_fetched_at<?)")
    .bind(cutoff).run();
  return result.meta.changes;
}

export type IngestionMetrics = {
  categories: Record<string, { attempted: number; stored: number }>;
  failures: Record<string, number>;
};

export async function ingestDaum(env: Env, nowSeconds = Math.floor(Date.now() / 1000), reportMetrics: (metrics: IngestionMetrics) => void = () => {}): Promise<IngestionMetrics> {
  const metrics: IngestionMetrics = { categories: Object.fromEntries(SECTIONS.map(({ category }) => [category, { attempted: 0, stored: 0 }])), failures: {} };
  const fail = (type: string) => { metrics.failures[type] = (metrics.failures[type] ?? 0) + 1; };
  const budget: CrawlBudget = { deadline: Date.now() + MAX_CRAWL_WALL_MS };
  const [newsRobots, articleRobots] = await Promise.all([fetchRobots(NEWS_ORIGIN, budget), fetchRobots(ARTICLE_ORIGIN, budget)]);
  if (!newsRobots.crawlAllowed || !articleRobots.crawlAllowed) {
    fail("robots_unavailable");
    reportMetrics(metrics);
    return metrics;
  }

  const statements: D1PreparedStatement[] = [];
  const seen = new Set<string>();
  let permissionOverrideLogged = false;
  const onPermissionOverride = () => {
    if (permissionOverrideLogged) return;
    permissionOverrideLogged = true;
    console.warn(JSON.stringify({ event: "daum_research_permission_override", expiresAt: "2026-12-31T23:59:59+09:00" }));
  };
  for (const section of SECTIONS) {
    if (Date.now() >= budget.deadline) break;
    const sectionUrl = new URL(section.route, NEWS_ORIGIN);
    if (!allowed(newsRobots, sectionUrl)) continue;
    try {
      const listing = await responseText(sectionUrl.href, MAX_LIST_BYTES, budget);
      if (listing.status !== 200 || listing.text === null) { fail("list_http_status"); continue; }
      const candidates = parseDaumList(listing.text, section.category, section.label);
      let attempted = 0;
      for (const candidate of candidates) {
        if (Date.now() >= budget.deadline) break;
        if (attempted >= MAX_ARTICLES_PER_SECTION) break;
        const url = articleUrlAllowed(candidate.url, articleRobots, Date.now(), onPermissionOverride);
        if (!url || seen.has(url.href)) continue;
        attempted += 1;
        metrics.categories[section.category].attempted += 1;
        seen.add(url.href);
        try {
          const item = await fetchCandidate(candidate, articleRobots, budget);
          if (!item) { fail("article_unavailable"); continue; }
          statements.push(env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body,body_fetched_at,image_url)
            VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(url) DO UPDATE SET title=excluded.title,provider=excluded.provider,
            category=excluded.category,published_at=excluded.published_at,fetched_at=excluded.fetched_at,
            body=excluded.body,body_fetched_at=excluded.body_fetched_at,image_url=excluded.image_url`)
            .bind(item.url, item.title, item.provider, item.category, item.publishedAt, nowSeconds, item.body, nowSeconds, item.image));
          metrics.categories[section.category].stored += 1;
        } catch (error) {
          const errorType = error instanceof Error ? error.name : "unknown";
          fail(errorType);
        }
      }
    } catch (error) {
      const errorType = error instanceof Error ? error.name : "unknown";
      fail(errorType);
      if (Date.now() >= budget.deadline) break;
    }
  }
  if (statements.length) {
    try {
      await env.DB.batch(statements);
    } catch (error) {
      for (const counts of Object.values(metrics.categories)) counts.stored = 0;
      fail(error instanceof Error ? error.name : "unknown");
      reportMetrics(metrics);
      throw error;
    }
  }
  reportMetrics(metrics);
  return metrics;
}
