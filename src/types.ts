export const CATEGORIES = ["정치", "사회", "경제", "국제", "환경", "과학·기술", "교육", "문화"] as const;
export type Category = typeof CATEGORIES[number];
/** Categories the app shows and the crawler collects (DEC-261202-active-categories).
 *  The full list above stays valid for stored rows and older clients. */
export const ACTIVE_CATEGORIES = ["사회", "과학·기술", "교육"] as const satisfies readonly Category[];
export const isActiveCategory = (value: string): boolean => (ACTIVE_CATEGORIES as readonly string[]).includes(value);
export type Env = Cloudflare.Env & { E2E_MODE?: string; OPENROUTER_BASE_URL?: string };
/** Non-secret demo switch: "1" limits the public discovery lists to published
 *  team issues and their source articles. Any other value keeps the normal
 *  crawl-inclusive feed; detail, user-owned history and admin routes are
 *  unaffected, so old links and QR codes keep resolving. */
export const isTeamOnlyFeed = (env: Env): boolean => env.PUBLIC_TEAM_ONLY === "1";
export type Article = { id: number; url: string; title: string; provider: string; category: string; published_at: string; summary: string | null; ai_generated: boolean; summary_model: string | null; attribution?: string; image_url?: string | null; video_url?: string | null };
// Derived AI rewrite (DEC-261116-article-rewrite-pipeline-4a7e): the report is
// generated from the 10%-removed copy, the body from report + cleaned original.
// The crawled `body` itself is never part of a public response.
export type ArticleReport = { summary: string; key_points: string[]; context: string; unconfirmed: string[] };
export type ArticleRewrite = { report: ArticleReport; body: string[]; model: string; created_at: number; removed_sentences: number; eligible_sentences: number };
export type ArticleDetail = Article & { rewrite: ArticleRewrite | null };
export type BriefingPerspective = { name: string; keyword: string; claim: string; evidence: string; alternative: string | null; source_ref: number };
export type BriefingImpact = { situation: string; change: string; worry: string; unknown: string };
export type ImpactEvidence = {
  situation: string; kind: "editorial" | "source_attributed";
  source_refs: number[]; change_refs: number[]; worry_refs: number[]; unknown_refs: number[];
};
export type BriefingThoughtStartClue = { label: string; desc?: string };
export type BriefingThoughtStart = { question: string; issues: string[]; clues?: BriefingThoughtStartClue[] };
export type BriefingData = {
  input_source_ids?: number[] | null;
  body: string[];
  unconfirmed: string[];
  perspectives: BriefingPerspective[];
  concerns: string[];
  related: Article[];
  question?: string | null;
  facts?: string[] | null;
  fact_titles?: string[];
  related_reasons?: { id: number; reason: string }[];
  impacts?: BriefingImpact[] | null;
  impact_evidence?: ImpactEvidence[];
  thought_start: BriefingThoughtStart | null;
};
export type HomeIssue = {
  id: number;
  title: string;
  category: Category;
  updated_at: number;
  summary: string | null;
  ai_generated: boolean;
  summary_model: string | null;
  comment_count: number;
  recommendation_interest: Category | null;
  articles: Article[];
  kind?: "team";
  body?: string;
  image_url?: string | null;
  image_attribution?: string | null;
  thought_chips?: { important: string[]; opposing_concerns: string[] };
};
export type HomeFeed = {
  items: HomeIssue[];
  new_issue_count: number;
  last_home_view_at: number | null;
  snapshot_at: number;
  interests: Category[];
  has_more: boolean;
};
