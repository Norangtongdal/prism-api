#!/usr/bin/env node
// Field-only editorial patch tooling for cached briefings.
//
// The twenty most recent *rendering* briefings were rewritten in Korean by hand
// (scripts/briefing-patches/2026-11-26.manifest.json) because the previous batch
// runner regenerated whole blobs through the paid provider and could touch rows
// that no longer render. This tooling replaces it: it touches only
// `question`, `facts`, and `impacts`, keeps every other key/value byte-for-byte
// intact (including keys that are absent), refuses rows that are hidden,
// shadowed, in the other pool, or changed since the editorial review, and emits
// a rollback that never restores over a later edit.
//
// Modes (no network, no secrets; reads local files only):
//   node tooling.mjs snapshot <id,id,...>          -> read-only snapshot SELECT
//   node tooling.mjs build <manifest> <snapshot.json> <outDir>
//       snapshot.json is the `--json` output of the snapshot SELECT.
//       Writes precheck.sql, apply.sql, rollback.sql, report.json into outDir,
//       or exits non-zero without writing SQL when a target no longer matches.
//
// The generated files are written outside the repository; applying them to
// production D1 is a separate, explicitly approved operation.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const PATCHED_FIELDS = ["question", "facts", "impacts"];

const sha256 = text => createHash("sha256").update(text, "utf8").digest("hex");
const quote = value => `'${String(value).replaceAll("'", "''")}'`;

export function snapshotSql(ids) {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new Error("ids must be a non-empty list of positive integers");
  }
  const list = ids.join(",");
  // Mirrors the public read pool (src/adapters/issues.ts: ISSUE_POOL_SQL): live
  // wins and archived rows shadowed by a live row are excluded. Hidden state is
  // reported instead of filtered, so the build can refuse a hidden target
  // outright rather than silently patching a row no reader can see.
  return `WITH active AS (SELECT generation_id FROM issue_generation_state WHERE singleton=1)
SELECT 'live' pool,i.generation_id,i.issue_id id,i.category,i.briefing_data,
  (SELECT COUNT(*) FROM issue_admin_state adm WHERE adm.issue_id=i.issue_id AND adm.hidden_at IS NOT NULL) hidden
FROM issue_generation_issues i JOIN active ON i.generation_id=active.generation_id
WHERE i.issue_id IN (${list})
UNION ALL
SELECT 'archived','',a.issue_id,a.category,a.briefing_data,
  (SELECT COUNT(*) FROM issue_admin_state adm WHERE adm.issue_id=a.issue_id AND adm.hidden_at IS NOT NULL)
FROM archived_issues a
WHERE a.issue_id IN (${list})
  AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN active ON c.generation_id=active.generation_id WHERE c.issue_id=a.issue_id)
UNION ALL
SELECT 'team','',t.id,t.category,t.briefing_data,0
FROM team_issues t WHERE t.id IN (${list}) AND t.status='published'
ORDER BY 3;`;
}

// Replaces only the three editorial fields; every other key keeps its position
// and value, and a key that was absent stays absent.
export function mergeFields(before, after) {
  if (!before || typeof before !== "object" || Array.isArray(before)) throw new Error("stored briefing is not an object");
  if (!after || typeof after !== "object") throw new Error("patch is missing");
  for (const field of PATCHED_FIELDS) {
    if (!(field in after)) throw new Error(`patch is missing ${field}`);
  }
  const merged = {};
  for (const [key, value] of Object.entries(before)) {
    merged[key] = PATCHED_FIELDS.includes(key) ? structuredClone(after[key]) : value;
  }
  for (const field of PATCHED_FIELDS) {
    if (!(field in merged)) merged[field] = structuredClone(after[field]);
  }
  return merged;
}

// SQLite json_set rewrites only the three paths, so no other key can change on
// the server either. JSON text is embedded as an escaped SQL literal.
function jsonSetArguments(after) {
  return [
    // A plain SQL string is encoded as a JSON string by json_set; wrapping it in
    // embedded quotes would store the quotes themselves.
    `'$.question', ${quote(after.question)}`,
    `'$.facts', json(${quote(JSON.stringify(after.facts))})`,
    `'$.impacts', json(${quote(JSON.stringify(after.impacts))})`,
  ].join(", ");
}

