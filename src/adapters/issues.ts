import { clusterArticles, ISSUE_WINDOW_SECONDS, MAX_CLUSTER_INPUTS, type ClusterInput, type IssueCluster } from "../core/issue-clustering";
import { assignIssueIds, type ExistingIssueIdentity } from "../core/issue-identities";
import { cachedBriefingRelatedIds, parseCachedBriefing } from "../core/briefing";
import { authoredRelatedIds, overlayAuthoredBriefing, parseStoredAuthoredBriefing } from "../core/team-authored-briefing";
import { PUBLIC_ARTICLE_FILTER } from "./db";
import type { Article, BriefingData } from "../types";
import { listTeamIssues, getTeamIssue, type TeamIssue } from "./admin";

const MAX_D1_BATCH_STATEMENTS = 90;
// Per-page cap on issues returned by listIssues; offset walks the pool back.
export const ISSUES_PAGE_LIMIT = 150;

export type PublicIssue = {
  id: number;
  title: string;
  category: string;
  updated_at: number;
  summary: string | null;
  ai_generated: boolean;
  summary_model: string | null;
  comment_count: number;
  recommendation_interest: string | null;
  articles: Article[];
  briefing: BriefingData | null;
  // MVP tier 2 (4-6 업데이트 이력): when sources were added, grouped by crawl hour.
  updates: IssueUpdate[];
  // MVP 8010:156 representative photo: see earliestImage for the deterministic rule.
  image_url: string | null;
  // 4-6 변경 내용: one AI sentence for the latest update, or null (omitted).
  change_note: string | null;
  kind?: "team";
  body?: string;
  image_attribution?: string | null;
  thought_chips?: { important: string[]; opposing_concerns: string[] };
};

/// The issue's representative photo is the image of its earliest-published article that has a
/// valid image (ties broken by article id). `null` when no article in the issue has one.
export function earliestImage(articles: { published_at: string; image_url: string | null; id: number }[]): string | null {
  let best: { at: number; id: number; url: string } | null = null;
  for (const article of articles) {
    if (!article.image_url) continue;
    const at = Date.parse(article.published_at);
    if (Number.isNaN(at)) continue;
    if (!best || at < best.at || (at === best.at && article.id < best.id)) {
      best = { at, id: article.id, url: article.image_url };
    }
  }
  return best ? best.url : null;
}

export type IssueUpdate = { at: number; source_count: number };

const MAX_ISSUE_UPDATES = 10;

/// Groups source fetch times into crawl-hour buckets, newest first. A bucket
/// is "sources added in that hour"; no generated copy is involved.
export function updateHistory(fetchedAt: number[]): IssueUpdate[] {
  const buckets = new Map<number, number>();
  for (const at of fetchedAt) {
    const hour = Math.floor(at / 3600) * 3600;
    buckets.set(hour, (buckets.get(hour) ?? 0) + 1);
  }
  return [...buckets]
    .map(([at, source_count]) => ({ at, source_count }))
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_ISSUE_UPDATES);
}

type CarriedSummary = { summary: string | null; summary_model: string | null; briefing_data: string | null };

