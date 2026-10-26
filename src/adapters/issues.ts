import { clusterArticles, ISSUE_WINDOW_SECONDS, MAX_CLUSTER_INPUTS, type ClusterInput, type IssueCluster } from "../core/issue-clustering";
import type { Article } from "../types";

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

export async function rebuildIssueClusters(db: D1Database, nowSeconds: number): Promise<void> {
  const rows = await db.prepare(`SELECT id,category,title,published_at,body FROM articles
    WHERE body IS NOT NULL ORDER BY body_fetched_at DESC,id DESC LIMIT ?`)
    .bind(MAX_CLUSTER_INPUTS).all<ClusterInput>();
  const clusters = clusterArticles(rows.results, nowSeconds, ISSUE_WINDOW_SECONDS);
  const statements = [db.prepare("DELETE FROM issue_articles")];
  for (const cluster of clusters) statements.push(upsertIssue(db, cluster, nowSeconds));
  for (const cluster of clusters) {
    for (const articleId of cluster.articleIds) statements.push(linkArticle(db, cluster.clusterKey, articleId));
  }
  statements.push(db.prepare("DELETE FROM issues WHERE NOT EXISTS (SELECT 1 FROM issue_articles WHERE issue_id=issues.id)"));
  await db.batch(statements);
}

function upsertIssue(db: D1Database, cluster: IssueCluster, nowSeconds: number): D1PreparedStatement {
  return db.prepare(`INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(cluster_key) DO UPDATE SET title=excluded.title,category=excluded.category,updated_at=excluded.updated_at`)
    .bind(cluster.clusterKey, cluster.title, cluster.category, cluster.createdAt, nowSeconds);
}

function linkArticle(db: D1Database, clusterKey: string, articleId: number): D1PreparedStatement {
  return db.prepare(`INSERT OR REPLACE INTO issue_articles(issue_id,article_id)
    SELECT id,? FROM issues WHERE cluster_key=?`).bind(articleId, clusterKey);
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
  article_summary: string | null;
  article_model: string | null;
};

export async function listIssues(db: D1Database): Promise<PublicIssue[]> {
  const rows = await db.prepare(`SELECT i.id issue_id,i.title issue_title,i.category issue_category,i.updated_at issue_updated_at,i.summary issue_summary,i.summary_model issue_model,
      a.id article_id,a.url,a.title,a.provider,a.category,a.published_at,a.summary article_summary,a.summary_model article_model
    FROM issues i JOIN issue_articles ia ON ia.issue_id=i.id JOIN articles a ON a.id=ia.article_id
    ORDER BY i.updated_at DESC,i.id DESC,a.id ASC LIMIT 150`).all<IssueRow>();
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