export const table = entry => {
  if (entry.pool === "live") return "issue_generation_issues";
  if (entry.pool === "archived") return "archived_issues";
  if (entry.pool === "team") return "team_issues";
  throw new Error(`unknown pool: ${String(entry.pool)}`);
};

// The guard pins each target to the row a reader currently gets: the singleton
// live generation for a crawler issue, an unshadowed archive row, or a still
// published team row. Hidden crawler rows are excluded; team issues have no
// hidden state.
export function targetGuard(entry) {
  if (entry.pool === "live") {
    return `generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1)
    AND issue_id=${entry.issue_id}
    AND NOT EXISTS(SELECT 1 FROM issue_admin_state WHERE issue_id=${entry.issue_id} AND hidden_at IS NOT NULL)`;
  }
  if (entry.pool === "archived") {
    return `issue_id=${entry.issue_id}
    AND NOT EXISTS(SELECT 1 FROM issue_generation_issues c JOIN issue_generation_state s ON s.generation_id=c.generation_id
      WHERE s.singleton=1 AND c.issue_id=${entry.issue_id})
    AND NOT EXISTS(SELECT 1 FROM issue_admin_state WHERE issue_id=${entry.issue_id} AND hidden_at IS NOT NULL)`;
  }
  return `id=${entry.issue_id} AND status='published'`;
}

// One guarded UPDATE per target. `briefing_data = <reviewed value>` is the CAS:
// a row that drifted since the editorial review changes zero rows.
export function applyStatement(entry, beforeText) {
  return `UPDATE ${table(entry)} SET briefing_data = json_set(briefing_data, ${jsonSetArguments(entry.after)})
WHERE ${targetGuard(entry)}
  AND briefing_data = ${quote(beforeText)};`;
}

// Restores the reviewed value, but only while the row still holds exactly what
// this patch wrote, so a later regeneration or edit is never overwritten.
export function rollbackStatement(entry, beforeText) {
  return `UPDATE ${table(entry)} SET briefing_data = ${quote(beforeText)}
WHERE ${targetGuard(entry)}
  AND briefing_data = json_set(${quote(beforeText)}, ${jsonSetArguments(entry.after)});`;
}

// Read-only check an operator runs before the approved apply: one row per target
// reporting whether the pool still matches and whether the CAS value matches.
export function precheckSql(manifest, snapshot) {
  const byId = new Map(snapshot.map(row => [row.id ?? row.issue_id, row]));
  const lines = manifest.targets.map(entry => {
    const row = byId.get(entry.issue_id);
    const text = row?.briefing_data ?? "";
    const currentPool = entry.pool === "team"
      ? `(SELECT 'team' FROM team_issues t WHERE t.id=${entry.issue_id} AND t.status='published')`
      : `(SELECT COALESCE((SELECT 'live' FROM issue_generation_issues c JOIN issue_generation_state s ON s.generation_id=c.generation_id
      WHERE s.singleton=1 AND c.issue_id=${entry.issue_id}), 'archived'))`;
    const hiddenRows = entry.pool === "team"
      ? "0"
      : `(SELECT COUNT(*) FROM issue_admin_state WHERE issue_id=${entry.issue_id} AND hidden_at IS NOT NULL)`;
    const where = entry.pool === "live"
      ? `issue_id=${entry.issue_id} AND generation_id=(SELECT generation_id FROM issue_generation_state WHERE singleton=1)`
      : entry.pool === "archived" ? `issue_id=${entry.issue_id}` : `id=${entry.issue_id} AND status='published'`;
    return `SELECT ${entry.issue_id} AS issue_id, '${entry.pool}' AS reviewed_pool,
  ${currentPool} AS current_pool,
  ${hiddenRows} AS hidden_rows,
  CASE WHEN ${quote(text)} = (SELECT briefing_data FROM ${table(entry)} WHERE ${where}) THEN 1 ELSE 0 END AS cas_match;`;
  });
  return `${lines.join("\n")}`;
}

function loadManifest(path) {
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(manifest.targets) || manifest.targets.length !== manifest.expected_count) {
    throw new Error(`manifest must hold exactly ${manifest.expected_count} targets`);
  }
  const ids = manifest.targets.map(entry => entry.issue_id);
  if (new Set(ids).size !== ids.length) throw new Error("manifest repeats an issue id");
  for (const entry of manifest.targets) {
    if (!["live", "archived", "team"].includes(entry.pool)) throw new Error(`target ${entry.issue_id} has an unknown pool`);
    if (typeof entry.before_sha256 !== "string" || entry.before_sha256.length !== 64) throw new Error(`target ${entry.issue_id} has no before hash`);
    for (const field of PATCHED_FIELDS) {
      if (!(field in (entry.after ?? {}))) throw new Error(`target ${entry.issue_id} patch is missing ${field}`);
    }
  }
  return manifest;
}