export async function rebuildIssueClusters(db: D1Database, nowSeconds: number): Promise<number> {
  const rows = await db.prepare(`SELECT id,category,title,published_at,body FROM articles
    WHERE body IS NOT NULL ORDER BY strftime('%s',published_at) DESC,id DESC LIMIT ?`)
    .bind(MAX_CLUSTER_INPUTS).all<ClusterInput>();
  const clusters = clusterArticles(rows.results, nowSeconds, ISSUE_WINDOW_SECONDS);
  const identities = await issueIdentities(db);
  const issueIds = assignIssueIds(clusters.map(cluster => ({ clusterKey: cluster.clusterKey })), identities);
  const carries = await archiveSummaries(db, clusters, issueIds);
  const previousGeneration = await db.prepare("SELECT generation_id FROM issue_generation_state WHERE singleton=1")
    .first<{ generation_id: string }>();
  const generationId = crypto.randomUUID();
  await db.prepare("INSERT INTO issue_generations(generation_id,created_at) VALUES(?,?)").bind(generationId, nowSeconds).run();
  try {
    const issueStatements = clusters.map(cluster => carries.has(cluster.clusterKey)
      ? stagedCarriedIssue(db, generationId, cluster, nowSeconds, issueIds.get(cluster.clusterKey)!, carries.get(cluster.clusterKey)!)
      : stagedIssue(db, generationId, cluster, nowSeconds, issueIds.get(cluster.clusterKey)!));
    await runChunks(db, issueStatements);
    const linkStatements = clusters.flatMap(cluster => cluster.articleIds.map(articleId => stagedArticle(db, generationId, cluster.clusterKey, articleId)));
    await runChunks(db, linkStatements);
    await retireGeneration(db, previousGeneration?.generation_id ?? null);
  } catch (error) {
    try {
      await db.prepare(`DELETE FROM issue_generations WHERE generation_id=?
        AND NOT EXISTS(SELECT 1 FROM issue_generation_state WHERE generation_id=?)`).bind(generationId, generationId).run();
    } catch (cleanupError) {
      const errorType = cleanupError instanceof Error ? cleanupError.name : "unknown";
      console.warn(JSON.stringify({ event: "issue_generation_rollback_cleanup_failed", error: errorType }));
    }
    throw error;
  }
  await db.prepare(`INSERT INTO issue_generation_state(singleton,generation_id) VALUES(1,?)
    ON CONFLICT(singleton) DO UPDATE SET generation_id=excluded.generation_id`).bind(generationId).run();
  try {
    await db.prepare(`DELETE FROM archived_issues WHERE issue_id IN
      (SELECT issue_id FROM issue_generation_issues WHERE generation_id=?)`).bind(generationId).run();
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "unknown";
    console.warn(JSON.stringify({ event: "issue_archive_resurrection_cleanup_failed", error: errorType }));
  }
  try {
    await db.prepare(`DELETE FROM issue_generations WHERE generation_id!=?
      AND NOT EXISTS(SELECT 1 FROM issue_generation_state WHERE issue_generation_state.generation_id=issue_generations.generation_id)`)
      .bind(generationId).run();
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "unknown";
    console.warn(JSON.stringify({ event: "issue_generation_cleanup_failed", error: errorType }));
  }
  return clusters.length;
}

// Identitiy seed for the next allocation: archive first, then the live
// generation, so a cluster key present in both keeps the live id. `live`
// marks the current generation for callers that must not touch live issues.
export async function issueIdentities(db: D1Database): Promise<ExistingIssueIdentity[]> {
  const [archived, live, team] = await Promise.all([
    db.prepare("SELECT cluster_key,issue_id FROM archived_issues").all<ExistingIssueIdentity>(),
    db.prepare(`SELECT i.cluster_key,i.issue_id FROM issue_generation_state state
      JOIN issue_generation_issues i ON i.generation_id=state.generation_id WHERE state.singleton=1`)
      .all<ExistingIssueIdentity>(),
    db.prepare("SELECT 'team:' || id AS cluster_key,id AS issue_id FROM team_issues").all<ExistingIssueIdentity>(),
  ]);
  for (const identity of live.results) identity.live = true;
  return [...archived.results, ...live.results, ...team.results];
}

