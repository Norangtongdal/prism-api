const nowSeconds = () => Math.floor(Date.now() / 1000);

export function auditStatement(
  db: D1Database,
  action: string,
  targetType: string,
  targetId: string | number,
  summary: Record<string, unknown> = {},
  at = nowSeconds(),
): D1PreparedStatement {
  return db.prepare(`INSERT INTO admin_audit_log(actor,action,target_type,target_id,summary_json,created_at)
    VALUES('ADMIN',?,?,?,?,?)`).bind(action, targetType, String(targetId), JSON.stringify(summary), at);
}

export async function resolveReport(db: D1Database, id: number, resolution: "processed" | "rejected"): Promise<boolean> {
  const exists = await db.prepare("SELECT id FROM comment_reports WHERE id=? AND resolution IS NULL").bind(id).first();
  if (!exists) return false;
  const at = nowSeconds();
  const result = await db.batch([
    db.prepare(`UPDATE comment_reports SET resolution=?,resolved_at=?,resolved_by='ADMIN'
      WHERE id=? AND resolution IS NULL`).bind(resolution, at, id),
    auditStatement(db, `report.${resolution}`, "report", id, { resolution }, at),
  ]);
  return result[0].meta.changes > 0;
}

export async function listAdminReports(db: D1Database, limit: number, offset: number): Promise<unknown[]> {
  const rows = await db.prepare(`SELECT r.id,r.comment_id,r.reporter_id,r.reason,r.note,r.block_user,r.created_at,
      r.resolution,r.resolved_at,r.resolved_by,c.body,c.user_id AS comment_author_id,c.issue_id
    FROM comment_reports r JOIN comments c ON c.id=r.comment_id
    WHERE r.resolution IS NULL ORDER BY r.created_at DESC,r.id DESC LIMIT ? OFFSET ?`)
    .bind(limit, offset).all();
  return rows.results;
}

export async function listAdminUsers(db: D1Database, query: string, limit: number, offset: number): Promise<unknown[]> {
  const numericId = /^\d+$/.test(query) ? Number(query) : -1;
  const rows = await db.prepare(`SELECT id,nickname,email,created_at,suspended_at,suspension_reason,suspended_until
    FROM users WHERE (?='' OR id=? OR instr(lower(COALESCE(nickname,'')),lower(?))>0 OR instr(lower(email),lower(?))>0)
    ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`)
    .bind(query, numericId, query, query, limit, offset).all();
  return rows.results;
}

export async function getAdminUser(db: D1Database, id: number): Promise<unknown | null> {
  const user = await db.prepare(`SELECT id,nickname,email,created_at,suspended_at,suspension_reason,suspended_until
    FROM users WHERE id=?`).bind(id).first<Record<string, unknown>>();
  if (!user) return null;
  const comments = await db.prepare(`SELECT id,issue_id,article_id,parent_id,body,created_at,edited_at,deleted_at,admin_hidden_at
    FROM comments WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 100`).bind(id).all();
  return { ...user, comments: comments.results };
}

export async function setUserSuspended(
  db: D1Database,
  id: number,
  suspended: boolean,
  reason: string | null,
  until: number | null,
): Promise<boolean> {
  const exists = await db.prepare("SELECT id FROM users WHERE id=?").bind(id).first();
  if (!exists) return false;
  const at = nowSeconds();
  const result = await db.batch([
    db.prepare(`UPDATE users SET suspended_at=?,suspension_reason=?,suspended_until=? WHERE id=?`)
      .bind(suspended ? at : null, suspended ? reason : null, suspended ? until : null, id),
    auditStatement(db, suspended ? "user.suspend" : "user.unsuspend", "user", id,
      suspended ? { reason, until } : {}, at),
  ]);
  return result[0].meta.changes > 0;
}

