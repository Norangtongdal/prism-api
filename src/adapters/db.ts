import type { Article } from "../types";

export const articleFields = "id,url,title,provider,category,published_at,summary,summary_model";

export async function article(db: D1Database, id: number): Promise<Article | null> {
  const item = await db.prepare(`SELECT ${articleFields} FROM articles WHERE id=?`)
    .bind(id)
    .first<Article>();
  return item ? { ...item, ai_generated: item.summary !== null } : null;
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
