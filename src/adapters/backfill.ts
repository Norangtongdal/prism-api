//! Backfills the issue archive from stored article bodies: replays
//! deterministic clustering over time slices with a slice-local clock, so
//! issues that aged out of the live 48h window reappear in the archive with
//! their historical formation times. Writes only to the archive tables; the
//! live generation is never touched. Re-runs are idempotent: identities seed
//! from current∪archive and upserts are keyed by issue_id.
//!
//! Safety contract:
//! - One invocation processes at most MAX_SLICES_PER_RUN slices and persists
//!   its cursor in `backfill_state`; repeated invocations resume until the
//!   span is complete, so the requested historical range is never shrunk.
//! - Dates are validated and bounded; identity state is read once per run and
//!   maintained in memory instead of rescanning the archive per slice.
//! - Each issue's write group never mixes with another issue's statements, so
//!   a failed batch leaves at most one issue torn and the un-advanced cursor
//!   replays it on the next run.
//! - Cached summary/summary_model/briefing_data on existing archive rows are
//!   never overwritten (in particular never with NULL); fresh rows start NULL
//!   and the hourly summarizer fills them.
//! - Issues that are currently live are skipped: their representation is the
//!   live generation, and archiving a copy would duplicate pool membership.
import { assignIssueIds, type ExistingIssueIdentity } from "../core/issue-identities";
import { clusterArticles, ISSUE_WINDOW_SECONDS, MAX_CLUSTER_INPUTS, type ClusterInput, type IssueCluster } from "../core/issue-clustering";
import { inChunks, issueIdentities } from "./issues";

const MAX_D1_BATCH_STATEMENTS = 90;
export const DEFAULT_SLICE_SECONDS = 60 * 60;
export const MAX_SLICES_PER_RUN = 120;

export type BackfillOptions = { startAt?: number; endAt?: number; sliceSeconds?: number; maxSlices?: number };
export type BackfillMetrics = {
  slices: number;
  formed: number;
  updated: number;
  skipped_live: number;
  body_articles: number;
  resumable: boolean;
  span: { start_at: number; end_at: number; slice_seconds: number } | null;
};

export async function backfillIssueArchive(db: D1Database, options: BackfillOptions = {}): Promise<BackfillMetrics> {
  const sliceSeconds = options.sliceSeconds ?? DEFAULT_SLICE_SECONDS;
  if (!Number.isSafeInteger(sliceSeconds) || sliceSeconds < 60) throw new Error("invalid_slice_seconds");
  const maxSlices = options.maxSlices ?? MAX_SLICES_PER_RUN;
  if (!Number.isSafeInteger(maxSlices) || maxSlices < 1) throw new Error("invalid_slice_budget");
  for (const bound of [options.startAt, options.endAt]) {
    if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0)) throw new Error("invalid_backfill_bound");
  }
  const span = await db.prepare(`SELECT COUNT(*) total,MIN(CAST(strftime('%s',published_at) AS INTEGER)) min_at,
    MAX(CAST(strftime('%s',published_at) AS INTEGER)) max_at FROM articles WHERE body IS NOT NULL`)
    .first<{ total: number; min_at: number | null; max_at: number | null }>();
  const metrics: BackfillMetrics = { slices: 0, formed: 0, updated: 0, skipped_live: 0, body_articles: span?.total ?? 0, resumable: false, span: null };
  const endAt = options.endAt ?? span?.max_at ?? null;
  const startAt = options.startAt ?? span?.min_at ?? null;
  if (endAt === null || startAt === null || endAt < startAt) return metrics;
  metrics.span = { start_at: startAt, end_at: endAt, slice_seconds: sliceSeconds };
  const cursor = await resumeCursor(db, startAt, sliceSeconds);
  const identities = await issueIdentities(db);
  const byKey = new Map(identities.map(identity => [identity.cluster_key, identity]));
  const liveIds = new Set(identities.filter(identity => identity.live === true).map(identity => identity.issue_id));
  let slicesAt = startAt;
  if (cursor !== null) {
    slicesAt = Math.max(slicesAt, cursor + sliceSeconds);
    metrics.resumable = true;
  }
  while (slicesAt <= endAt && metrics.slices < maxSlices) {
    await backfillSlice(db, slicesAt, metrics, byKey, liveIds);
    slicesAt += sliceSeconds;
    metrics.slices += 1;
  }
  await persistCursor(db, slicesAt <= endAt ? slicesAt - sliceSeconds : null);
  return metrics;
}