export async function isUserSuspended(db: D1Database, id: number, now = nowSeconds()): Promise<boolean> {
  const row = await db.prepare(`SELECT suspended_at,suspended_until FROM users WHERE id=?`).bind(id)
    .first<{ suspended_at: number | null; suspended_until: number | null }>();
  return row?.suspended_at !== null && row?.suspended_at !== undefined
    && (row.suspended_until === null || row.suspended_until > now);
}

export type NoticeInput = { title: string; body: string; published: boolean; pinned: boolean };
export function validateNotice(value: unknown): NoticeInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (typeof data.title !== "string" || !data.title.trim() || Array.from(data.title.trim()).length > 120
    || typeof data.body !== "string" || !data.body.trim() || Array.from(data.body.trim()).length > 10_000
    || typeof data.published !== "boolean" || typeof data.pinned !== "boolean") return null;
  return { title: data.title.trim(), body: data.body.trim(), published: data.published, pinned: data.pinned };
}

export async function listNotices(db: D1Database): Promise<unknown[]> {
  const rows = await db.prepare(`SELECT id,title,body,pinned,created_at,updated_at FROM notices
    WHERE published=1 ORDER BY created_at DESC,id DESC`).all();
  return rows.results;
}

export async function listAdminNotices(db: D1Database): Promise<unknown[]> {
  const rows = await db.prepare(`SELECT id,title,body,published,pinned,created_at,updated_at FROM notices
    ORDER BY updated_at DESC,id DESC`).all();
  return rows.results;
}

