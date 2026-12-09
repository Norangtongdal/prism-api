import type { Article } from "../types";
import { getIssue, type PublicIssue } from "./issues";
import { parseCachedBriefing } from "../core/briefing";
import { PUBLIC_ARTICLE_FILTER } from "./db";
import { issueIsNew, validateDemoThoughtInput, validateThoughtInput } from "../core/activity";
import { parseThoughtFlowData, THOUGHT_UNSURE, validateThoughtFlowData, type ThoughtFlowData } from "../core/thought-flow";

export type SavedIssue = PublicIssue & { issue_id: number | null; saved_at: number | null; is_new: boolean };
export type ThoughtRecord = {
  id: number; issue_id: number | null; article_id: number | null; q1: { kind: "choice" | "custom"; value: string } | null;
  q2_text: string | null; q3: { kind: "choice" | "custom"; value: string } | null; body: string;
  thought_v2: ThoughtFlowData | null; created_at: number; updated_at: number; title: string;
  q1_options: string[]; q3_options: string[]; is_private: true;
  /** Demo record fields (mode answers draft_initial draft_final draft_source draft_form). */
  mode: string | null; answers: Record<string, unknown> | null; draft_initial: string | null;
  draft_final: string | null; draft_source: string | null; draft_form: number | null;
};
export type ActivityComment = {
  id: number; issue_id: number | null; article_id: number; parent_id: number | null; issue_title: string; body: string; created_at: number;
  edited_at: number | null; reaction_count: number; reply_count: number; reacted: boolean;
};

type IssueRow = {
  id: number; issue_id: number; title: string; category: string; updated_at: number; summary: string | null;
  summary_model: string | null; briefing_data: string | null; saved_at: number | null; last_viewed_at: number | null;
  related_article_ids: string | null;
  article_id: number | null; url: string | null; article_title: string | null; provider: string | null; article_category: string | null;
  published_at: string | null; article_summary: string | null; article_model: string | null; comment_count: number;
};

function articleFromRow(row: IssueRow): Article | null {
  if (row.article_id === null || row.url === null || row.article_title === null || row.provider === null || row.article_category === null || row.published_at === null) return null;
  return { id: row.article_id, url: row.url, title: row.article_title, provider: row.provider, category: row.article_category,
    published_at: row.published_at, summary: row.article_summary, ai_generated: row.article_summary !== null, summary_model: row.article_model };
}

