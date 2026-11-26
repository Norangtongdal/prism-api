import { describe, expect, it } from "vitest";
import { restoreStatements, snapshotSql } from "../scripts/briefing-refresh-rollback.mjs";

describe("briefing refresh rollback helper", () => {
  it("builds a read-only snapshot for the frozen ids only", () => {
    const sql = snapshotSql([8377, 8314]);
    expect(sql).toContain("i.issue_id IN (8377,8314)");
    expect(sql).toContain("z.issue_id IN (8377,8314)");
    expect(sql).toContain("s.singleton=1");
    expect(sql).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/u);
    expect(() => snapshotSql([])).toThrow();
    expect(() => snapshotSql(["8377"])).toThrow();
  });

  it("restores live and archived briefings and keeps SQL literal escaping", () => {
    const rows = [
      { pool: "live", generation_id: "generation-1", issue_id: 8377, briefing_data: '{"question":"이전 계약이에요?"}' },
      { pool: "archived", generation_id: "", issue_id: 8314, briefing_data: '{"body":["it\'s fine"]}' },
    ];
    expect(restoreStatements(rows)).toBe([
      'UPDATE issue_generation_issues SET briefing_data=\'{"question":"이전 계약이에요?"}\' WHERE generation_id=\'generation-1\' AND issue_id=8377;',
      'UPDATE archived_issues SET briefing_data=\'{"body":["it\'\'s fine"]}\' WHERE issue_id=8314;',
    ].join("\n"));
  });

  it("refuses rows it cannot restore safely", () => {
    expect(() => restoreStatements([])).toThrow();
    expect(() => restoreStatements([{ pool: "live", generation_id: "g", issue_id: 1 }])).toThrow();
    expect(() => restoreStatements([{ pool: "live", generation_id: "", issue_id: 1, briefing_data: "{}" }])).toThrow();
    expect(() => restoreStatements([{ pool: "team", generation_id: "", issue_id: 1, briefing_data: "{}" }])).toThrow();
    expect(() => restoreStatements([{ pool: "archived", generation_id: "", issue_id: "1", briefing_data: "{}" }])).toThrow();
  });
});
