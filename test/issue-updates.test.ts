import { describe, expect, it } from "vitest";
import { updateHistory } from "../src/adapters/issues";

describe("issue update history", () => {
  it("groups source fetch times by crawl hour, newest first", () => {
    const hour = 3600;
    expect(updateHistory([10 * hour + 5, 10 * hour + 900, 8 * hour + 1, 10 * hour + 30]))
      .toEqual([{ at: 10 * hour, source_count: 3 }, { at: 8 * hour, source_count: 1 }]);
  });

  it("returns no history for an issue without sources", () => {
    expect(updateHistory([])).toEqual([]);
  });

  it("caps the history at the ten newest crawl hours", () => {
    const fetched = Array.from({ length: 12 }, (_, index) => index * 3600);
    const history = updateHistory(fetched);
    expect(history).toHaveLength(10);
    expect(history[0].at).toBe(11 * 3600);
  });
});
