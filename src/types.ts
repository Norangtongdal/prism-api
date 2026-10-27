export const CATEGORIES = ["정치", "사회", "경제", "국제", "환경", "과학·기술", "교육", "문화"] as const;
export type Category = typeof CATEGORIES[number];
export type Env = Cloudflare.Env;
export type Article = { id: number; url: string; title: string; provider: string; category: string; published_at: string; summary: string | null; ai_generated: boolean; summary_model: string | null };
