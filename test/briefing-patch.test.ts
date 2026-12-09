import { describe, expect, it } from "vitest";
import manifest from "../scripts/briefing-patches/2026-11-26.manifest.json";
import { applyStatement, build, mergeFields, precheckSql, rollbackStatement, snapshotSql } from "../scripts/briefing-patches/tooling.mjs";
import { briefingSectionFailure } from "../src/core/briefing";

type Entry = { issue_id: number; pool: "live" | "archived"; before_sha256: string; after: { question: string; facts: string[]; impacts: Array<{ situation: string; change: string; worry: string; unknown: string }> } };
const entry = { ...(manifest.targets[0] as unknown as Entry) };
const beforeBlob = JSON.stringify({ body: ["본문이에요."], question: "예전 질문이에요?", facts: ["첫 발표예요.", "둘째 발표예요."], impacts: [], related: [] });

describe("one-time editorial briefing patch", () => {
  it("freezes twenty reviewed targets with provenance and a CAS anchor", () => {
    const targets = manifest.targets as unknown as Entry[];
    expect(manifest.expected_count).toBe(20);
    expect(targets).toHaveLength(20);
    expect(new Set(targets.map(target => target.issue_id)).size).toBe(20);
    for (const target of targets) {
      expect(target.before_sha256).toMatch(/^[0-9a-f]{64}$/u);
      const reviewable = target as unknown as { sources: unknown[]; evidence: string; title: string };
      expect(reviewable.sources.length).toBeGreaterThan(0);
      expect(reviewable.title.length).toBeGreaterThan(0);
      expect(reviewable.evidence.length).toBeGreaterThan(0);
    }
  });

  it("accepts the November patches under their historical two-item contract", () => {
    const targets = manifest.targets as unknown as Entry[];
    for (const target of targets) {
      expect([target.issue_id, briefingSectionFailure(target.after, "historical")]).toEqual([target.issue_id, null]);
    }
  });

  it("keeps each paragraph to one sentence, which is what the deployed parser reads", () => {
    const targets = manifest.targets as unknown as Entry[];
    for (const target of targets) {
      for (const paragraph of target.after.facts) {
        // The deployed parser (eb49d75 core/briefing.ts) accepts exactly one sentence per fact.
        const sentenceEnds = paragraph.replace(/(?<=\d)\.(?=\d)/gu, "").match(/[.!?。！？](?:["'”’)]*)/gu) ?? [];
        expect([target.issue_id, sentenceEnds.length]).toEqual([target.issue_id, 1]);
        expect(Array.from(paragraph).length).toBeLessThanOrEqual(300);
      }
      expect(target.after.question.endsWith("까요?")).toBe(true);
      expect(target.after.question.length).toBeLessThanOrEqual(160);
    }
  });

  it("patches only question, facts and impacts while keeping every other key", () => {
    const before = { body: ["본문"], concerns: null, question: "예전 질문이에요?", facts: ["가.", "나."], impacts: [], related: [] };
    const merged = mergeFields(before, { question: "무엇이 달라질까요?", facts: ["가.", "나."], impacts: [] });
    expect(Object.keys(merged)).toEqual(Object.keys(before));
    expect(merged.body).toEqual(["본문"]);
    expect(merged.concerns).toBeNull();
    expect("perspectives" in merged).toBe(false);

    // A key that was absent stays absent instead of being materialized.
    const legacy = { body: ["본문"], related: [] };
    const filled = mergeFields(legacy, { question: "무엇이 달라질까요?", facts: ["가.", "나."], impacts: [] });
    expect(Object.keys(filled).sort()).toEqual(["body", "facts", "impacts", "question", "related"]);
  });

  it("emits field-only, pool-aware, CAS-guarded SQL and a rollback that never overwrites a later edit", () => {
    const apply = applyStatement(entry, beforeBlob);
    const table = entry.pool === "live" ? "issue_generation_issues" : "archived_issues";
    expect(apply.startsWith(`UPDATE ${table} SET briefing_data = json_set(briefing_data, '$.question', `)).toBe(true);
    expect(apply).toContain("'$.facts', json(");
    expect(apply).toContain("'$.impacts', json(");
    expect(apply).toContain(`briefing_data = '${beforeBlob.replaceAll("'", "''")}'`);
    expect(apply).toContain("issue_admin_state");
    if (entry.pool === "live") {
      expect(apply).toContain("generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1)");
    } else {
      expect(apply).toContain("NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN issue_generation_state s");
    }
    expect(apply).not.toMatch(/\b(DELETE|DROP|TRUNCATE|REPLACE INTO)\b/u);
    expect(apply).not.toContain("briefing_data=NULL");

    const rollback = rollbackStatement(entry, beforeBlob);
    expect(rollback).toContain(`SET briefing_data = '${beforeBlob.replaceAll("'", "''")}'`);
    // Restores only while the row still holds exactly what the patch wrote.
    expect(rollback).toContain("AND briefing_data = json_set(");
  });

  it("patches a published team row through team_issues and never its other columns", () => {
    const team = { issue_id: 8187, pool: "team", before_sha256: "0".repeat(64), after: entry.after } as unknown as Entry;
    const apply = applyStatement(team, beforeBlob);
    expect(apply.startsWith("UPDATE team_issues SET briefing_data = json_set(briefing_data, '$.question', ")).toBe(true);
    expect(apply).toContain("id=8187 AND status='published'");
    expect(apply).not.toContain("issue_admin_state");
    const setClause = apply.split("WHERE")[0];
    expect(setClause).toContain("SET briefing_data = json_set(briefing_data");
    expect(setClause).not.toMatch(/\b(summary|body|thought_chips|status|updated_at)\s*=/u);
    const rollback = rollbackStatement(team, beforeBlob);
    expect(rollback.startsWith(`UPDATE team_issues SET briefing_data = '`)).toBe(true);
    expect(rollback).toContain("AND status='published'");
    expect(rollback).toContain("AND briefing_data = json_set(");
  });

  it("refuses rows that changed, moved pool, or are missing", () => {
    const snapshot = [{ id: entry.issue_id, pool: entry.pool, briefing_data: beforeBlob, hidden: 0 }];
    const mini = { expected_count: 1, targets: [{ ...entry, before_sha256: "0".repeat(64) }] } as unknown as Parameters<typeof build>[0];
    expect(build(mini, snapshot).problems).toEqual([`${entry.issue_id}: cached briefing changed since review`]);

    const hashed = { expected_count: 1, targets: [{ ...entry, before_sha256: sha256(beforeBlob) }] } as unknown as Parameters<typeof build>[0];
    expect(build(hashed, snapshot).problems).toEqual([]);
    expect(build(hashed, [{ ...snapshot[0], pool: entry.pool === "live" ? "archived" : "live" }]).problems).toEqual([`${entry.issue_id}: pool changed (${entry.pool === "live" ? "archived" : "live"})`]);
    expect(build(hashed, []).problems).toEqual([`${entry.issue_id}: not in the snapshot`]);
    expect(build(hashed, [{ ...snapshot[0], hidden: 1 }]).problems).toEqual([`${entry.issue_id}: hidden from public reads`]);
  });

  it("uses the public read pool for the snapshot and the precheck", () => {
    const sql = snapshotSql([entry.issue_id]);
    expect(sql).toContain("NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN active");
    expect(sql).toContain("issue_admin_state");
    expect(sql).toContain("hidden");
    expect(sql).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/u);

    const check = precheckSql({ expected_count: 1, targets: [entry] } as unknown as Parameters<typeof precheckSql>[0], [{ id: entry.issue_id, pool: entry.pool, briefing_data: beforeBlob }]);
    expect(check).toContain("cas_match");
    expect(check).toContain("hidden_rows");
    expect(check).not.toMatch(/\b(UPDATE|DELETE|INSERT)\b/u);
  });
});

import { createHash } from "node:crypto";
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