export async function savedIssues(db: D1Database, userId: number): Promise<SavedIssue[]> {
  // Pool-aware: a saved issue that has retired into the archive stays listed.
  const rows = await db.prepare(`WITH active AS (SELECT generation_id FROM issue_generation_state WHERE singleton=1),
      pool AS (
        SELECT 1 live,i.issue_id,i.cluster_key,i.title,i.category,i.updated_at,i.summary,i.summary_model,i.briefing_data
        FROM issue_generation_issues i JOIN active ON i.generation_id=active.generation_id
        UNION ALL
        SELECT 0,a.issue_id,a.cluster_key,a.title,a.category,a.updated_at,a.summary,a.summary_model,a.briefing_data
        FROM archived_issues a WHERE NOT EXISTS(SELECT 1 FROM issue_generation_issues c
          JOIN active ON c.generation_id=active.generation_id WHERE c.issue_id=a.issue_id)
      )
    SELECT pool.issue_id id,s.issue_id,pool.title,pool.category,pool.updated_at,pool.summary,pool.summary_model,pool.briefing_data,
      (SELECT json_group_array(candidate.id) FROM (SELECT articles.id FROM articles WHERE articles.category=pool.category AND articles.body IS NOT NULL
        AND ${PUBLIC_ARTICLE_FILTER} AND articles.id NOT IN (SELECT article_id FROM issue_generation_articles WHERE generation_id=(SELECT generation_id FROM active) AND cluster_key=pool.cluster_key
          UNION SELECT article_id FROM archived_issue_articles WHERE issue_id=pool.issue_id)
        ORDER BY articles.fetched_at DESC,articles.id DESC LIMIT 8) candidate) related_article_ids,
      MAX(s.saved_at) saved_at,h.last_viewed_at,a.id article_id,a.url,a.title article_title,a.provider,a.category article_category,a.published_at,
      a.summary article_summary,a.summary_model article_model,
      (SELECT COUNT(*) FROM comments c WHERE c.issue_id=pool.issue_id AND c.deleted_at IS NULL AND c.admin_hidden_at IS NULL) comment_count
    FROM saved s JOIN pool ON pool.issue_id=s.issue_id
    LEFT JOIN issue_generation_articles live_link ON pool.live=1 AND live_link.generation_id=(SELECT generation_id FROM active)
      AND live_link.cluster_key=pool.cluster_key
    LEFT JOIN archived_issue_articles archive_link ON pool.live=0 AND archive_link.issue_id=pool.issue_id
    LEFT JOIN articles a ON a.id=COALESCE(live_link.article_id,archive_link.article_id)
    LEFT JOIN home_view_cursors h ON h.user_id=s.user_id
    WHERE s.user_id=? AND s.issue_id IS NOT NULL GROUP BY pool.issue_id,a.id
    ORDER BY MAX(s.saved_at) DESC,pool.updated_at DESC,a.id ASC`).bind(userId).all<IssueRow>();
  const byIssue = new Map<number, SavedIssue>();
  const briefingByIssue = new Map<number, string | null>();
  const relatedIdsByIssue = new Map<number, number[]>();
  for (const row of rows.results) {
    let item = byIssue.get(row.id);
    if (!item) {
      item = { id: row.id, issue_id: row.issue_id, title: row.title, category: row.category, updated_at: row.updated_at,
        summary: row.summary, ai_generated: row.summary !== null, summary_model: row.summary_model,
        comment_count: row.comment_count, recommendation_interest: null, articles: [], briefing: null, updates: [], image_url: null, change_note: null,
        saved_at: row.saved_at, is_new: issueIsNew(row.updated_at, row.saved_at, row.last_viewed_at) };
      byIssue.set(row.id, item);
      briefingByIssue.set(row.id, row.briefing_data);
      relatedIdsByIssue.set(row.id, parseSourceIds(row.related_article_ids));
    }
    const article = articleFromRow(row);
    if (article) item.articles.push(article);
  }
  for (const item of byIssue.values()) {
    item.briefing = parseCachedBriefing(briefingByIssue.get(item.id), item.articles.map(article => article.id), relatedIdsByIssue.get(item.id) ?? [], item.articles, item);
  }
  const legacyRows = await db.prepare(`SELECT s.article_id,s.saved_at,a.url,a.title,a.provider,a.category,a.published_at,a.summary,a.summary_model,a.fetched_at
    FROM saved s JOIN articles a ON a.id=s.article_id WHERE s.user_id=? AND s.issue_id IS NULL ORDER BY s.saved_at DESC,a.id DESC`)
    .bind(userId).all<{ article_id: number; saved_at: number | null; url: string; title: string; provider: string; category: string; published_at: string; summary: string | null; summary_model: string | null; fetched_at: number }>();
  const legacy = legacyRows.results.map(row => {
    const article: Article = { id: row.article_id, url: row.url, title: row.title, provider: row.provider, category: row.category,
      published_at: row.published_at, summary: row.summary, ai_generated: row.summary !== null, summary_model: row.summary_model };
    return { id: row.article_id, issue_id: null, title: row.title, category: row.category, updated_at: row.fetched_at,
      summary: row.summary, ai_generated: row.summary !== null, summary_model: row.summary_model, comment_count: 0,
      recommendation_interest: null, articles: [article], briefing: null, updates: [], image_url: null, change_note: null, saved_at: row.saved_at, is_new: false };
  });
  return [...byIssue.values(), ...legacy].sort((a, b) => (b.saved_at ?? 0) - (a.saved_at ?? 0));
}