export async function mutateNotice(db: D1Database, id: number | null, input: NoticeInput): Promise<number | null> {
  const at = nowSeconds();
  if (input.pinned) {
    const pinned = await db.prepare(`SELECT COUNT(*) AS count FROM notices WHERE pinned=1 AND (? IS NULL OR id!=?)`)
      .bind(id, id).first<{ count: number }>();
    if ((pinned?.count ?? 0) >= 3) return null;
  }
  if (id === null) {
    const next = await db.prepare("SELECT COALESCE(MAX(id),0)+1 id FROM notices").first<{ id: number }>();
    const newId = next?.id ?? 1;
    await db.batch([
      db.prepare(`INSERT INTO notices(id,title,body,published,pinned,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
        .bind(newId,input.title,input.body,input.published ? 1 : 0,input.pinned ? 1 : 0,at,at),
      auditStatement(db, "notice.create", "notice", newId, { title: input.title }, at),
    ]);
    return newId;
  }
  const exists = await db.prepare("SELECT id FROM notices WHERE id=?").bind(id).first();
  if (!exists) return 0;
  await db.batch([
    db.prepare(`UPDATE notices SET title=?,body=?,published=?,pinned=?,updated_at=? WHERE id=?`)
      .bind(input.title,input.body,input.published ? 1 : 0,input.pinned ? 1 : 0,at,id),
    auditStatement(db, "notice.update", "notice", id, { title: input.title }, at),
  ]);
  return id;
}

export async function deleteNotice(db: D1Database, id: number): Promise<boolean> {
  const exists = await db.prepare("SELECT id FROM notices WHERE id=?").bind(id).first();
  if (!exists) return false;
  await db.batch([
    db.prepare("DELETE FROM notices WHERE id=?").bind(id),
    auditStatement(db, "notice.delete", "notice", id),
  ]);
  return true;
}

export async function listAuditLog(
  db: D1Database,
  limit: number,
  offset: number,
  targetType: string,
  action: string,
  targetId: string,
): Promise<unknown[]> {
  const rows = await db.prepare(`SELECT id,actor,action,target_type,target_id,summary_json,created_at FROM admin_audit_log
    WHERE (?='' OR target_type=?) AND (?='' OR action=?) AND (?='' OR target_id=?)
    ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?`)
    .bind(targetType,targetType,action,action,targetId,targetId,limit,offset).all<Record<string, unknown>>();
  return rows.results.map(row => {
    let summary: unknown = {};
    try { summary = JSON.parse(String(row.summary_json)); } catch { /* Preserve a safe empty summary. */ }
    return { ...row, summary };
  });
}

export async function dashboard(db: D1Database, now = new Date()): Promise<Record<string, unknown>> {
  const localDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
  const dayStart = Math.floor(Date.parse(`${localDay}T00:00:00+09:00`) / 1000);
  const dayEnd = dayStart + 86_400;
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const [signups, comments, reports, openReports, issueCounts, spend, lastRun] = await Promise.all([
    db.prepare("SELECT COUNT(*) count FROM users WHERE created_at>=? AND created_at<?").bind(dayStart, dayEnd).first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) count FROM comments WHERE created_at>=? AND created_at<?").bind(dayStart, dayEnd).first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) count FROM comment_reports WHERE created_at>=? AND created_at<?").bind(dayStart, dayEnd).first<{ count: number }>(),
    db.prepare("SELECT COUNT(*) count FROM comment_reports WHERE resolution IS NULL").first<{ count: number }>(),
    db.prepare(`SELECT
      (SELECT COUNT(*) FROM issue_generation_state s JOIN issue_generation_issues i ON i.generation_id=s.generation_id WHERE s.singleton=1) live,
      (SELECT COUNT(*) FROM archived_issues a WHERE NOT EXISTS(SELECT 1 FROM issue_generation_state s JOIN issue_generation_issues i ON i.generation_id=s.generation_id WHERE s.singleton=1 AND i.issue_id=a.issue_id)) archived,
      (SELECT COUNT(*) FROM team_issues WHERE status='published') team_published,
      (SELECT COUNT(*) FROM team_issues WHERE status='draft') team_draft,
      (SELECT COUNT(*) FROM issue_admin_state WHERE hidden_at IS NOT NULL) hidden`)
      .first<Record<string, number>>(),
    db.prepare("SELECT spent_micros FROM summary_budget WHERE month=?").bind(month).first<{ spent_micros: number }>(),
    db.prepare(`SELECT started_at,finished_at,status,summary_json FROM scheduled_run_summaries
      WHERE COALESCE(json_extract(summary_json,'$.kind'),'ingest')='ingest'
      ORDER BY finished_at DESC,id DESC LIMIT 1`)
      .first<{ started_at: number; finished_at: number; status: string; summary_json: string }>(),
  ]);
  let runSummary: unknown = null;
  if (lastRun) {
    try { runSummary = JSON.parse(lastRun.summary_json); } catch { runSummary = {}; }
  }
  return {
    day: { date: localDay, time_zone: "Asia/Seoul", signups: signups?.count ?? 0, comments: comments?.count ?? 0, reports: reports?.count ?? 0 },
    open_reports: openReports?.count ?? 0,
    issues: { live: issueCounts?.live ?? 0, archived: issueCounts?.archived ?? 0,
      team_published: issueCounts?.team_published ?? 0, team_draft: issueCounts?.team_draft ?? 0, hidden: issueCounts?.hidden ?? 0 },
    ai_spend: { month, spent_micros: spend?.spent_micros ?? 0 },
    last_scheduled_run: lastRun ? { started_at: lastRun.started_at, finished_at: lastRun.finished_at, status: lastRun.status, summary: runSummary } : null,
  };
}

export async function listCrawledIssues(db: D1Database, query: string, limit: number, offset: number): Promise<unknown[]> {
  const rows = await db.prepare(`WITH active AS (SELECT generation_id FROM issue_generation_state WHERE singleton=1),
    pool AS (
      SELECT i.issue_id id,i.title,i.category,i.updated_at,1 live FROM issue_generation_issues i JOIN active ON i.generation_id=active.generation_id
      UNION ALL SELECT a.issue_id,a.title,a.category,a.updated_at,0 FROM archived_issues a
        WHERE NOT EXISTS(SELECT 1 FROM issue_generation_issues i JOIN active ON i.generation_id=active.generation_id WHERE i.issue_id=a.issue_id)
    )
    SELECT p.*,s.hidden_at,s.pinned_position FROM pool p LEFT JOIN issue_admin_state s ON s.issue_id=p.id
    WHERE (?='' OR instr(lower(p.title),lower(?))>0) ORDER BY p.updated_at DESC,p.id DESC LIMIT ? OFFSET ?`)
    .bind(query,query,limit,offset).all();
  return rows.results;
}

export async function setCrawledIssueState(db: D1Database, id: number, state: "hide" | "unhide" | "pin" | "unpin"): Promise<"ok" | "not_found" | "pin_limit"> {
  const found = await db.prepare(`SELECT issue_id FROM issue_generation_issues i JOIN issue_generation_state s ON s.generation_id=i.generation_id
    WHERE s.singleton=1 AND i.issue_id=? UNION SELECT issue_id FROM archived_issues WHERE issue_id=?`)
    .bind(id,id).first();
  if (!found) return "not_found";
  const at = nowSeconds();
  if (state === "pin") {
    const current = await db.prepare("SELECT pinned_position FROM issue_admin_state WHERE issue_id=?").bind(id)
      .first<{ pinned_position: number | null }>();
    if (current?.pinned_position === null || current === null) {
      const count = await db.prepare("SELECT COUNT(*) AS count FROM issue_admin_state WHERE pinned_position IS NOT NULL")
        .first<{ count: number }>();
      if ((count?.count ?? 0) >= 3) return "pin_limit";
      await db.batch([
        db.prepare(`INSERT INTO issue_admin_state(issue_id,pinned_position,updated_at) VALUES(?,(SELECT COALESCE(MAX(pinned_position),0)+1 FROM issue_admin_state),?)
          ON CONFLICT(issue_id) DO UPDATE SET pinned_position=excluded.pinned_position,updated_at=excluded.updated_at`).bind(id,at),
        auditStatement(db,"issue.pin","issue",id,{},at),
      ]);
    }
    return "ok";
  }
  const pinnedPosition = state === "unpin" ? null : undefined;
  const hiddenAt = state === "hide" ? at : state === "unhide" ? null : undefined;
  await db.batch([
    db.prepare(`INSERT INTO issue_admin_state(issue_id,hidden_at,pinned_position,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(issue_id) DO UPDATE SET
      hidden_at=CASE WHEN ? THEN ? ELSE issue_admin_state.hidden_at END,
      pinned_position=CASE WHEN ? THEN NULL ELSE issue_admin_state.pinned_position END,updated_at=?`)
      .bind(id,hiddenAt ?? null,pinnedPosition ?? null,at,state === "hide" || state === "unhide" ? 1 : 0,
        hiddenAt ?? null,state === "unpin" ? 1 : 0,at),
    auditStatement(db,`issue.${state}`,"issue",id,{},at),
  ]);
  return "ok";
}

export async function scheduleBriefingRegeneration(db: D1Database, id: number): Promise<boolean> {
  const at = nowSeconds();
  const live = await db.prepare(`SELECT i.generation_id FROM issue_generation_issues i JOIN issue_generation_state s ON s.generation_id=i.generation_id
    WHERE s.singleton=1 AND i.issue_id=?`).bind(id).first<{ generation_id: string }>();
  if (live) {
    await db.batch([
      db.prepare("UPDATE issue_generation_issues SET briefing_data=NULL WHERE generation_id=? AND issue_id=?").bind(live.generation_id,id),
      db.prepare("DELETE FROM summary_backoff WHERE kind='issue' AND target_id=?").bind(id),
      auditStatement(db,"issue.briefing_regenerate","issue",id,{},at),
    ]);
    return true;
  }
  const archived = await db.prepare("SELECT issue_id FROM archived_issues WHERE issue_id=?").bind(id).first();
  if (!archived) return false;
  await db.batch([
    db.prepare("UPDATE archived_issues SET briefing_data=NULL WHERE issue_id=?").bind(id),
    db.prepare("DELETE FROM summary_backoff WHERE kind='issue' AND target_id=?").bind(id),
    auditStatement(db,"issue.briefing_regenerate","issue",id,{},at),
  ]);
  return true;
}