// DEC-004: an archived issue re-formed with an unchanged source set keeps its
// cached summary, summary model and briefing instead of re-summarizing.
async function archiveSummaries(
  db: D1Database,
  clusters: IssueCluster[],
  issueIds: Map<string, number>,
): Promise<Map<string, CarriedSummary>> {
  const carries = new Map<string, CarriedSummary>();
  if (clusters.length === 0) return carries;
  const rows = await inChunks(db, clusters.map(cluster => cluster.clusterKey),
    keys => db.prepare(`SELECT issue_id,cluster_key,summary,summary_model,briefing_data FROM archived_issues
      WHERE cluster_key IN (${keys.map(() => "?").join(",")})`).bind(...keys).all<ArchivedIssueRow>());
  const byKey = new Map(rows.map(row => [row.cluster_key, row]));
  const articleRows = await inChunks(db, [...new Set(rows.map(row => row.issue_id))],
    ids => db.prepare(`SELECT issue_id,article_id FROM archived_issue_articles
      WHERE issue_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all<{ issue_id: number; article_id: number }>());
  const articlesByIssue = new Map<number, number[]>();
  for (const row of articleRows) articlesByIssue.set(row.issue_id, [...(articlesByIssue.get(row.issue_id) ?? []), row.article_id]);
  for (const cluster of clusters) {
    const archived = byKey.get(cluster.clusterKey);
    if (!archived || issueIds.get(cluster.clusterKey) !== archived.issue_id) continue;
    const archivedIds = (articlesByIssue.get(archived.issue_id) ?? []).sort((a, b) => a - b);
    if (archivedIds.length === cluster.articleIds.length && archivedIds.every((id, index) => id === cluster.articleIds[index])) {
      carries.set(cluster.clusterKey, { summary: archived.summary, summary_model: archived.summary_model, briefing_data: archived.briefing_data });
    }
  }
  return carries;
}

export async function inChunks<T, V>(db: D1Database, values: V[], query: (chunk: V[]) => Promise<D1Result<T>>): Promise<T[]> {
  const results: T[] = [];
  for (let offset = 0; offset < values.length; offset += MAX_D1_BATCH_STATEMENTS) {
    const chunk = values.slice(offset, offset + MAX_D1_BATCH_STATEMENTS);
    results.push(...(await query(chunk)).results);
  }
  return results;
}

// The legacy `issue_articles` mapping only holds pre-0006 rows, so every
// article→issue lookup consults the legacy table, the archive and the live
// generation. Returns the issue id or null when the article has none.
export async function issueIdForArticle(db: D1Database, articleId: number): Promise<number | null> {
  const row = await db.prepare(`SELECT issue_id FROM (
      SELECT issue_id FROM issue_articles WHERE article_id=?
    UNION ALL SELECT i.issue_id FROM archived_issue_articles aia
      JOIN archived_issues i ON i.issue_id=aia.issue_id WHERE aia.article_id=?
    UNION ALL SELECT i.issue_id FROM issue_generation_articles iga
      JOIN issue_generation_issues i ON i.generation_id=iga.generation_id AND i.cluster_key=iga.cluster_key
      JOIN issue_generation_state state ON i.generation_id=state.generation_id
      WHERE state.singleton=1 AND iga.article_id=?
    UNION ALL SELECT issue_id FROM team_issue_sources WHERE article_id=?
  ) LIMIT 1`).bind(articleId, articleId, articleId, articleId).first<{ issue_id: number }>();
  return row?.issue_id ?? null;
}

// The first (lowest-id) article of a pool issue: live links, then archive
// links, then the legacy table. Used to anchor issue-id-routed writes.
export async function anchorArticleForIssue(db: D1Database, issueId: number): Promise<number | null> {
  const row = await db.prepare(`SELECT article_id FROM (
      SELECT iga.article_id FROM issue_generation_articles iga
        JOIN issue_generation_issues i ON i.generation_id=iga.generation_id AND i.cluster_key=iga.cluster_key
        JOIN issue_generation_state state ON i.generation_id=state.generation_id
        WHERE state.singleton=1 AND i.issue_id=?
    UNION ALL SELECT article_id FROM archived_issue_articles WHERE issue_id=?
    UNION ALL SELECT article_id FROM issue_articles WHERE issue_id=?
    UNION ALL SELECT article_id FROM team_issue_sources WHERE issue_id=?
  ) ORDER BY article_id LIMIT 1`).bind(issueId, issueId, issueId, issueId).first<{ article_id: number }>();
  return row?.article_id ?? null;
}

type IssueHeaderRow = { title: string; category: string; updated_at: number; source_count: number };

// Pool-aware issue header (title, category, recency, source count) for
// routes that previously resolved it from the dead legacy `issues` table.
// Legacy rows keep lowest precedence so pre-0006 tests still resolve.
export async function issuePoolHeader(db: D1Database, issueId: number): Promise<IssueHeaderRow | null> {
  const row = await db.prepare(`SELECT issue_title title,issue_category category,issue_updated_at updated_at,
      (SELECT COUNT(*) FROM issue_generation_articles iga
        JOIN issue_generation_issues i ON i.generation_id=iga.generation_id AND i.cluster_key=iga.cluster_key
        JOIN issue_generation_state state ON i.generation_id=state.generation_id
        WHERE state.singleton=1 AND i.issue_id=selected.issue_id) +
      (SELECT COUNT(*) FROM archived_issue_articles WHERE issue_id=selected.issue_id) +
      (SELECT COUNT(*) FROM issue_articles WHERE issue_id=selected.issue_id) +
      (SELECT COUNT(*) FROM team_issue_sources WHERE issue_id=selected.issue_id) source_count
    FROM (
      SELECT 2 live,i.issue_id,i.title issue_title,i.category issue_category,i.updated_at issue_updated_at
        FROM issue_generation_issues i JOIN issue_generation_state state ON i.generation_id=state.generation_id
        WHERE state.singleton=1 AND i.issue_id=? AND NOT EXISTS(SELECT 1 FROM issue_admin_state h WHERE h.issue_id=i.issue_id AND h.hidden_at IS NOT NULL)
      UNION ALL
      SELECT 1,a.issue_id,a.title,a.category,a.updated_at FROM archived_issues a WHERE a.issue_id=?
      UNION ALL
      SELECT 3,t.id,t.title,t.category,t.updated_at FROM team_issues t WHERE t.id=?
      UNION ALL
      SELECT 0,i2.id,i2.title,i2.category,i2.updated_at FROM issues i2 WHERE i2.id=?
        AND NOT EXISTS(SELECT 1 FROM issue_admin_state h WHERE h.issue_id=i2.id AND h.hidden_at IS NOT NULL)
    ) selected ORDER BY live DESC LIMIT 1`).bind(issueId, issueId, issueId, issueId).first<IssueHeaderRow>();
  return row ?? null;
}

export async function isPublicIssue(db: D1Database, issueId: number): Promise<boolean> {
  const row = await db.prepare(`SELECT 1 FROM (
    SELECT i.issue_id FROM issue_generation_issues i JOIN issue_generation_state s ON s.generation_id=i.generation_id
      WHERE s.singleton=1 AND i.issue_id=? AND NOT EXISTS(SELECT 1 FROM issue_admin_state h WHERE h.issue_id=i.issue_id AND h.hidden_at IS NOT NULL)
    UNION ALL SELECT a.issue_id FROM archived_issues a WHERE a.issue_id=? AND NOT EXISTS(SELECT 1 FROM issue_admin_state h WHERE h.issue_id=a.issue_id AND h.hidden_at IS NOT NULL)
    UNION ALL SELECT t.id FROM team_issues t WHERE t.id=? AND t.status='published'
    UNION ALL SELECT i.id FROM issues i WHERE i.id=? AND NOT EXISTS(SELECT 1 FROM issue_admin_state h WHERE h.issue_id=i.id AND h.hidden_at IS NOT NULL)
  ) LIMIT 1`).bind(issueId,issueId,issueId,issueId).first();
  return row !== null;
}

type ArchivedIssueRow = { issue_id: number; cluster_key: string; summary: string | null; summary_model: string | null; briefing_data: string | null };

// Copy the retiring generation into the archive verbatim before the cascade
// delete, then drop archive rows for issues that returned to the live
// generation so an issue_id stays in at most one pool.
async function retireGeneration(db: D1Database, oldGenerationId: string | null): Promise<void> {
  if (oldGenerationId === null) return;
  await db.batch([
    db.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
      SELECT issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data
      FROM issue_generation_issues WHERE generation_id=?
      ON CONFLICT(issue_id) DO UPDATE SET cluster_key=excluded.cluster_key,title=excluded.title,category=excluded.category,
        created_at=excluded.created_at,updated_at=excluded.updated_at,summary=excluded.summary,
        summary_model=excluded.summary_model,briefing_data=excluded.briefing_data`).bind(oldGenerationId),
    db.prepare(`INSERT INTO archived_issue_articles(issue_id,article_id) SELECT i.issue_id,ia.article_id
      FROM issue_generation_articles ia JOIN issue_generation_issues i ON i.generation_id=? AND i.cluster_key=ia.cluster_key
      ON CONFLICT DO NOTHING`).bind(oldGenerationId),
  ]);
}

