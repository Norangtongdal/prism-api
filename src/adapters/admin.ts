import { timingSafeEqual } from "node:crypto";
import { CATEGORIES, type Category } from "../types";
import { auditStatement } from "./admin-extended";

const MAX_ADMIN_BODY = 32_000;
const MAX_SOURCES = 8;
const MAX_CHIPS = 8;

export type TeamSourceInput = {
  article_id?: number;
  provider: string;
  title: string;
  published_at: string;
  url: string;
  attribution: string;
};
export type TeamIssueInput = {
  category: Category;
  title: string;
  summary: string;
  body: string;
  image_url: string | null;
  image_attribution: string | null;
  thought_chips: { important: string[]; opposing_concerns: string[] };
  sources: TeamSourceInput[];
};
export type TeamIssue = Omit<TeamIssueInput, "sources"> & {
  sources: Array<TeamSourceInput & { article_id: number }>;
  id: number;
  created_at: number;
  updated_at: number;
  status: "draft" | "published";
};

export async function adminTokenMatches(configured: string | undefined, authorization: string | null): Promise<boolean> {
  if (!configured || !authorization?.startsWith("Bearer ")) return false;
  const supplied = authorization.slice(7);
  const encoder = new TextEncoder();
  const [suppliedHash, configuredHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(supplied)),
    crypto.subtle.digest("SHA-256", encoder.encode(configured)),
  ]);
  return timingSafeEqual(new Uint8Array(suppliedHash), new Uint8Array(configuredHash));
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && Array.from(value).length <= max;
}

function validHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch { return false; }
}

function validChips(value: unknown): value is { important: string[]; opposing_concerns: string[] } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const chips = value as Record<string, unknown>;
  return Object.keys(chips).sort().join(",") === "important,opposing_concerns"
    && [chips.important, chips.opposing_concerns].every(items =>
      Array.isArray(items) && items.length <= MAX_CHIPS && items.every(item => boundedText(item, 120)));
}

export function validateTeamIssue(value: unknown): TeamIssueInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (!CATEGORIES.includes(data.category as Category) || !boundedText(data.title, 160)
    || !boundedText(data.summary, 1000) || !boundedText(data.body, MAX_ADMIN_BODY)
    || !(data.image_url === null || validHttpUrl(data.image_url))
    || !(data.image_attribution === null || boundedText(data.image_attribution, 240))
    || ((data.image_url === null) !== (data.image_attribution === null))
    || !validChips(data.thought_chips) || !Array.isArray(data.sources)
    || data.sources.length < 1 || data.sources.length > MAX_SOURCES) return null;
  const sources: TeamSourceInput[] = [];
  for (const value of data.sources) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const source = value as Record<string, unknown>;
    if (!boundedText(source.provider, 80) || !boundedText(source.title, 300)
      || typeof source.published_at !== "string" || source.published_at.length > 64 || !Number.isFinite(Date.parse(source.published_at))
      || !validHttpUrl(source.url) || !boundedText(source.attribution, 240)) return null;
    sources.push({
      provider: source.provider.trim(), title: source.title.trim(), published_at: source.published_at,
      url: source.url, attribution: source.attribution.trim(),
    });
  }
  if (new Set(sources.map(source => source.url)).size !== sources.length) return null;
  return {
    category: data.category as Category,
    title: (data.title as string).trim(),
    summary: (data.summary as string).trim(),
    body: (data.body as string).trim(),
    image_url: data.image_url === null ? null : data.image_url,
    image_attribution: data.image_attribution === null ? null : (data.image_attribution as string).trim(),
    thought_chips: data.thought_chips as TeamIssueInput["thought_chips"],
    sources,
  };
}

type IssueRow = Omit<TeamIssue, "thought_chips" | "sources"> & { thought_chips_json: string };

export async function listTeamIssues(db: D1Database, includeDrafts = false): Promise<TeamIssue[]> {
  const rows = await db.prepare("SELECT * FROM team_issues WHERE (?=1 OR status='published') ORDER BY updated_at DESC,id DESC")
    .bind(includeDrafts ? 1 : 0).all<IssueRow>();
  const issues = await Promise.all(rows.results.map(row => hydrateTeamIssue(db, row)));
  return issues.filter((item): item is TeamIssue => item !== null);
}

