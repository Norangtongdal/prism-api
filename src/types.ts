export const CATEGORIES = ["정치", "경제", "사회", "국제", "IT과학", "문화", "생활", "스포츠"] as const;
export type Category = typeof CATEGORIES[number];
export type Env = Cloudflare.Env;
export type Article = { id: number; url: string; title: string; provider: string; category: string; published_at: string; summary: string | null; ai_generated: boolean; summary_model: string | null };
