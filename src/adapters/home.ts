import type { Article, Category, HomeFeed, HomeIssue } from "../types";
import { ACTIVE_CATEGORIES, isActiveCategory } from "../types";
import { listTeamIssues } from "./admin";

// Constant list (no user input), inlined into the feed SQL.
const ACTIVE_SQL = ACTIVE_CATEGORIES.map(category => `'${category}'`).join(",");

const HOME_PAGE_SIZE = 20;

type IssueRow = {
  issue_id: number;
  cluster_key: string;
  issue_title: string;
  issue_category: Category;
  issue_updated_at: number;
  issue_summary: string | null;
  issue_model: string | null;
  interest_match: number;
  article_id: number;
  url: string;
  title: string;
  provider: string;
  category: string;
  published_at: string;
  article_summary: string | null;
  article_model: string | null;
  comment_count: number;
  pinned_position: number | null;
};

type CursorRow = { last_viewed_at: number };
type CountRow = { count: number };
type InterestRow = { category: Category };

export async function homeFeed(
  db: D1Database,
  userId: number | null,
  guestSince: number | null,
  category: string,
  sort: "recommended" | "newest",
  offset: number,
  snapshotAt: number,
  personalized: boolean,
  teamOnly = false,
): Promise<HomeFeed> {
  const [cursor, interests] = await Promise.all([
    userId === null
      ? Promise.resolve(null)
      : db.prepare("SELECT last_viewed_at FROM home_view_cursors WHERE user_id=?")
        .bind(userId).first<CursorRow>(),
    userId === null
      ? Promise.resolve({ results: [] as InterestRow[] })
      : db.prepare("SELECT category FROM interests WHERE user_id=?")
        .bind(userId).all<InterestRow>(),
  ]);
  const lastHomeViewAt = userId === null ? guestSince : cursor?.last_viewed_at ?? null;
  const matchedInterests = interests.results.map(row => row.category);
  // Personalization is an account opt-out that only changes interest-based
  // ordering and the interest reason. `추천순`/`최신순` themselves are untouched:
  // with personalization off, 추천순 falls back to the plain recency order.
  const personalizedSort = sort === "recommended" && personalized;
  // Team-only demo mode pages the team issues directly; the crawl-inclusive
  // feed keeps loading them on the first page only, as before.
  const [count, teamIssues, pins] = await Promise.all([
    countNewIssues(db, lastHomeViewAt, teamOnly),
    teamOnly || offset === 0 ? listTeamIssues(db) : Promise.resolve([]),
    db.prepare("SELECT issue_id,pinned_position FROM issue_admin_state WHERE pinned_position IS NOT NULL")
      .all<{ issue_id: number; pinned_position: number }>(),
  ]);
  const rows = teamOnly ? [] : await fetchHomePage(db, userId, category, personalizedSort, offset);
  // The reason depends on the personalization setting, not on the sort: `최신순`
  // still labels an interest-matched issue, but opting out removes the reason.
  const issues = groupHomeRows(rows, matchedInterests, personalized);
  for (const team of teamIssues) {
    if ((category && team.category !== category) || !isActiveCategory(team.category)) continue;
    const commentCount = await db.prepare("SELECT COUNT(*) AS count FROM comments WHERE issue_id=? AND deleted_at IS NULL AND admin_hidden_at IS NULL")
      .bind(team.id).first<CountRow>();
    issues.push({
      id: team.id, title: team.title, category: team.category, updated_at: team.updated_at,
      summary: team.summary, ai_generated: false, summary_model: null, comment_count: commentCount?.count ?? 0,
      recommendation_interest: personalized && matchedInterests.includes(team.category) ? team.category : null,
      articles: team.sources.map(source => ({
        id: source.article_id, url: source.url, title: source.title, provider: source.provider,
        category: team.category, published_at: source.published_at, summary: null,
        ai_generated: false, summary_model: null, attribution: source.attribution,
      })),
      kind: "team", body: team.body, image_url: team.image_url,
      image_attribution: team.image_attribution, thought_chips: team.thought_chips,
    });
  }
  const pinOrder = new Map(pins.results.map(row => [row.issue_id,row.pinned_position]));
  issues.sort((a, b) => (pinOrder.has(a.id) ? 0 : 1) - (pinOrder.has(b.id) ? 0 : 1)
    || (pinOrder.get(a.id) ?? 0) - (pinOrder.get(b.id) ?? 0)
    || (personalizedSort ? Number(b.recommendation_interest !== null) - Number(a.recommendation_interest !== null) : 0)
    || b.updated_at - a.updated_at || b.id - a.id);
  if (teamOnly) {
    return {
      items: issues.slice(offset, offset + HOME_PAGE_SIZE),
      new_issue_count: count,
      last_home_view_at: lastHomeViewAt,
      snapshot_at: snapshotAt,
      interests: matchedInterests,
      has_more: issues.length > offset + HOME_PAGE_SIZE,
    };
  }
  const hasMore = issues.length > HOME_PAGE_SIZE;
  return {
    items: issues.slice(0, HOME_PAGE_SIZE),
    new_issue_count: count,
    last_home_view_at: lastHomeViewAt,
    snapshot_at: snapshotAt,
    interests: matchedInterests,
    has_more: hasMore,
  };
}

