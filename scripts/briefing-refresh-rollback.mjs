#!/usr/bin/env node
// Rollback helper for the one-time frozen-briefing refresh
// (src/adapters/briefing-refresh.ts). Two offline modes; no network, no secrets:
//
//   node scripts/briefing-refresh-rollback.mjs sql <id,id,...>
//     Prints the read-only snapshot SELECT that exports the current briefing
//     values for those ids. Feed its `--json` output to the restore mode:
//       npx wrangler d1 execute prism-api --remote --json --command "$(node scripts/briefing-refresh-rollback.mjs sql 8377,8314)"
//   node scripts/briefing-refresh-rollback.mjs restore <export.json>
//     Prints the UPDATE statements that put the exported briefing values back.
//     Apply only with explicit approval and only if the refresh must be undone.
//
// The export holds public briefing text only (no article bodies, no secrets);
// keep the generated SQL out of the repository.

export function snapshotSql(ids) {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new Error("ids must be a non-empty list of positive integers");
  }
  const list = ids.join(",");
  return `SELECT 'live' pool,i.generation_id,i.issue_id,i.briefing_data
  FROM issue_generation_issues i JOIN issue_generation_state s ON s.generation_id=i.generation_id
  WHERE s.singleton=1 AND i.issue_id IN (${list})
UNION ALL
SELECT 'archived','',z.issue_id,z.briefing_data
  FROM archived_issues z WHERE z.issue_id IN (${list})
ORDER BY 3;`;
}

const quote = value => `'${String(value).replaceAll("'", "''")}'`;

// Rows come from the snapshot SELECT above, either bare or wrapped in the
// wrangler `--json` envelope `[{ results: [...] }]`.
export function restoreStatements(rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("rows must be a non-empty list");
  const statements = rows.map(row => {
    const id = row?.issue_id;
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("row without a numeric issue_id");
    if (typeof row.briefing_data !== "string") throw new Error(`row ${id} has no briefing_data`);
    // Neither crawler table has a briefing_model column (0014/0016), so the
    // restore writes briefing_data only.
    if (row.pool === "live") {
      if (typeof row.generation_id !== "string" || row.generation_id.length === 0) throw new Error(`live row ${id} has no generation_id`);
      return `UPDATE issue_generation_issues SET briefing_data=${quote(row.briefing_data)} WHERE generation_id=${quote(row.generation_id)} AND issue_id=${id};`;
    }
    if (row.pool === "archived") {
      return `UPDATE archived_issues SET briefing_data=${quote(row.briefing_data)} WHERE issue_id=${id};`;
    }
    throw new Error(`row ${id} has an unsupported pool: ${String(row.pool)}`);
  });
  return statements.join("\n");
}

function rowsOf(payload) {
  if (!Array.isArray(payload)) throw new Error("export must be a JSON array");
  if (payload.length === 1 && Array.isArray(payload[0]?.results)) return payload[0].results;
  return payload;
}

async function main(argv) {
  const [mode, input] = argv;
  if (mode === "sql" && input) {
    process.stdout.write(`${snapshotSql(input.split(",").map(id => Number(id.trim())))}\n`);
    return;
  }
  if (mode === "restore" && input) {
    const { readFileSync } = await import("node:fs");
    process.stdout.write(`-- briefing refresh rollback\n${restoreStatements(rowsOf(JSON.parse(readFileSync(input, "utf8"))))}\n`);
    return;
  }
  process.stderr.write("usage: briefing-refresh-rollback.mjs sql <id,id,...> | restore <export.json>\n");
  process.exitCode = 2;
}

if (import.meta.url === `file://${process.argv[1]}`) await main(process.argv.slice(2));
