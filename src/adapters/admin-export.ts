const TABLES = ["participants", "comments", "thoughts", "events", "users"] as const;
export type ExportTable = typeof TABLES[number];
export const isExportTable = (value: string): value is ExportTable =>
  (TABLES as readonly string[]).includes(value);

const QUERIES: Record<ExportTable, string> = {
  participants: `SELECT u.nickname,u.created_at,u.consent_version,
    (SELECT COUNT(*) FROM comments c WHERE c.user_id=u.id AND c.deleted_at IS NULL AND c.admin_hidden_at IS NULL) AS comments,
    (SELECT COUNT(*) FROM thoughts t WHERE t.user_id=u.id AND COALESCE(t.mode,'')<>'skipped') AS thoughts,
    (SELECT GROUP_CONCAT(DISTINCT e.article) FROM app_events e WHERE e.user_id=u.id AND e.article IS NOT NULL) AS articles,
    (SELECT MAX(e.created_at) FROM app_events e WHERE e.user_id=u.id) AS last_seen
    FROM users u ORDER BY u.created_at`,
  comments: `SELECT c.id,c.issue_id,c.article_id,c.parent_id,c.nickname_snapshot,c.body,c.from_draft,c.draft_edited,
    c.admin_hidden_at,c.created_at,c.edited_at,c.deleted_at FROM comments c ORDER BY c.id`,
  thoughts: `SELECT t.id,t.issue_id,t.article_id,t.mode,t.answers_json,t.draft_initial,t.draft_final,t.draft_source,t.draft_form,
    t.created_at FROM thoughts t ORDER BY t.id`,
  events: `SELECT e.id,e.user_id,e.issue_id,e.article,e.step,e.action,e.value,e.created_at FROM app_events e ORDER BY e.id`,
  users: `SELECT id,nickname,consent_version,created_at,is_anonymous,suspended_until FROM users ORDER BY id`,
};

export async function exportTable(db: D1Database, table: ExportTable): Promise<{ csv: string; rows: number }> {
  const rows = (await db.prepare(QUERIES[table]).all()).results as Array<Record<string, unknown>>;
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const escape = (value: unknown): string => {
    const text = value === null || value === undefined ? "" : String(value);
    return /[",\n\r]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
  };
  const csv = `\uFEFF${[columns.join(","), ...rows.map(row => columns.map(column => escape(row[column])).join(","))].join("\r\n")}`;
  return { csv, rows: rows.length };
}