export async function countNewIssues(db: D1Database, since: number | null, teamOnly = false): Promise<number> {
  if (since === null) return 0;
  if (teamOnly) {
    const teamRow = await db.prepare(`SELECT COUNT(*) AS count FROM team_issues team
      WHERE team.status='published' AND team.category IN (${ACTIVE_SQL}) AND team.updated_at>?`)
      .bind(since).first<CountRow>();
    return teamRow?.count ?? 0;
  }
  const row = await db.prepare(`SELECT COUNT(*) AS count FROM (
    SELECT issue.updated_at FROM issue_generation_state state
      JOIN issue_generation_issues issue ON issue.generation_id=state.generation_id
      LEFT JOIN issue_admin_state hidden ON hidden.issue_id=issue.issue_id
      WHERE state.singleton=1 AND hidden.hidden_at IS NULL AND issue.category IN (${ACTIVE_SQL})
    UNION ALL
    SELECT a.updated_at FROM archived_issues a LEFT JOIN issue_admin_state hidden ON hidden.issue_id=a.issue_id
      WHERE hidden.hidden_at IS NULL AND a.category IN (${ACTIVE_SQL}) AND NOT EXISTS(SELECT 1 FROM issue_generation_state s
      JOIN issue_generation_issues c ON c.generation_id=s.generation_id WHERE s.singleton=1 AND c.issue_id=a.issue_id)
    UNION ALL
    SELECT team.updated_at FROM team_issues team WHERE team.status='published' AND team.category IN (${ACTIVE_SQL})
  ) pool WHERE pool.updated_at>?`).bind(since).first<CountRow>();
  return row?.count ?? 0;
}

export async function advanceHomeView(db: D1Database, userId: number, viewedAt: number): Promise<number> {
  await db.prepare(`INSERT INTO home_view_cursors(user_id,last_viewed_at) VALUES(?,?)
    ON CONFLICT(user_id) DO UPDATE SET last_viewed_at=MAX(home_view_cursors.last_viewed_at,excluded.last_viewed_at)`)
    .bind(userId, viewedAt).run();
  const row = await db.prepare("SELECT last_viewed_at FROM home_view_cursors WHERE user_id=?")
    .bind(userId).first<CursorRow>();
  return row?.last_viewed_at ?? viewedAt;
}

