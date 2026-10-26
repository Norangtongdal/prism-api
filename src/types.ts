export const CATEGORIES = ["정치", "경제", "사회", "국제", "IT과학", "문화", "생활", "스포츠"] as const;
export type Category = typeof CATEGORIES[number];
export type Env = Cloudflare.Env & { NAVER_CLIENT_ID?: string; NAVER_CLIENT_SECRET?: string; KAKAO_REST_KEY?: string };
export type Article = { id: number; url: string; title: string; provider: string; category: string; published_at: string };
