// Offline only. Pass a single snapshot row (id, pool, briefing_data) on stdin.
// `node preview-8187.mjs precheck|apply|readback|preview < row.json` emits
// SQL or JSON; it never connects to D1. Do not refresh the pinned before hash.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { targetGuard } from "./tooling.mjs";

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const edition = load("./8187-edition-2.json");
const original = load("./2026-11-26.manifest.json").targets.find(t => t.issue_id === 8187);
const row = JSON.parse(readFileSync(0, "utf8"));
if (edition.issue_id !== original.issue_id || row.id !== original.issue_id || row.pool !== "team" ||
    createHash("sha256").update(row.briefing_data).digest("hex") !== edition.before_sha256)
  throw new Error("Expected the exact stored first edition of team issue 8187");

const q = value => `'${value.replaceAll("'", "''")}'`;
const { facts, impacts } = edition.after;
const revised = blob => `json_set(${blob},'$.facts',json(${q(JSON.stringify(facts))}),'$.impacts',json(${q(JSON.stringify(impacts))}))`;
const identity = `${targetGuard(original)} AND title=${q(original.title)} AND category=${q(original.category)}
  AND NOT EXISTS (SELECT 1 FROM issue_generation_issues i JOIN issue_generation_state s ON s.generation_id=i.generation_id WHERE s.singleton=1 AND i.issue_id=8187)
  AND NOT EXISTS (SELECT 1 FROM archived_issues WHERE issue_id=8187)
  AND NOT EXISTS (SELECT 1 FROM issue_admin_state WHERE issue_id=8187 AND hidden_at IS NOT NULL)
  AND (SELECT count(*) FROM team_issue_sources WHERE issue_id=8187)=${original.sources.length}
  AND NOT EXISTS (
    SELECT article_id,provider,title FROM team_issue_sources WHERE issue_id=8187
    EXCEPT SELECT json_extract(value,'$.article_id'),json_extract(value,'$.provider'),json_extract(value,'$.title')
    FROM json_each(${q(JSON.stringify(original.sources))}))`;
const before = q(row.briefing_data);
const guard = `${identity} AND briefing_data=${before}`;
switch (process.argv[2]) {
  case "preview": console.log(JSON.stringify({...JSON.parse(row.briefing_data), facts, impacts}, null, 2)); break;
  case "precheck": console.log(`SELECT count(*) AS exact_before FROM team_issues WHERE ${guard};`); break;
  case "apply": console.log(`UPDATE team_issues SET briefing_data=${revised("briefing_data")} WHERE ${guard};`); break;
  case "readback": console.log(`SELECT count(*) AS exact_after FROM team_issues WHERE ${identity} AND briefing_data=${revised(before)};`); break;
  default: throw new Error("Expected preview, precheck, apply or readback");
}