export async function savedArticles(db: D1Database, userId: number): Promise<Article[]> {
  const rows = await db.prepare(`SELECT a.id,a.url,a.title,a.provider,a.category,a.published_at,a.summary,a.summary_model
    FROM saved s JOIN articles a ON a.id=s.article_id WHERE s.user_id=? ORDER BY s.saved_at DESC,a.id DESC`)
    .bind(userId).all<Article>();
  return rows.results.map(item => ({ ...item, ai_generated: item.summary !== null }));
}

export async function toggleSavedIssue(db: D1Database, userId: number, issueId: number, save: boolean): Promise<boolean> {
  if (!save) {
    const result = await db.prepare("DELETE FROM saved WHERE user_id=? AND issue_id=?").bind(userId, issueId).run();
    return (result.meta.changes ?? 0) > 0;
  }
  const source = await db.prepare(`SELECT ia.article_id FROM issue_generation_state s JOIN issue_generation_issues i ON i.generation_id=s.generation_id
    JOIN issue_generation_articles ia ON ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key
    WHERE s.singleton=1 AND i.issue_id=? ORDER BY ia.article_id LIMIT 1`).bind(issueId).first<{ article_id: number }>();
  if (!source) return false;
  const now = Math.floor(Date.now() / 1000);
  await db.prepare(`INSERT OR IGNORE INTO saved(user_id,article_id,issue_id,saved_at)
    SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM saved WHERE user_id=? AND issue_id=?)`)
    .bind(userId, source.article_id, issueId, now, userId, issueId).run();
  return true;
}

function safeJsonAnswer(value: string | null): ThoughtRecord["q1"] {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const answer = parsed as Record<string, unknown>;
    return (answer.kind === "choice" || answer.kind === "custom") && typeof answer.value === "string"
      ? { kind: answer.kind, value: answer.value } : null;
  } catch { return null; }
}

export async function listThoughts(db: D1Database, userId: number): Promise<ThoughtRecord[]> {
  const rows = await db.prepare(`SELECT t.id,t.issue_id,t.article_id,t.q1_json,t.q2_text,t.q3_json,t.body,t.created_at,t.updated_at,
      COALESCE(i.title,a.title,'') title,i.briefing_data,
      t.thought_v2_json,t.mode,t.answers_json,t.draft_initial,t.draft_final,t.draft_source,t.draft_form,
      (SELECT json_group_array(ia.article_id) FROM issue_generation_articles ia WHERE ia.generation_id=i.generation_id AND ia.cluster_key=i.cluster_key) source_article_ids,
      (SELECT json_group_array(candidate.id) FROM (SELECT related.id FROM articles related WHERE related.category=i.category AND related.body IS NOT NULL
        AND related.id NOT IN (SELECT article_id FROM issue_generation_articles WHERE generation_id=i.generation_id AND cluster_key=i.cluster_key)
        ORDER BY related.fetched_at DESC,related.id DESC LIMIT 8) candidate) related_article_ids
      FROM thoughts t
    LEFT JOIN issue_generation_state state ON state.singleton=1
    LEFT JOIN issue_generation_issues i ON i.generation_id=state.generation_id AND i.issue_id=t.issue_id
    LEFT JOIN articles a ON a.id=t.article_id WHERE t.user_id=? AND (t.mode IS NULL OR t.mode<>'skipped')
    ORDER BY COALESCE(t.updated_at,t.created_at) DESC,t.id DESC LIMIT 100`)
    .bind(userId).all<Omit<ThoughtRecord, "q1" | "q3" | "q2_text" | "thought_v2" | "updated_at" | "q1_options" | "q3_options" | "is_private" | "answers"> & { q1_json: string | null; q2_text: string | null; q3_json: string | null; thought_v2_json: string | null; updated_at: number | null; briefing_data: string | null; source_article_ids: string | null; related_article_ids: string | null; answers_json: string | null; mode: string | null; draft_initial: string | null; draft_final: string | null; draft_source: string | null; draft_form: number | null }>();
  return rows.results.map(row => {
    const briefing = parseCachedBriefing(row.briefing_data, parseSourceIds(row.source_article_ids), parseSourceIds(row.related_article_ids));
    return { id: row.id, issue_id: row.issue_id, article_id: row.article_id, title: row.title,
      body: row.body, created_at: row.created_at, q2_text: row.q2_text,
      q1: safeJsonAnswer(row.q1_json), q3: safeJsonAnswer(row.q3_json),
      thought_v2: parseThoughtFlowData(row.thought_v2_json),
      q1_options: briefing?.perspectives.map(item => item.keyword) ?? [],
      q3_options: briefing?.concerns ?? [],
      updated_at: row.updated_at ?? row.created_at, is_private: true,
      mode: row.mode, answers: safeJsonObject(row.answers_json),
      draft_initial: row.draft_initial, draft_final: row.draft_final, draft_source: row.draft_source, draft_form: row.draft_form };
  });
}

