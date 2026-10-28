export const CATEGORIES = ["정치", "사회", "경제", "국제", "환경", "과학·기술", "교육", "문화"] as const;
export type Category = typeof CATEGORIES[number];
export type Env = Cloudflare.Env;
export type Article = { id: number; url: string; title: string; provider: string; category: string; published_at: string; summary: string | null; ai_generated: boolean; summary_model: string | null };
export type BriefingPerspective = { name: string; keyword: string; claim: string; evidence: string; alternative: string | null; source_ref: number };
export type BriefingData = { body: string[]; unconfirmed: string[]; perspectives: BriefingPerspective[]; related: Article[] };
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
};
export type HomeFeed = {
  items: HomeIssue[];
  new_issue_count: number;
  last_home_view_at: number | null;
  snapshot_at: number;
  interests: Category[];
  has_more: boolean;
};