export async function getTeamIssue(db: D1Database, id: number, includeDraft = true): Promise<TeamIssue | null> {
  const row = await db.prepare("SELECT * FROM team_issues WHERE id=? AND (?=1 OR status='published')").bind(id,includeDraft ? 1 : 0).first<IssueRow>();
  return row ? hydrateTeamIssue(db, row) : null;
}

async function hydrateTeamIssue(db: D1Database, row: IssueRow): Promise<TeamIssue | null> {
  let thought_chips: TeamIssue["thought_chips"];
  try { thought_chips = JSON.parse(row.thought_chips_json); } catch { return null; }
  const sources = await db.prepare(`SELECT s.article_id,s.provider,s.title,s.published_at,s.url,s.attribution
    FROM team_issue_sources s WHERE s.issue_id=? ORDER BY s.position`)
    .bind(row.id).all<TeamSourceInput & { article_id: number }>();
  return {
    id: row.id, category: row.category, title: row.title, summary: row.summary, body: row.body,
    image_url: row.image_url, image_attribution: row.image_attribution, thought_chips,
    sources: sources.results, created_at: row.created_at, updated_at: row.updated_at,
    status: (row as IssueRow & { status?: "draft" | "published" }).status ?? "published",
  };
}

async function storeSource(db: D1Database, issueId: number, category: Category, source: TeamSourceInput, position: number, now: number): Promise<void> {
  let articleId = await db.prepare("SELECT id FROM articles WHERE url=?").bind(source.url).first<number>("id");
  if (articleId === null) {
    const result = await db.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at,summary,image_url)
      VALUES(?,?,?,?,?,?,NULL,NULL)`)
      .bind(source.url, source.title, source.provider, category, source.published_at, 0).run();
    articleId = Number(result.meta.last_row_id);
  }
  await db.prepare(`INSERT INTO team_issue_sources(issue_id,position,article_id,provider,title,published_at,url,attribution)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind(issueId, position, articleId, source.provider, source.title, source.published_at, source.url, source.attribution).run();
}

