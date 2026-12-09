import { listTeamIssues } from "./admin";

type EventRow = { issue_id: number | null; step: string; n: number };
type CommentRow = { issue_id: number | null; total: number; hidden: number; deleted: number; from_draft: number; draft_edited: number };
type ModeRow = { issue_id: number | null; mode: string; n: number };
type SourceRow = { issue_id: number | null; draft_source: string | null; draft_form: number | null; n: number };
type AnswerRow = { issue_id: number | null; answers_json: string | null };
type AnalysisRow = { issue_id: number; analyzed_at: number; result: string };

export type AdminOverview = {
  users: number;
  active: number;
  issues: Array<{
    id: number; title: string; category: string;
    funnel: { briefing: number; thought: number; comment: number; map: number };
    comments: { total: number; hidden: number; deleted: number; fromDraft: number; draftEdited: number };
    modes: Array<{ mode: string; n: number }>;
    sources: Array<{ source: string; form: number | null; n: number }>;
    s1: Record<string, number>;
    map: { analyzedAt: number; groups: Array<{ id: string; name: string; count: number; claim: string }> } | null;
  }>;
  now: number;
};

/** Demo admin overview: metrics, step funnel, step-1 distribution, draft
 *  source/form and the latest opinion-map state for every team issue. */
export async function adminOverview(db: D1Database): Promise<AdminOverview> {
  const statements = [
    db.prepare("SELECT COUNT(*) AS n FROM users"),
    db.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM app_events WHERE created_at>?").bind(Math.floor(Date.now() / 1000) - 600),
    db.prepare("SELECT issue_id,step,COUNT(DISTINCT user_id) AS n FROM app_events WHERE action='enter' AND issue_id IS NOT NULL GROUP BY issue_id,step"),
    db.prepare(`SELECT issue_id,COUNT(*) AS total,
      SUM(CASE WHEN admin_hidden_at IS NOT NULL AND deleted_at IS NULL THEN 1 ELSE 0 END) AS hidden,
      SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS deleted,
      SUM(CASE WHEN from_draft=1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS from_draft,
      SUM(CASE WHEN from_draft=1 AND draft_edited=1 AND deleted_at IS NULL THEN 1 ELSE 0 END) AS draft_edited
      FROM comments WHERE issue_id IS NOT NULL GROUP BY issue_id`),
    db.prepare("SELECT issue_id,mode,COUNT(*) AS n FROM thoughts WHERE mode IS NOT NULL GROUP BY issue_id,mode"),
    db.prepare("SELECT issue_id,draft_source,draft_form,COUNT(*) AS n FROM thoughts WHERE mode IS NOT NULL AND mode<>'skipped' GROUP BY issue_id,draft_source,draft_form"),
    db.prepare("SELECT issue_id,answers_json FROM thoughts WHERE answers_json IS NOT NULL"),
    db.prepare("SELECT issue_id,analyzed_at,result FROM opinion_map_analyses"),
  ];
  const [users, active, events, comments, modes, sources, answers, analyses] = (await db.batch(statements)).map(result => result.results) as [Array<{ n: number }>, Array<{ n: number }>, EventRow[], CommentRow[], ModeRow[], SourceRow[], AnswerRow[], AnalysisRow[]];
  const issues = await listTeamIssues(db, true);
  const by = <T extends { issue_id: number | null }>(rows: T[], id: number): T[] => rows.filter(row => row.issue_id === id);
  return {
    users: users[0]?.n ?? 0,
    active: active[0]?.n ?? 0,
    now: Math.floor(Date.now() / 1000),
    issues: issues.map(issue => {
      const funnel = { briefing: 0, thought: 0, comment: 0, map: 0 };
      for (const row of by(events, issue.id)) if (row.step in funnel) funnel[row.step as keyof typeof funnel] = row.n;
      const counts = by(comments, issue.id)[0];
      const s1: Record<string, number> = {};
      for (const row of by(answers, issue.id)) {
        let value = "직접 입력";
        try {
          const parsed = JSON.parse(row.answers_json ?? "null") as { step1?: { kind?: string; value?: string; clue?: number } } | null;
          if (parsed?.step1?.value) value = parsed.step1.value;
          else if (parsed?.step1?.kind === "custom") value = "직접 입력";
        } catch { /* unreadable answers are counted as free text */ }
        s1[value] = (s1[value] ?? 0) + 1;
      }
      const analysis = by(analyses, issue.id)[0];
      let map: AdminOverview["issues"][number]["map"] = null;
      if (analysis) {
        try {
          const parsed = JSON.parse(analysis.result) as { groups?: Array<{ id: string; name: string; comment_ids: number[]; core_claim: string }> };
          map = {
            analyzedAt: analysis.analyzed_at,
            groups: (parsed.groups ?? []).map(group => ({ id: group.id, name: group.name, count: group.comment_ids.length, claim: group.core_claim })),
          };
        } catch { map = null; }
      }
      return {
        id: issue.id, title: issue.title, category: issue.category, funnel,
        comments: { total: counts?.total ?? 0, hidden: counts?.hidden ?? 0, deleted: counts?.deleted ?? 0, fromDraft: counts?.from_draft ?? 0, draftEdited: counts?.draft_edited ?? 0 },
        modes: by(modes, issue.id).map(row => ({ mode: row.mode, n: row.n })),
        sources: by(sources, issue.id).map(row => ({ source: row.draft_source ?? "unknown", form: row.draft_form, n: row.n })),
        s1, map,
      };
    }),
  };
}
