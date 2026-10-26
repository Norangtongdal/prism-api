export const CATEGORIES = ["정치", "경제", "사회", "기술", "문화"] as const;
export type Category = typeof CATEGORIES[number];
export type Env = Cloudflare.Env & { NAVER_CLIENT_ID?: string; NAVER_CLIENT_SECRET?: string; KAKAO_REST_KEY?: string };
export type Article = { id: number; url: string; title: string; provider: string; category: string; published_at: string };
