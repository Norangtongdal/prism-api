import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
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

  it("rejects blank, over-long, non-string, and non-object output", () => {
    expect(validateChangeNoteDraft({ change_note: "   " })).toBeNull();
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
});
