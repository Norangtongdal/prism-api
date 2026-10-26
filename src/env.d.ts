declare namespace Cloudflare {
  interface Env {
    OPENROUTER_API_KEY?: string;
    OPENROUTER_MODEL: string;
    OPENROUTER_FALLBACK_MODELS: string;
    DB: D1Database;
    PRISM_CORS_ORIGIN: string;
    ARTICLE_BODY_RETENTION_DAYS: string;
  }
}
