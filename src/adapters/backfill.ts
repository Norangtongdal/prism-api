//! Backfills the issue archive from stored article bodies: replays
//! deterministic clustering over time slices with a slice-local clock, so
//! issues that aged out of the live 48h window reappear in the archive with
//! their historical formation times. Writes only to the archive tables; the
//! live generation is never touched. Re-runs are idempotent: identities seed
//! from the archive itself and upserts are keyed by issue_id.
import { assignIssueIds } from "../core/issue-identities";
import { clusterArticles, ISSUE_WINDOW_SECONDS, MAX_CLUSTER_INPUTS, type ClusterInput, type IssueCluster } from "../core/issue-clustering";
import { inChunks, issueIdentities } from "./issues";

const MAX_D1_BATCH_STATEMENTS = 90;
export const DEFAULT_SLICE_SECONDS = 60 * 60;

export type BackfillOptions = { startAt?: number; endAt?: number; sliceSeconds?: number };
export type BackfillMetrics = {
  slices: number;
  formed: number;
  updated: number;
  body_articles: number;
  span: { start_at: number; end_at: number; slice_seconds: number } | null;
};

export async function backfillIssueArchive(db: D1Database, options: BackfillOptions = {}): Promise<BackfillMetrics> {
  const sliceSeconds = options.sliceSeconds ?? DEFAULT_SLICE_SECONDS;
  if (!Number.isSafeInteger(sliceSeconds) || sliceSeconds < 60) throw new Error("invalid_slice_seconds");
  const span = await db.prepare(`SELECT COUNT(*) total,MIN(CAST(strftime('%s',published_at) AS INTEGER)) min_at,
    MAX(CAST(strftime('%s',published_at) AS INTEGER)) max_at FROM articles WHERE body IS NOT NULL`)
    .first<{ total: number; min_at: number | null; max_at: number | null }>();
  const metrics: BackfillMetrics = { slices: 0, formed: 0, updated: 0, body_articles: span?.total ?? 0, span: null };
  const endAt = options.endAt ?? span?.max_at ?? null;
  const startAt = options.startAt ?? span?.min_at ?? null;
  if (endAt === null || startAt === null || endAt < startAt) return metrics;
  metrics.span = { start_at: startAt, end_at: endAt, slice_seconds: sliceSeconds };
  for (let sliceAt = startAt; sliceAt <= endAt; sliceAt += sliceSeconds) {
    await backfillSlice(db, sliceAt, metrics);
    metrics.slices += 1;
  }
  return metrics;
}

async function backfillSlice(db: D1Database, sliceAt: number, metrics: BackfillMetrics): Promise<void> {
  const inputs = await db.prepare(`SELECT id,category,title,published_at,body FROM articles
    WHERE body IS NOT NULL AND CAST(strftime('%s',published_at) AS INTEGER)<=?
    ORDER BY strftime('%s',published_at) DESC,id DESC LIMIT ?`)
    .bind(sliceAt + 300, MAX_CLUSTER_INPUTS).all<ClusterInput>();
  const clusters = clusterArticles(inputs.results, sliceAt, ISSUE_WINDOW_SECONDS);
  if (clusters.length === 0) return;
  const issueIds = assignIssueIds(clusters.map(cluster => ({ clusterKey: cluster.clusterKey })), await issueIdentities(db));
  const existing = await archiveRows(db, [...issueIds.values()]);
  const statements = clusters.flatMap(cluster => archiveUpsert(db, cluster, issueIds.get(cluster.clusterKey)!, existing.get(issueIds.get(cluster.clusterKey)!)));
  for (let offset = 0; offset < statements.length; offset += MAX_D1_BATCH_STATEMENTS) {
    await db.batch(statements.slice(offset, offset + MAX_D1_BATCH_STATEMENTS));
  }
  for (const cluster of clusters) {
    if (existing.has(issueIds.get(cluster.clusterKey)!)) metrics.updated += 1;
    else metrics.formed += 1;
  }
}

type ArchiveRow = { issue_id: number; cluster_key: string; title: string; category: string; created_at: number; updated_at: number; summary: string | null; summary_model: string | null; briefing_data: string | null };

async function archiveRows(db: D1Database, issueIds: number[]): Promise<Map<number, { row: ArchiveRow; articles: number[] }>> {
  const unique = [...new Set(issueIds)];
  const rows = await inChunks(db, unique,
    chunk => db.prepare(`SELECT issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data
      FROM archived_issues WHERE issue_id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<ArchiveRow>());
  const articles = await inChunks(db, unique,
    chunk => db.prepare(`SELECT issue_id,article_id FROM archived_issue_articles
      WHERE issue_id IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all<{ issue_id: number; article_id: number }>());
  const byIssue = new Map<number, { row: ArchiveRow; articles: number[] }>();
  for (const row of rows) byIssue.set(row.issue_id, { row, articles: [] });
  for (const link of articles) byIssue.get(link.issue_id)?.articles.push(link.article_id);
  for (const entry of byIssue.values()) entry.articles.sort((a, b) => a - b);
  return byIssue;
}

// One cluster per slice: insert the issue when new, otherwise refresh it;
// the cached summary survives only when the source set is unchanged (DEC-004).
function archiveUpsert(db: D1Database, cluster: IssueCluster, issueId: number, existing: { row: ArchiveRow; articles: number[] } | undefined): D1PreparedStatement[] {
  const sameSources = existing !== undefined
    && existing.articles.length === cluster.articleIds.length
    && existing.articles.every((id, index) => id === cluster.articleIds[index]);
  const summary = sameSources ? existing!.row.summary : null;
  const summaryModel = sameSources ? existing!.row.summary_model : null;
  const briefingData = sameSources ? existing!.row.briefing_data : null;
  const statements = existing === undefined
    ? [db.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
        VALUES(?,?,?,?,?,?,?,?,?)`)
      .bind(issueId, cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, cluster.createdAt, summary, summaryModel, briefingData)]
    : [db.prepare(`UPDATE archived_issues SET cluster_key=?,title=?,category=?,created_at=?,updated_at=?,summary=?,summary_model=?,briefing_data=?
        WHERE issue_id=?`)
      .bind(cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, cluster.createdAt, summary, summaryModel, briefingData, issueId)];
  statements.push(db.prepare("DELETE FROM archived_issue_articles WHERE issue_id=?").bind(issueId));
  for (const articleId of cluster.articleIds) {
    statements.push(db.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueId, articleId));
  }
  return statements;
}
