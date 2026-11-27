import type { Article, ArticleDetail, ArticleRewrite } from "../types";
import { parseStoredReport } from "../core/article-rewrite";

export const articleFields = "id,url,title,provider,category,published_at,summary,summary_model";
export const PUBLIC_ARTICLE_FILTER = `NOT EXISTS(SELECT 1 FROM team_issue_sources s JOIN team_issues t ON t.id=s.issue_id
  WHERE s.article_id=articles.id AND t.status='draft' AND articles.fetched_at=0
    AND NOT EXISTS(SELECT 1 FROM issue_generation_articles l WHERE l.article_id=articles.id)
    AND NOT EXISTS(SELECT 1 FROM archived_issue_articles l WHERE l.article_id=articles.id)
    AND NOT EXISTS(SELECT 1 FROM issue_articles l WHERE l.article_id=articles.id))`;

export async function article(db: D1Database, id: number): Promise<Article | null> {
  const item = await db.prepare(`SELECT ${articleFields} FROM articles WHERE id=? AND ${PUBLIC_ARTICLE_FILTER}`)
    .bind(id)
    .first<Article>();
  return item ? { ...item, ai_generated: item.summary !== null } : null;
}

type StoredRewrite = {
  rewrite_report: string | null;
  rewrite_body: string | null;
  rewrite_model: string | null;
  rewrite_created_at: number | null;
  rewrite_removed_sentences: number | null;
  rewrite_eligible_sentences: number | null;
};

/// Public article detail: the list contract plus the derived rewrite. The
/// stored report is re-validated here, so a corrupt row degrades to `null`
/// instead of leaking an unvalidated payload; the crawled body is never read.
export async function articleDetail(db: D1Database, id: number): Promise<ArticleDetail | null> {
  let row: (Article & StoredRewrite) | null;
  try {
    row = await db.prepare(`SELECT ${articleFields},rewrite_report,rewrite_body,rewrite_model,rewrite_created_at,
        rewrite_removed_sentences,rewrite_eligible_sentences FROM articles WHERE id=? AND ${PUBLIC_ARTICLE_FILTER}`)
      .bind(id)
      .first<Article & StoredRewrite>();
  } catch {
    // Migration 0019 pending: serve the pre-rewrite detail contract (the
    // rewrite columns do not exist yet) instead of failing a public read.
    console.warn(JSON.stringify({ event: "rewrite_migration_pending", stage: "detail", reason: "migration_0019_pending" }));
    const item = await article(db, id);
    return item ? { ...item, rewrite: null } : null;
  }
  if (!row) return null;
  const { rewrite_report, rewrite_body, rewrite_model, rewrite_created_at, rewrite_removed_sentences, rewrite_eligible_sentences, ...item } = row;
  return { ...item, ai_generated: item.summary !== null, rewrite: storedRewrite(row) };
}

function storedRewrite(row: StoredRewrite): ArticleRewrite | null {
  if (row.rewrite_report === null || row.rewrite_body === null || row.rewrite_model === null || row.rewrite_created_at === null) return null;
  const report = parseStoredReport(row.rewrite_report);
  if (!report) return null;
  const body = row.rewrite_body.split("\n\n").map(paragraph => paragraph.trim()).filter(Boolean);
  if (body.length < 2) return null;
  return {
    report,
    body,
    model: row.rewrite_model,
    created_at: row.rewrite_created_at,
    removed_sentences: row.rewrite_removed_sentences ?? 0,
    eligible_sentences: row.rewrite_eligible_sentences ?? 0,
  };
}

export async function records(
  db: D1Database,
  table: "comments" | "thoughts",
  user: number,
  articleId?: number,
  body?: string,
): Promise<Record<string, unknown>[]> {
  if (body !== undefined) {
    await db.prepare(`INSERT INTO ${table}(user_id,article_id,body,created_at) VALUES(?,?,?,?)`)
      .bind(user, articleId ?? null, body, Math.floor(Date.now() / 1000))
      .run();
  }
  const sql = table === "comments"
    ? "SELECT r.id,r.article_id,r.body,r.created_at,a.title FROM comments r JOIN articles a ON a.id=r.article_id WHERE r.article_id=? ORDER BY r.id DESC LIMIT 100"
    : "SELECT r.id,r.article_id,r.body,r.created_at,COALESCE(a.title,'') title FROM thoughts r LEFT JOIN articles a ON a.id=r.article_id WHERE r.user_id=? ORDER BY r.id DESC LIMIT 100";
  const target = table === "comments" ? articleId : user;
  const result = await db.prepare(sql).bind(target).all();
  return result.results;
}