function snapshotRows(payload) {
  if (!Array.isArray(payload)) throw new Error("snapshot must be a JSON array");
  if (payload.length === 1 && Array.isArray(payload[0]?.results)) return payload[0].results;
  return payload;
}

export function build(manifest, snapshot) {
  const rows = new Map(snapshot.map(row => [row.id ?? row.issue_id, row]));
  const problems = [];
  const prepared = [];
  for (const entry of manifest.targets) {
    const row = rows.get(entry.issue_id);
    if (!row) { problems.push(`${entry.issue_id}: not in the snapshot`); continue; }
    if (row.pool !== entry.pool) { problems.push(`${entry.issue_id}: pool changed (${row.pool})`); continue; }
    if (Number(row.hidden ?? 0) > 0) { problems.push(`${entry.issue_id}: hidden from public reads`); continue; }
    const beforeText = row.briefing_data;
    if (typeof beforeText !== "string") { problems.push(`${entry.issue_id}: no cached briefing`); continue; }
    if (sha256(beforeText) !== entry.before_sha256) { problems.push(`${entry.issue_id}: cached briefing changed since review`); continue; }
    let before;
    try { before = JSON.parse(beforeText); } catch { problems.push(`${entry.issue_id}: cached briefing is not JSON`); continue; }
    const merged = mergeFields(before, entry.after);
    // Only the three patched paths may differ.
    const untouched = Object.keys(before).filter(key => !PATCHED_FIELDS.includes(key));
    for (const key of untouched) {
      if (JSON.stringify(before[key]) !== JSON.stringify(merged[key])) problems.push(`${entry.issue_id}: field ${key} would change`);
    }
    for (const key of Object.keys(merged)) {
      if (!PATCHED_FIELDS.includes(key) && !(key in before)) problems.push(`${entry.issue_id}: field ${key} would be added`);
    }
    prepared.push({ entry, beforeText, merged });
  }
  if (problems.length) return { problems, apply: [], rollback: [], precheck: "", merged: [] };
  return {
    problems,
    precheck: precheckSql(manifest, snapshot),
    apply: prepared.map(({ entry, beforeText }) => applyStatement(entry, beforeText)),
    rollback: prepared.map(({ entry, beforeText }) => rollbackStatement(entry, beforeText)),
    merged: prepared.map(({ entry, merged }) => ({ issue_id: entry.issue_id, merged })),
  };
}

function write(outDir, name, text) {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, name), text, "utf8");
}

async function main(argv) {
  const [mode, ...rest] = argv;
  if (mode === "snapshot") {
    process.stdout.write(`${snapshotSql(String(rest[0] ?? "").split(",").map(id => Number(id.trim())))}\n`);
    return;
  }
  if (mode === "build") {
    const [manifestPath, snapshotPath, outDir] = rest;
    const manifest = loadManifest(manifestPath);
    const snapshot = snapshotRows(JSON.parse(readFileSync(snapshotPath, "utf8")));
    const result = build(manifest, snapshot);
    const report = {
      generated_at: new Date().toISOString(),
      expected_targets: manifest.expected_count,
      prepared: result.merged.length,
      problems: result.problems,
      fields: PATCHED_FIELDS,
    };
    if (result.problems.length) {
      process.stderr.write(`${JSON.stringify(report, null, 2)}\n`);
      process.exitCode = 1;
      return;
    }
    write(outDir, "precheck.sql", `${result.precheck}\n`);
    write(outDir, "apply.sql", `-- field-only briefing patch: question, facts, impacts\n${result.apply.join("\n")}\n`);
    write(outDir, "rollback.sql", `-- restores the reviewed value only while the patched value is untouched\n${result.rollback.join("\n")}\n`);
    write(outDir, "report.json", `${JSON.stringify(report, null, 2)}\n`);
    write(outDir, "merged.json", `${JSON.stringify(result.merged, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  process.stderr.write("usage: tooling.mjs snapshot <ids> | build <manifest> <snapshot.json> <outDir>\n");
  process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
