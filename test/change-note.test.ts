import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { validateChangeNoteDraft } from "../src/adapters/openrouter";
import { changeNoteMarker, generatePendingChangeNotes } from "../src/adapters/summaries";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

beforeAll(() => initializeSchema(env.DB));

describe("issue change note (4-6 변경 내용)", () => {
  it("accepts one short Korean sentence and normalizes whitespace", () => {
    expect(validateChangeNoteDraft({ change_note: "  시민 의견 수렴 일정 내용을   추가했어요 " }))
      .toEqual({ change_note: "시민 의견 수렴 일정 내용을 추가했어요" });
  });

  it("accepts empty as a settled no-note result but rejects over-long and malformed output", () => {
    expect(validateChangeNoteDraft({ change_note: "   " })).toEqual({ change_note: "" });
    expect(validateChangeNoteDraft({ change_note: "가".repeat(121) })).toBeNull();
    expect(validateChangeNoteDraft({ change_note: 3 })).toBeNull();
    expect(validateChangeNoteDraft(["추가했어요"])).toBeNull();
    expect(validateChangeNoteDraft(null)).toBeNull();
    expect(validateChangeNoteDraft({})).toBeNull();
  });

  it("uses the crawl hour as the update marker, so only a newer hour triggers regeneration", () => {
    const hour = 3600;
    expect(changeNoteMarker(10 * hour + 5)).toBe(10);
    expect(changeNoteMarker(10 * hour + 3599)).toBe(10);
    expect(changeNoteMarker(11 * hour)).toBe(11);
    expect(changeNoteMarker(0)).toBe(0);
  });
});

describe("change-note pass over the schema", () => {
  it("runs both target queries against the migrated schema and reports nothing due on an empty pool", async () => {
    // Without a provider key or any issue, the pass must still run its SQL and return zero counts.
    const counts = await generatePendingChangeNotes({ ...env, OPENROUTER_API_KEY: undefined }, 1_795_000_000);
    expect(counts).toEqual({ generated: 0, skipped: 0 });
  });

  it("settles an empty note marker without backoff and the public reader returns null", async () => {
    const now = 1_795_000_000;
    const fetched = now - 60;
    await env.DB.prepare("INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body,body_fetched_at) VALUES(1,'https://example.org/a','제목','언론사','사회','2026-11-26',?,?,?)")
      .bind(fetched, "본문", fetched).run();
    await env.DB.prepare("INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at) VALUES('legacy',1,'k','이슈','사회',?,?)")
      .bind(now, now).run();
    await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES('legacy','k',1)").run();
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      expect(request.response_format.json_schema.schema.properties.change_note).toMatchObject({ maxLength: 120 });
      return Response.json({ model: "test/cheap", usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify({ change_note: "" }) } }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const counts = await generatePendingChangeNotes({ ...env, OPENROUTER_API_KEY: "test-key", OPENROUTER_MODEL: "test/cheap" }, now);
    expect(counts).toEqual({ generated: 1, skipped: 0 });
    expect(await env.DB.prepare("SELECT change_note,marker FROM issue_change_notes WHERE issue_id=1").first()).toEqual({ change_note: null, marker: Math.floor(fetched / 3600) });
    expect(await env.DB.prepare("SELECT * FROM summary_backoff WHERE kind='change_note' AND target_id=1").first()).toBeNull();
    const reader = await env.DB.prepare("SELECT change_note FROM issue_change_notes WHERE issue_id=1").first<{ change_note: string | null }>();
    expect(reader?.change_note ?? null).toBeNull();
  });
});