export async function createTeamIssue(db: D1Database, input: TeamIssueInput, status: "draft" | "published" = "draft"): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const next = await db.prepare(`SELECT COALESCE(MAX(id),0)+1 id FROM (
      SELECT issue_id AS id FROM issue_generation_issues
      UNION ALL SELECT issue_id FROM archived_issues
      UNION ALL SELECT id FROM team_issues
    )`).first<{ id: number }>();
  const id = next?.id ?? 1;
  await db.batch([
    db.prepare(`INSERT INTO team_issues(id,category,title,summary,body,image_url,image_attribution,thought_chips_json,created_at,updated_at,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(id,input.category,input.title,input.summary,input.body,input.image_url,input.image_attribution,
      JSON.stringify(input.thought_chips),now,now,status),
    auditStatement(db,"team_issue.create","team_issue",id,{status,title:input.title},now),
  ]);
  for (const [position, source] of input.sources.entries()) await storeSource(db, id, input.category, source, position, now);
  return id;
}

export async function updateTeamIssue(db: D1Database, id: number, input: TeamIssueInput): Promise<boolean> {
  const exists = await db.prepare("SELECT id FROM team_issues WHERE id=?").bind(id).first();
  if (!exists) return false;
  const now = Math.floor(Date.now() / 1000);
  const result = await db.batch([
    db.prepare(`UPDATE team_issues SET category=?,title=?,summary=?,body=?,image_url=?,
      image_attribution=?,thought_chips_json=?,updated_at=? WHERE id=?`)
      .bind(input.category, input.title, input.summary, input.body, input.image_url, input.image_attribution,
        JSON.stringify(input.thought_chips), now, id),
    auditStatement(db,"team_issue.update","team_issue",id,{title:input.title},now),
  ]);
  if (!result[0].meta.changes) return false;
  await db.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(id).run();
  for (const [position, source] of input.sources.entries()) await storeSource(db, id, input.category, source, position, now);
  return true;
}

export async function setTeamIssueStatus(db: D1Database, id: number, status: "draft" | "published"): Promise<boolean> {
  const exists = await db.prepare("SELECT id FROM team_issues WHERE id=?").bind(id).first();
  if (!exists) return false;
  const at = Math.floor(Date.now() / 1000);
  const result = await db.batch([
    db.prepare("UPDATE team_issues SET status=?,updated_at=? WHERE id=?").bind(status,at,id),
    db.prepare("INSERT INTO admin_audit_log(actor,action,target_type,target_id,summary_json,created_at) VALUES('ADMIN',?,'team_issue',?,?,?)")
      .bind(`team_issue.${status}`,String(id),JSON.stringify({status}),at),
  ]);
  return result[0].meta.changes > 0;
}

export async function deleteTeamIssue(db: D1Database, id: number): Promise<boolean> {
  const sources = await db.prepare("SELECT article_id FROM team_issue_sources WHERE issue_id=?").bind(id).all<{ article_id: number }>();
  const exists = await db.prepare("SELECT id FROM team_issues WHERE id=?").bind(id).first();
  if (!exists) return false;
  const at = Math.floor(Date.now() / 1000);
  const statements: D1PreparedStatement[] = [
    db.prepare("DELETE FROM team_issues WHERE id=?").bind(id),
    auditStatement(db,"team_issue.delete","team_issue",id,{},at),
  ];
  for (const { article_id } of sources.results) {
    statements.push(db.prepare(`DELETE FROM articles WHERE id=? AND fetched_at=0
      AND NOT EXISTS(SELECT 1 FROM issue_generation_articles WHERE article_id=?)
      AND NOT EXISTS(SELECT 1 FROM archived_issue_articles WHERE article_id=?)
      AND NOT EXISTS(SELECT 1 FROM issue_articles WHERE article_id=?)
      AND NOT EXISTS(SELECT 1 FROM team_issue_sources WHERE article_id=?)
      AND NOT EXISTS(SELECT 1 FROM comments WHERE article_id=?)
      AND NOT EXISTS(SELECT 1 FROM thoughts WHERE article_id=?)
      AND NOT EXISTS(SELECT 1 FROM saved WHERE article_id=?)`)
      .bind(article_id,article_id,article_id,article_id,article_id,article_id,article_id,article_id));
  }
  await db.batch(statements);
  return true;
}

export async function listAdminComments(db: D1Database, reported: boolean, limit: number, offset: number): Promise<unknown[]> {
  const rows = await db.prepare(`SELECT c.id,c.issue_id,c.article_id,c.parent_id,c.user_id AS author_id,
      c.body,c.created_at,c.deleted_at,c.admin_hidden_at,
      COALESCE(json_group_array(json_object('reason',r.reason,'note',r.note,'created_at',r.created_at)), '[]') reports
    FROM comments c LEFT JOIN comment_reports r ON r.comment_id=c.id
     WHERE (?=0 OR r.id IS NOT NULL AND r.resolution IS NULL) GROUP BY c.id
    ORDER BY c.created_at DESC,c.id DESC LIMIT ? OFFSET ?`)
    .bind(reported ? 1 : 0, limit, offset).all<any>();
  return rows.results.map(row => {
    let reports: unknown[] = [];
    try { reports = JSON.parse(row.reports).filter((item: any) => item.reason !== null); } catch { /* malformed report aggregate */ }
    return { ...row, reports };
  });
}

export async function setCommentHidden(db: D1Database, id: number, hidden: boolean): Promise<boolean> {
  const exists = await db.prepare("SELECT id FROM comments WHERE id=? AND deleted_at IS NULL").bind(id).first();
  if (!exists) return false;
  const at = Math.floor(Date.now() / 1000);
  const result = await db.batch([
    db.prepare(`UPDATE comments SET admin_hidden_at=? WHERE id=? AND deleted_at IS NULL`).bind(hidden ? at : null, id),
    auditStatement(db,hidden ? "comment.hide" : "comment.unhide","comment",id,{},at),
  ]);
  return result[0].meta.changes > 0;
}

export async function adminDeleteComment(db: D1Database, id: number): Promise<boolean> {
  const existing = await db.prepare("SELECT id FROM comments WHERE id=?").bind(id).first();
  if (!existing) return false;
  const replies = await db.prepare("SELECT COUNT(*) AS count FROM comments WHERE parent_id=?").bind(id).first<{ count: number }>();
  const at = Math.floor(Date.now() / 1000);
  const mutation = (replies?.count ?? 0) > 0
    ? db.prepare("UPDATE comments SET body='',deleted_at=?,admin_hidden_at=NULL WHERE id=? AND deleted_at IS NULL").bind(at,id)
    : db.prepare("DELETE FROM comments WHERE id=?").bind(id);
  const result = await db.batch([mutation,auditStatement(db,"comment.delete","comment",id,{},at)]);
  return result[0].meta.changes > 0;
}
