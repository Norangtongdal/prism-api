declare namespace Cloudflare {
  interface Env {
    OPENROUTER_API_KEY?: string;
    OPENROUTER_MODEL: string;
    OPENROUTER_FALLBACK_MODELS: string;
    /** Per-task demo models (DEC: OpenRouter로 Claude). Unset falls back to
     *  OPENROUTER_MODEL / OPENROUTER_FALLBACK_MODELS. */
    OPENROUTER_DRAFT_MODEL?: string;
    OPENROUTER_DRAFT_FALLBACK_MODELS?: string;
    OPENROUTER_MAP_MODEL?: string;
    OPENROUTER_MAP_FALLBACK_MODELS?: string;
    DB: D1Database;
    PRISM_CORS_ORIGIN: string;
    ARTICLE_BODY_RETENTION_DAYS: string;
    // Non-secret demo switch. "1" makes the public discovery lists
    // (/v1/home, /v1/issues, /v1/articles and /v1/articles/{id}/perspectives)
    // show only published team issues and their source articles. Unset or any
    // other value keeps the crawl-inclusive feed. Detail, user-owned history
    // and admin routes are unaffected.
    PUBLIC_TEAM_ONLY?: string;
    // Optional monthly AI budget cap in USD micros (e.g. "20000000" = $20).
    // Unset, empty, or zero means unlimited: reservations skip the cap check.
    // Deliberately absent from wrangler.jsonc.
    SUMMARY_MONTHLY_CAP_MICROS?: string;
    // Non-secret latest published app version (e.g. "0.2.6") returned by
    // GET /v1/app/version. Operators bump it in wrangler.jsonc vars per release.
    LATEST_APP_VERSION?: string;
    // Absent from wrangler.jsonc on purpose: the archive backfill trigger
    // stays inert in production even if the unregistered cron were added.
    // Local verification passes `--var PRISM_BACKFILL_LOCAL:1`.
    PRISM_BACKFILL_LOCAL?: string;
    ADMIN_TOKEN?: string;
  }
}