async function runChunks(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += MAX_D1_BATCH_STATEMENTS) {
    await db.batch(statements.slice(offset, offset + MAX_D1_BATCH_STATEMENTS));
  }
}

function stagedIssue(db: D1Database, generationId: string, cluster: IssueCluster, nowSeconds: number, issueId: number): D1PreparedStatement {
  return db.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
    SELECT ?,?,?,?,?,?,?,CASE WHEN same_sources.matches=1 THEN old.summary END,
      CASE WHEN same_sources.matches=1 THEN old.summary_model END,
      CASE WHEN same_sources.matches=1 THEN old.briefing_data END
    FROM issue_generation_state state LEFT JOIN issue_generation_issues old
      ON old.generation_id=state.generation_id AND old.cluster_key=?
    LEFT JOIN (SELECT 1 matches) same_sources ON old.generation_id IS NOT NULL
      AND NOT EXISTS(SELECT article_id FROM issue_generation_articles WHERE generation_id=old.generation_id AND cluster_key=old.cluster_key
        EXCEPT SELECT CAST(value AS INTEGER) FROM json_each(?))
      AND NOT EXISTS(SELECT CAST(value AS INTEGER) FROM json_each(?)
        EXCEPT SELECT article_id FROM issue_generation_articles WHERE generation_id=old.generation_id AND cluster_key=old.cluster_key)
    WHERE state.singleton=1
    UNION ALL SELECT ?,?,?,?,?,?,?,NULL,NULL,NULL WHERE NOT EXISTS(SELECT 1 FROM issue_generation_state WHERE singleton=1)`)
    .bind(generationId, issueId, cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, nowSeconds, cluster.clusterKey,
      JSON.stringify(cluster.articleIds), JSON.stringify(cluster.articleIds),
      generationId, issueId, cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, nowSeconds);
}

function stagedCarriedIssue(db: D1Database, generationId: string, cluster: IssueCluster, nowSeconds: number, issueId: number, carried: CarriedSummary): D1PreparedStatement {
  return db.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .bind(generationId, issueId, cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, nowSeconds,
      carried.summary, carried.summary_model, carried.briefing_data);
}

function stagedArticle(db: D1Database, generationId: string, clusterKey: string, articleId: number): D1PreparedStatement {
  return db.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES(?,?,?)")
    .bind(generationId, clusterKey, articleId);
}

type IssueRow = {
  issue_id: number;
  issue_title: string;
  issue_category: string;
  issue_updated_at: number;
  article_id: number;
  url: string;
  title: string;
  provider: string;
  category: string;
  published_at: string;
  issue_summary: string | null;
  issue_model: string | null;
  issue_briefing_data: string | null;
  issue_comment_count: number;
  related_article_ids: string | null;
  article_summary: string | null;
  article_model: string | null;
  article_fetched_at: number;
  article_image_url: string | null;
  issue_change_note: string | null;
};

// The read pool is the live generation plus the archive, excluding archive rows
// whose issue is live again, newest first. Rows fan out to one article each.
const ISSUE_POOL_SQL = `WITH active AS (SELECT generation_id FROM issue_generation_state WHERE singleton=1),
  pool AS (
    SELECT 1 live,i.issue_id,i.cluster_key,i.title issue_title,i.category issue_category,i.updated_at issue_updated_at,
      i.summary issue_summary,i.summary_model issue_model,i.briefing_data issue_briefing_data,cn.change_note issue_change_note
    FROM issue_generation_issues i JOIN active ON i.generation_id=active.generation_id
    LEFT JOIN issue_admin_state adm ON adm.issue_id=i.issue_id
    LEFT JOIN issue_change_notes cn ON cn.issue_id=i.issue_id WHERE adm.hidden_at IS NULL
    UNION ALL
    SELECT 0 live,a.issue_id,a.cluster_key,a.title issue_title,a.category issue_category,a.updated_at issue_updated_at,
      a.summary issue_summary,a.summary_model issue_model,a.briefing_data issue_briefing_data,cn.change_note issue_change_note
    FROM archived_issues a LEFT JOIN issue_change_notes cn ON cn.issue_id=a.issue_id LEFT JOIN issue_admin_state adm ON adm.issue_id=a.issue_id
    WHERE adm.hidden_at IS NULL AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN active ON c.generation_id=active.generation_id
      WHERE c.issue_id=a.issue_id)
  )`;

const ISSUE_ROW_SQL = `
    (SELECT COUNT(*) FROM comments c WHERE c.issue_id=selected.issue_id AND c.deleted_at IS NULL AND c.admin_hidden_at IS NULL) issue_comment_count,
    (SELECT json_group_array(candidate.id) FROM (SELECT articles.id FROM articles WHERE articles.category=selected.issue_category
      AND articles.body IS NOT NULL AND ${PUBLIC_ARTICLE_FILTER} AND articles.id NOT IN
        (SELECT article_id FROM issue_generation_articles WHERE generation_id=(SELECT generation_id FROM active) AND cluster_key=selected.cluster_key
         UNION SELECT article_id FROM archived_issue_articles WHERE issue_id=selected.issue_id)
      ORDER BY articles.fetched_at DESC,articles.id DESC LIMIT 8) candidate) related_article_ids,
    a.id article_id,a.url,a.title,a.provider,a.category,a.published_at,a.summary article_summary,a.summary_model article_model,
    a.fetched_at article_fetched_at,a.image_url article_image_url
  FROM selected
  LEFT JOIN issue_generation_articles la ON selected.live=1 AND la.generation_id=(SELECT generation_id FROM active) AND la.cluster_key=selected.cluster_key
  LEFT JOIN archived_issue_articles aa ON selected.live=0 AND aa.issue_id=selected.issue_id
  JOIN articles a ON a.id=COALESCE(la.article_id,aa.article_id)`;

// Use the same selected pool *and membership* as detail. In particular an
// archived article link isn't public proof of membership in a re-formed live issue.
export async function publicMapIssue(db: D1Database, articleId: number): Promise<number | null> {
  return db.prepare(`${ISSUE_POOL_SQL}
    SELECT issue_id FROM (
      SELECT p.issue_id, 2 priority FROM pool p JOIN issue_generation_articles m
        ON p.live=1 AND m.generation_id=(SELECT generation_id FROM active) AND m.cluster_key=p.cluster_key
        WHERE m.article_id=?
      UNION ALL SELECT p.issue_id, 1 priority FROM pool p JOIN archived_issue_articles m
        ON p.live=0 AND m.issue_id=p.issue_id WHERE m.article_id=?
      UNION ALL SELECT t.id, 0 priority FROM team_issue_sources m JOIN team_issues t ON t.id=m.issue_id
        WHERE m.article_id=? AND t.status='published'
        AND NOT EXISTS(SELECT 1 FROM pool p WHERE p.issue_id=t.id)
        AND NOT EXISTS(SELECT 1 FROM issue_admin_state h WHERE h.issue_id=t.id AND h.hidden_at IS NOT NULL)
    ) ORDER BY priority DESC,issue_id LIMIT 1`).bind(articleId, articleId, articleId).first<number>("issue_id");
}

export async function listIssues(db: D1Database, offset: number, teamOnly = false): Promise<PublicIssue[]> {
  const pins = await db.prepare("SELECT issue_id,pinned_position FROM issue_admin_state WHERE pinned_position IS NOT NULL")
    .all<{ issue_id: number; pinned_position: number }>();
  const pinOrder = new Map(pins.results.map(row => [row.issue_id,row.pinned_position]));
  if (teamOnly) {
    // Demo team-only mode: page the published team issues directly so offset
    // keeps walking the visible list. Detail and admin reads are unaffected.
    const teamIssues = (await listTeamIssues(db)).slice(offset, offset + ISSUES_PAGE_LIMIT);
    return sortIssues(await Promise.all(teamIssues.map(team => teamPublicIssue(db, team))), pinOrder)
      .slice(0, ISSUES_PAGE_LIMIT);
  }
  const rows = await db.prepare(`${ISSUE_POOL_SQL},
    selected AS (SELECT pool.*,adm.pinned_position FROM pool LEFT JOIN issue_admin_state adm ON adm.issue_id=pool.issue_id
      ORDER BY CASE WHEN adm.pinned_position IS NULL THEN 1 ELSE 0 END,adm.pinned_position,issue_updated_at DESC,issue_id DESC
      LIMIT ${ISSUES_PAGE_LIMIT} OFFSET ?)
    SELECT selected.*,${ISSUE_ROW_SQL}
    ORDER BY selected.issue_updated_at DESC,selected.issue_id DESC,a.id ASC`).bind(offset).all<IssueRow>();
  const teamIssues = offset === 0
    ? await Promise.all((await listTeamIssues(db)).map(team => teamPublicIssue(db, team)))
    : [];
  return sortIssues([...hydrateIssues(rows.results), ...teamIssues], pinOrder)
    .slice(0, ISSUES_PAGE_LIMIT);
}

function sortIssues(issues: PublicIssue[], pinOrder: Map<number, number>): PublicIssue[] {
  return issues.sort((a, b) => (pinOrder.has(a.id) ? 0 : 1) - (pinOrder.has(b.id) ? 0 : 1)
    || (pinOrder.get(a.id) ?? 0) - (pinOrder.get(b.id) ?? 0)
    || b.updated_at - a.updated_at || b.id - a.id);
}

export async function getIssue(db: D1Database, issueId: number): Promise<PublicIssue | null> {
  const rows = await db.prepare(`${ISSUE_POOL_SQL},
    selected AS (SELECT * FROM pool WHERE issue_id=? ORDER BY live DESC)
    SELECT selected.*,${ISSUE_ROW_SQL}
    ORDER BY selected.issue_updated_at DESC,selected.issue_id DESC,a.id ASC`).bind(issueId).all<IssueRow>();
  const issues = hydrateIssues(rows.results);
  if (issues.length === 1) return issues[0];
  const teamIssue = await getTeamIssue(db, issueId, false);
  return teamIssue ? teamPublicIssue(db, teamIssue) : null;
}

async function teamPublicIssue(db: D1Database, team: TeamIssue): Promise<PublicIssue> {
  const count = await db.prepare("SELECT COUNT(*) AS count FROM comments WHERE issue_id=? AND deleted_at IS NULL AND admin_hidden_at IS NULL")
    .bind(team.id).first<{ count: number }>();
  const articles: Article[] = team.sources.map(source => ({
    id: source.article_id,
    url: source.url, title: source.title, provider: source.provider, category: team.category,
    published_at: source.published_at, summary: null, ai_generated: false,
    summary_model: null, attribution: source.attribution,
  }));
  // Team briefings may pin their own sources. Check other stored links against
  // the current public article pool by ID so new arrivals cannot displace them.
  const sourceIds = articles.map(source => source.id);
  // Admin-written fields replace the AI fields and pass the same allowlist
  // (DEC-261209-team-briefing-authored-5d1e).
  const authored = parseStoredAuthoredBriefing(team.briefing_authored_json ?? null);
  const storedRelatedIds = [...new Set([...cachedBriefingRelatedIds(team.briefing_data), ...authoredRelatedIds(authored)])]
    .filter(id => !sourceIds.includes(id));
  const relatedCandidates = storedRelatedIds.length
    ? (await db.prepare(`SELECT articles.id FROM articles WHERE articles.category=?
      AND articles.id IN (${storedRelatedIds.map(() => "?").join(",")})
      AND articles.body IS NOT NULL AND ${PUBLIC_ARTICLE_FILTER}`)
      .bind(team.category, ...storedRelatedIds).all<{ id: number }>()).results
    : [];
  const allowedRelatedIds = [...sourceIds, ...relatedCandidates.map(row => row.id)];
  const cachedBriefing = parseCachedBriefing(team.briefing_data ?? null, sourceIds,
    allowedRelatedIds, articles, team, { allowSourceIdsInRelated: true });
  // An authored flow owns step 1 (DEC-261202-authored-thought-flow).
  const authoredStart = team.thought_flow ? {
    question: team.thought_flow.question,
    issues: [...team.thought_flow.issues],
    ...(team.thought_flow.step1_clues ? { clues: team.thought_flow.step1_clues.map(clue => ({
      label: clue.label, ...(clue.desc ? { desc: clue.desc } : {}),
    })) } : {}),
  } : null;
  const aiBriefing: BriefingData = cachedBriefing ?? {
      body: team.body.split(/\n+/u).map(line => line.trim()).filter(Boolean),
      unconfirmed: [],
      perspectives: team.thought_chips.important.map(keyword => ({
        name: "중요하게 보는 점", keyword, claim: keyword, evidence: team.summary,
        alternative: null, source_ref: team.sources[0].article_id,
      })),
      concerns: team.thought_chips.opposing_concerns, related: [],
      thought_start: null,
    };
  const briefing = overlayAuthoredBriefing(aiBriefing, authored, allowedRelatedIds);
  if (authoredStart) briefing.thought_start = authoredStart;
  return {
    id: team.id, title: team.title, category: team.category, updated_at: team.updated_at,
    summary: team.summary, ai_generated: false, summary_model: null, comment_count: count?.count ?? 0,
    recommendation_interest: null, articles, briefing,
    updates: [], image_url: team.image_url, change_note: null, kind: "team",
    body: team.body, image_attribution: team.image_attribution, thought_chips: team.thought_chips,
  };
}

function hydrateIssues(rows: IssueRow[]): PublicIssue[] {
  const issues = new Map<number, PublicIssue>();
  const briefingByIssue = new Map<number, string | null>();
  const relatedIdsByIssue = new Map<number, number[]>();
  const fetchedByIssue = new Map<number, number[]>();
  const imagesByIssue = new Map<number, { id: number; published_at: string; image_url: string | null }[]>();
  for (const row of rows) {
    let issue = issues.get(row.issue_id);
    if (!issue) {
      issue = {
        id: row.issue_id,
        title: row.issue_title,
        category: row.issue_category,
        updated_at: row.issue_updated_at,
        summary: row.issue_summary,
        ai_generated: row.issue_summary !== null,
        summary_model: row.issue_model,
        comment_count: row.issue_comment_count,
        recommendation_interest: null,
        articles: [],
        briefing: null,
        updates: [],
        image_url: null,
        change_note: row.issue_change_note ?? null,
      };
      issues.set(issue.id, issue);
      briefingByIssue.set(issue.id, row.issue_briefing_data);
      relatedIdsByIssue.set(issue.id, parseIds(row.related_article_ids));
    }
    fetchedByIssue.set(issue.id, [...(fetchedByIssue.get(issue.id) ?? []), row.article_fetched_at]);
    imagesByIssue.set(issue.id, [...(imagesByIssue.get(issue.id) ?? []), { id: row.article_id, published_at: row.published_at, image_url: row.article_image_url }]);
    issue.articles.push({
      id: row.article_id,
      url: row.url,
      title: row.title,
      provider: row.provider,
      category: row.category,
      published_at: row.published_at,
      summary: row.article_summary,
      ai_generated: row.article_summary !== null,
      summary_model: row.article_model,
    });
  }
  for (const issue of issues.values()) {
    issue.briefing = parseCachedBriefing(briefingByIssue.get(issue.id), issue.articles.map(article => article.id), relatedIdsByIssue.get(issue.id) ?? [], issue.articles, issue);
    issue.updates = updateHistory(fetchedByIssue.get(issue.id) ?? []);
    issue.image_url = earliestImage(imagesByIssue.get(issue.id) ?? []);
  }
  return [...issues.values()];
}

function parseIds(value: string | null): number[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(id => Number.isSafeInteger(id) && id > 0) ? parsed as number[] : [];
  } catch { return []; }
}