async function fetchHomePage(
  db: D1Database,
  userId: number | null,
  category: string,
  personalizedSort: boolean,
  offset: number,
): Promise<IssueRow[]> {
  const ordered = personalizedSort ? 1 : 0;
  const result = await db.prepare(`WITH active AS (SELECT generation_id FROM issue_generation_state WHERE singleton=1),
      pool AS (
        SELECT 1 live,issue.issue_id,issue.cluster_key,issue.title issue_title,issue.category issue_category,
          issue.updated_at issue_updated_at,issue.summary issue_summary,issue.summary_model issue_model,
          adm.pinned_position,
          CASE WHEN EXISTS(SELECT 1 FROM interests interest
            WHERE interest.user_id=? AND interest.category=issue.category) THEN 1 ELSE 0 END interest_match
        FROM issue_generation_state state
        JOIN issue_generation_issues issue ON issue.generation_id=state.generation_id
        LEFT JOIN issue_admin_state adm ON adm.issue_id=issue.issue_id
        WHERE state.singleton=1 AND adm.hidden_at IS NULL AND (?='' OR issue.category=?) AND issue.category IN (${ACTIVE_SQL})
        UNION ALL
        SELECT 0 live,a.issue_id,a.cluster_key,a.title,a.category,a.updated_at,a.summary,a.summary_model,adm.pinned_position,
          CASE WHEN EXISTS(SELECT 1 FROM interests interest
            WHERE interest.user_id=? AND interest.category=a.category) THEN 1 ELSE 0 END interest_match
        FROM archived_issues a LEFT JOIN issue_admin_state adm ON adm.issue_id=a.issue_id
        WHERE adm.hidden_at IS NULL AND (?='' OR a.category=?) AND a.category IN (${ACTIVE_SQL}) AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c
          JOIN active ON c.generation_id=active.generation_id WHERE c.issue_id=a.issue_id)
      ),
      selected AS (
        SELECT * FROM pool
        ORDER BY CASE WHEN pinned_position IS NULL THEN 1 ELSE 0 END,pinned_position,
          CASE WHEN ?=1 THEN interest_match ELSE 0 END DESC,
         issue_updated_at DESC,issue_id DESC
        LIMIT ? OFFSET ?
      )
    SELECT selected.*,
      article.id article_id,article.url,article.title,article.provider,article.category,
      article.published_at,article.summary article_summary,article.summary_model article_model,
      (SELECT COUNT(*) FROM comments comment WHERE comment.admin_hidden_at IS NULL AND comment.deleted_at IS NULL AND comment.article_id IN
        (SELECT link.article_id FROM issue_generation_articles link
          WHERE link.generation_id=(SELECT generation_id FROM active) AND link.cluster_key=selected.cluster_key AND selected.live=1
         UNION ALL SELECT link.article_id FROM archived_issue_articles link
          WHERE link.issue_id=selected.issue_id AND selected.live=0)) comment_count
    FROM selected
    LEFT JOIN issue_generation_articles live_link ON selected.live=1 AND live_link.generation_id=(SELECT generation_id FROM active)
      AND live_link.cluster_key=selected.cluster_key
    LEFT JOIN archived_issue_articles archive_link ON selected.live=0 AND archive_link.issue_id=selected.issue_id
    JOIN articles article ON article.id=COALESCE(live_link.article_id,archive_link.article_id)
    ORDER BY CASE WHEN selected.pinned_position IS NULL THEN 1 ELSE 0 END,selected.pinned_position,
      CASE WHEN ?=1 THEN selected.interest_match ELSE 0 END DESC,
      selected.issue_updated_at DESC,selected.issue_id DESC,article.id ASC`)
    .bind(userId ?? 0, category, category, userId ?? 0, category, category, ordered, HOME_PAGE_SIZE + 1, offset, ordered)
    .all<IssueRow>();
  return result.results;
}

function groupHomeRows(rows: IssueRow[], interests: Category[], personalized: boolean): HomeIssue[] {
  const issues = new Map<number, HomeIssue>();
  for (const row of rows) {
    let issue = issues.get(row.issue_id);
    if (!issue) {
      const recommendationInterest = personalized && row.interest_match === 1 ? row.issue_category : null;
      issue = {
        id: row.issue_id,
        title: row.issue_title,
        category: row.issue_category,
        updated_at: row.issue_updated_at,
        summary: row.issue_summary,
        ai_generated: row.issue_summary !== null,
        summary_model: row.issue_model,
        comment_count: row.comment_count,
        recommendation_interest: interests.includes(row.issue_category) ? recommendationInterest : null,
        articles: [],
      };
      issues.set(issue.id, issue);
    }
    issue.articles.push(articleFromRow(row));
  }
  return [...issues.values()];
}

function articleFromRow(row: IssueRow): Article {
  return {
    id: row.article_id,
    url: row.url,
    title: row.title,
    provider: row.provider,
    category: row.category,
    published_at: row.published_at,
    summary: row.article_summary,
    ai_generated: row.article_summary !== null,
    summary_model: row.article_model,
  };
}
