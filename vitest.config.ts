import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    // wrangler.jsonc enables the demo team-only public feed. Existing suites
    // assert the crawl-inclusive contract, so the test runtime defaults the
    // switch off; team-only tests opt in per request.
    miniflare: { bindings: { PUBLIC_TEAM_ONLY: "" } },
  })],
});