// A completed run clears the cursor; an interrupted run stores the last
// processed slice so the next invocation resumes there. Resume only applies
// to the default hourly grid: custom slice sizes restart the span.
async function resumeCursor(db: D1Database, startAt: number, sliceSeconds: number): Promise<number | null> {
  if (sliceSeconds !== DEFAULT_SLICE_SECONDS) return null;
  const row = await db.prepare("SELECT cursor_at FROM backfill_state WHERE singleton=1").first<{ cursor_at: number }>();
  const cursor = row?.cursor_at ?? null;
  if (cursor !== null && cursor < startAt) return null;
  return cursor;
}

async function persistCursor(db: D1Database, cursorAt: number | null): Promise<void> {
  if (cursorAt === null) {
    await db.prepare("DELETE FROM backfill_state WHERE singleton=1").run();
    return;
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  await db.prepare(`INSERT INTO backfill_state(singleton,cursor_at,updated_at) VALUES(1,?,?)
    ON CONFLICT(singleton) DO UPDATE SET cursor_at=excluded.cursor_at,updated_at=excluded.updated_at`)
    .bind(cursorAt, nowSeconds).run();
}

async function backfillSlice(
  db: D1Database,
  sliceAt: number,
  metrics: BackfillMetrics,
  identities: Map<string, ExistingIssueIdentity>,
  liveIds: Set<number>,
): Promise<void> {
  const inputs = await db.prepare(`SELECT id,category,title,published_at,body FROM articles
    WHERE body IS NOT NULL AND CAST(strftime('%s',published_at) AS INTEGER)<=?
    ORDER BY strftime('%s',published_at) DESC,id DESC LIMIT ?`)
    .bind(sliceAt + 300, MAX_CLUSTER_INPUTS).all<ClusterInput>();
  const clusters = clusterArticles(inputs.results, sliceAt, ISSUE_WINDOW_SECONDS);
  if (clusters.length === 0) return;
  const issueIds = assignIssueIds(clusters.map(cluster => ({ clusterKey: cluster.clusterKey })), [...identities.values()]);
  const pending = clusters.filter(cluster => {
    const issueId = issueIds.get(cluster.clusterKey)!;
    if (liveIds.has(issueId)) {
      metrics.skipped_live += 1;
      return false;
    }
    return true;
  });
  if (pending.length === 0) return;
  const existing = await archiveRows(db, pending.map(cluster => issueIds.get(cluster.clusterKey)!));
  for (const cluster of pending) {
    const issueId = issueIds.get(cluster.clusterKey)!;
    await writeArchivedIssue(db, cluster, issueId, existing.get(issueId));
    const previous = identities.get(cluster.clusterKey);
    if (previous) previous.issue_id = issueId;
    else identities.set(cluster.clusterKey, { cluster_key: cluster.clusterKey, issue_id: issueId });
    if (existing.has(issueId)) metrics.updated += 1;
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

// One issue's statements stay in one batch when they fit the batch limit and
// are otherwise split by this issue alone, never interleaved with another
// issue's writes. A failed group is replayed whole: the cursor only advances
// after a slice completes.
async function writeArchivedIssue(db: D1Database, cluster: IssueCluster, issueId: number, existing: { row: ArchiveRow; articles: number[] } | undefined): Promise<void> {
  const statements: D1PreparedStatement[] = existing === undefined
    ? [db.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
        VALUES(?,?,?,?,?,?,NULL,NULL,NULL)`)
      .bind(issueId, cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, cluster.createdAt)]
    : [db.prepare(`UPDATE archived_issues SET cluster_key=?,title=?,category=?,created_at=?,updated_at=?
        WHERE issue_id=?`)
      .bind(cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, cluster.createdAt, issueId)];
  statements.push(db.prepare("DELETE FROM archived_issue_articles WHERE issue_id=?").bind(issueId));
  for (const articleId of cluster.articleIds) {
    statements.push(db.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueId, articleId));
  }
  for (let offset = 0; offset < statements.length; offset += MAX_D1_BATCH_STATEMENTS) {
    await db.batch(statements.slice(offset, offset + MAX_D1_BATCH_STATEMENTS));
  }
}
