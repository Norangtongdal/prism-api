import { clusterArticles, ISSUE_WINDOW_SECONDS, MAX_CLUSTER_INPUTS, type ClusterInput, type IssueCluster } from "../core/issue-clustering";
import { assignIssueIds } from "../core/issue-identities";
import type { Article } from "../types";

const MAX_D1_BATCH_STATEMENTS = 90;

export type PublicIssue = {
  id: number;
  title: string;
  category: string;
  updated_at: number;
  summary: string | null;
  ai_generated: boolean;
  summary_model: string | null;
  articles: Article[];
};

export async function rebuildIssueClusters(db: D1Database, nowSeconds: number): Promise<number> {
  const rows = await db.prepare(`SELECT id,category,title,published_at,body FROM articles
    WHERE body IS NOT NULL ORDER BY strftime('%s',published_at) DESC,id DESC LIMIT ?`)
    .bind(MAX_CLUSTER_INPUTS).all<ClusterInput>();
  const clusters = clusterArticles(rows.results, nowSeconds, ISSUE_WINDOW_SECONDS);
  const previous = await db.prepare(`SELECT i.cluster_key,i.issue_id FROM issue_generation_state state
    JOIN issue_generation_issues i ON i.generation_id=state.generation_id WHERE state.singleton=1`)
    .all<{ cluster_key: string; issue_id: number }>();
  const issueIds = assignIssueIds(clusters.map(cluster => ({ clusterKey: cluster.clusterKey })), previous.results);
  const generationId = crypto.randomUUID();
  await db.prepare("INSERT INTO issue_generations(generation_id,created_at) VALUES(?,?)").bind(generationId, nowSeconds).run();
  try {
    const issueStatements = clusters.map(cluster => stagedIssue(db, generationId, cluster, nowSeconds, issueIds.get(cluster.clusterKey)!));
    await runChunks(db, issueStatements);
    const linkStatements = clusters.flatMap(cluster => cluster.articleIds.map(articleId => stagedArticle(db, generationId, cluster.clusterKey, articleId)));
    await runChunks(db, linkStatements);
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
    await db.prepare(`DELETE FROM issue_generations WHERE generation_id!=?
      AND NOT EXISTS(SELECT 1 FROM issue_generation_state WHERE issue_generation_state.generation_id=issue_generations.generation_id)`)
      .bind(generationId).run();
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "unknown";
    console.warn(JSON.stringify({ event: "issue_generation_cleanup_failed", error: errorType }));
  }
  return clusters.length;
}

async function runChunks(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += MAX_D1_BATCH_STATEMENTS) {
    await db.batch(statements.slice(offset, offset + MAX_D1_BATCH_STATEMENTS));
  }
}

function stagedIssue(db: D1Database, generationId: string, cluster: IssueCluster, nowSeconds: number, issueId: number): D1PreparedStatement {
  return db.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model)
    SELECT ?,?,?,?,?,?,?,old.summary,old.summary_model
    FROM issue_generation_state state LEFT JOIN issue_generation_issues old
      ON old.generation_id=state.generation_id AND old.cluster_key=? WHERE state.singleton=1
    UNION ALL SELECT ?,?,?,?,?,?,?,NULL,NULL WHERE NOT EXISTS(SELECT 1 FROM issue_generation_state WHERE singleton=1)`)
    .bind(generationId, issueId, cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, nowSeconds, cluster.clusterKey,
      generationId, issueId, cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, nowSeconds);
}

function stagedArticle(db: D1Database, generationId: string, clusterKey: string, articleId: number): D1PreparedStatement {
  return db.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES(?,?,?)")
    .bind(generationId, clusterKey, articleId);
}

type IssueRow = {
  generation_id: string;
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
  article_summary: string | null;
  article_model: string | null;
};

export async function listIssues(db: D1Database): Promise<PublicIssue[]> {
  const rows = await db.prepare(`SELECT i.generation_id,i.issue_id,i.title issue_title,i.category issue_category,i.updated_at issue_updated_at,i.summary issue_summary,i.summary_model issue_model,
      a.id article_id,a.url,a.title,a.provider,a.category,a.published_at,a.summary article_summary,a.summary_model article_model
    FROM issue_generation_state state JOIN issue_generation_issues i ON i.generation_id=state.generation_id
    JOIN issue_generation_articles ia ON ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key
    JOIN articles a ON a.id=ia.article_id
    WHERE state.singleton=1 ORDER BY i.updated_at DESC,i.issue_id DESC,a.id ASC LIMIT 150`).all<IssueRow>();
  const issues = new Map<number, PublicIssue>();
  for (const row of rows.results) {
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
        articles: [],
      };
      issues.set(issue.id, issue);
    }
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
  return [...issues.values()];
}
