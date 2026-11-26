declare namespace Cloudflare {
  interface Env {
    OPENROUTER_API_KEY?: string;
    OPENROUTER_MODEL: string;
    OPENROUTER_FALLBACK_MODELS: string;
    DB: D1Database;
    PRISM_CORS_ORIGIN: string;
    ARTICLE_BODY_RETENTION_DAYS: string;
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
    // Same contract for the one-time frozen-briefing refresh: an approved
    // window passes `--var PRISM_BRIEFING_REFRESH_LOCAL:1`.
    PRISM_BRIEFING_REFRESH_LOCAL?: string;
    ADMIN_TOKEN?: string;
  }
}