function safeJsonObject(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

function parseSourceIds(value: string | null): number[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every(id => Number.isSafeInteger(id) && id > 0) ? parsed as number[] : [];
  } catch { return []; }
}

async function thoughtContext(db: D1Database, issueId: number): Promise<{ articleId: number | null; title: string; keywords: string[]; concerns: string[]; thoughtStartIssues: string[] | null } | null> {
  // Use the public issue resolver so private thoughts follow the same live,
  // archived, and published team issue pools as GET /v1/issues/:id.
  const issue = await getIssue(db, issueId);
  if (!issue) return null;
  return {
    articleId: issue.articles[0]?.id ?? null,
    title: issue.title,
    keywords: issue.briefing?.perspectives.map(item => item.keyword) ?? [],
    concerns: issue.briefing?.concerns ?? [],
    thoughtStartIssues: issue.briefing?.thought_start?.issues ?? null,
  };
}

export async function createThought(db: D1Database, userId: number, value: Record<string, unknown>): Promise<ThoughtRecord | { id: number; mode: "skipped" } | "invalid" | "not_found"> {
  const issueId = value.issue_id;
  if (!Number.isSafeInteger(issueId) || Number(issueId) <= 0) return "invalid";
  const context = await thoughtContext(db, Number(issueId));
  if (!context) return "not_found";
  if (Object.hasOwn(value, "mode") && !Object.hasOwn(value, "thought_v2")) {
    const demo = validateDemoThoughtInput(value);
    if (!demo) return "invalid";
    const now = Math.floor(Date.now() / 1000);
    const inserted = await db.prepare(`INSERT INTO thoughts(user_id,article_id,issue_id,body,created_at,updated_at,mode,answers_json,draft_initial,draft_final,draft_source,draft_form)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
      .bind(userId, context.articleId, Number(issueId), demo.draft_final ?? "", now, now, demo.mode,
        demo.answers ? JSON.stringify(demo.answers) : null, demo.draft_initial, demo.draft_final, demo.draft_source, demo.draft_form)
      .first<{ id: number }>();
    if (demo.mode === "skipped") return { id: inserted?.id ?? 0, mode: "skipped" };
    return (await listThoughts(db, userId)).find(record => record.id === inserted?.id) ?? "not_found";
  }
  if (Object.hasOwn(value, "thought_v2")) {
    // Demo alignment: the same save may carry the mode and draft provenance
    // (comment_draft|private), which the activity list reads back. Unknown keys
    // are still rejected so a typo cannot silently drop a field.
    const extra = ["draft_final", "draft_form", "draft_initial", "draft_source", "mode"];
    const keys = Object.keys(value).filter(key => key !== "issue_id" && key !== "thought_v2");
    if (keys.some(key => !extra.includes(key))) return "invalid";
    const mode = value.mode;
    if (mode !== undefined && mode !== "comment_draft" && mode !== "private") return "invalid";
    const draftSource = value.draft_source;
    if (draftSource !== undefined && draftSource !== null && draftSource !== "ai" && draftSource !== "template") return "invalid";
    const draftForm = value.draft_form;
    if (draftForm !== undefined && draftForm !== null
      && !(Number.isSafeInteger(draftForm) && Number(draftForm) >= 1 && Number(draftForm) <= 5)) return "invalid";
    const draftInitial = value.draft_initial;
    const draftFinal = value.draft_final;
    if (draftInitial !== undefined && draftInitial !== null && (typeof draftInitial !== "string" || Array.from(draftInitial).length > 1000)) return "invalid";
    if (draftFinal !== undefined && draftFinal !== null && (typeof draftFinal !== "string" || Array.from(draftFinal).length > 1000)) return "invalid";
    const thoughtV2 = validateThoughtFlowData(value.thought_v2, context.thoughtStartIssues);
    if (!thoughtV2) return "invalid";
    const now = Math.floor(Date.now() / 1000);
    const q3Value = thoughtV2.answers.step3.keywords.find(item => item !== THOUGHT_UNSURE) ?? THOUGHT_UNSURE;
    const result = await db.prepare(`INSERT INTO thoughts(user_id,article_id,issue_id,body,created_at,q1_json,q2_text,q3_json,updated_at,thought_v2_json,mode,answers_json,draft_initial,draft_final,draft_source,draft_form)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`)
      .bind(userId, context.articleId, Number(issueId), thoughtV2.draft, now,
        JSON.stringify(thoughtV2.answers.step1), thoughtV2.answers.step2.text,
        JSON.stringify({ kind: "choice", value: q3Value }), now, JSON.stringify(thoughtV2),
        typeof mode === "string" ? mode : null, JSON.stringify(thoughtV2.answers),
        typeof draftInitial === "string" ? draftInitial : thoughtV2.draft,
        typeof draftFinal === "string" ? draftFinal : thoughtV2.draft,
        typeof draftSource === "string" ? draftSource : null,
        Number.isSafeInteger(draftForm) ? Number(draftForm) : null)
      .first<{ id: number }>();
    const records = await listThoughts(db, userId);
    return records.find(record => record.id === result?.id) ?? "not_found";
  }
  const thought = validateThoughtInput(value, Number(issueId), context.keywords, context.concerns, null);
  if (!thought) return "invalid";
  const now = Math.floor(Date.now() / 1000);
  const result = await db.prepare(`INSERT INTO thoughts(user_id,article_id,issue_id,body,created_at,q1_json,q2_text,q3_json,updated_at,thought_v2_json)
    VALUES(?,?,?,?,?,?,?,?,?,NULL) RETURNING id`)
    .bind(userId, context.articleId, thought.issue_id, thought.q2_text, now, JSON.stringify(thought.q1), thought.q2_text, JSON.stringify(thought.q3), now)
    .first<{ id: number }>();
  const records = await listThoughts(db, userId);
  return records.find(record => record.id === result?.id) ?? "not_found";
}

export async function updateThought(db: D1Database, userId: number, thoughtId: number, value: Record<string, unknown>): Promise<ThoughtRecord | "invalid" | "not_found"> {
  const current = await db.prepare("SELECT issue_id,article_id,q3_json,thought_v2_json FROM thoughts WHERE id=? AND user_id=?").bind(thoughtId, userId)
    .first<{ issue_id: number | null; article_id: number | null; q3_json: string | null; thought_v2_json: string | null }>();
  if (!current) return "not_found";
  if (Object.hasOwn(value, "thought_v2")) {
    if (current.issue_id === null || value.issue_id !== current.issue_id || Object.keys(value).sort().join(",") !== "issue_id,thought_v2") return "invalid";
    const context = await thoughtContext(db, current.issue_id);
    if (!context) return "not_found";
    const thoughtV2 = validateThoughtFlowData(value.thought_v2, context.thoughtStartIssues);
    if (!thoughtV2) return "invalid";
    const now = Math.floor(Date.now() / 1000);
    const q3Value = thoughtV2.answers.step3.keywords.find(item => item !== THOUGHT_UNSURE) ?? THOUGHT_UNSURE;
    await db.prepare(`UPDATE thoughts SET body=?,q1_json=?,q2_text=?,q3_json=?,thought_v2_json=?,updated_at=? WHERE id=? AND user_id=?`)
      .bind(thoughtV2.draft, JSON.stringify(thoughtV2.answers.step1), thoughtV2.answers.step2.text,
        JSON.stringify({ kind: "choice", value: q3Value }), JSON.stringify(thoughtV2), now, thoughtId, userId).run();
    return (await listThoughts(db, userId)).find(record => record.id === thoughtId) ?? "not_found";
  }
  if (current.thought_v2_json !== null) return "invalid";
  if (current.issue_id === null && typeof value.body === "string") {
    if (!value.body.trim() || Array.from(value.body).length > 1000) return "invalid";
    const updated = await db.prepare("UPDATE thoughts SET body=?,updated_at=?,thought_v2_json=NULL WHERE id=? AND user_id=? AND thought_v2_json IS NULL")
      .bind(value.body.trim(), Math.floor(Date.now() / 1000), thoughtId, userId).run();
    if ((updated.meta.changes ?? 0) !== 1) return "invalid";
  } else {
    if (value.issue_id !== current.issue_id) return "invalid";
    const context = current.issue_id === null ? null : await thoughtContext(db, current.issue_id);
    if (!context) return "not_found";
    const storedQ3 = safeJsonAnswer(current.q3_json);
    const thought = validateThoughtInput(value, current.issue_id!, context.keywords, context.concerns, storedQ3?.kind === "choice" ? storedQ3.value : null);
    if (!thought) return "invalid";
    const now = Math.floor(Date.now() / 1000);
    const updated = await db.prepare(`UPDATE thoughts SET body=?,q1_json=?,q2_text=?,q3_json=?,updated_at=?,thought_v2_json=NULL
      WHERE id=? AND user_id=? AND thought_v2_json IS NULL`)
      .bind(thought.q2_text, JSON.stringify(thought.q1), thought.q2_text, JSON.stringify(thought.q3), now, thoughtId, userId).run();
    if ((updated.meta.changes ?? 0) !== 1) return "invalid";
  }
  return (await listThoughts(db, userId)).find(record => record.id === thoughtId) ?? "not_found";
}

export async function deleteThought(db: D1Database, userId: number, thoughtId: number): Promise<boolean> {
  const result = await db.prepare("DELETE FROM thoughts WHERE id=? AND user_id=?").bind(thoughtId, userId).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function myComments(db: D1Database, userId: number): Promise<ActivityComment[]> {
  const rows = await db.prepare(`SELECT c.id,c.issue_id,c.article_id,c.parent_id,c.body,c.created_at,c.edited_at,a.title article_title,
      COALESCE(i.title,a.title) issue_title,
      (SELECT COUNT(*) FROM comment_reactions r WHERE r.comment_id=c.id) reaction_count,
      EXISTS(SELECT 1 FROM comment_reactions r WHERE r.comment_id=c.id AND r.user_id=?) reacted,
      (SELECT COUNT(*) FROM comments r WHERE r.parent_id=c.id AND r.deleted_at IS NULL AND r.admin_hidden_at IS NULL) reply_count
    FROM comments c JOIN articles a ON a.id=c.article_id
    LEFT JOIN issue_generation_state state ON state.singleton=1
    LEFT JOIN issue_generation_issues i ON i.generation_id=state.generation_id AND i.issue_id=c.issue_id
    WHERE c.user_id=? AND c.deleted_at IS NULL ORDER BY c.created_at DESC,c.id DESC LIMIT 100`)
    .bind(userId, userId).all<Omit<ActivityComment, "reacted"> & { reacted: number | boolean }>();
  // SQLite EXISTS yields 0/1; the contract (and the app model) is a boolean.
  return rows.results.map(row => ({ ...row, reacted: Boolean(row.reacted) }));
}
