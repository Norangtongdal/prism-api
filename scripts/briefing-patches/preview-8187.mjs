// Offline only. Pass a single snapshot row (id, pool, briefing_data) on stdin.
// `node preview-8187.mjs precheck|apply|readback|preview < row.json` emits
// SQL or JSON; it never connects to D1. Do not refresh the pinned before hash.
// `numbered-build <outDir> < snapshot.json` builds the facts-only alternative.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { targetGuard } from "./tooling.mjs";

const load = name => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const numbered = process.argv[2] === "numbered-build";
const edition = load(numbered ? "./8187-numbered.json" : "./8187-edition-2.json");
const original = load("./2026-11-26.manifest.json").targets.find(t => t.issue_id === 8187);
const input = JSON.parse(readFileSync(0, "utf8"));
const rows = numbered ? input?.[0]?.results : [input];
if (!Array.isArray(rows) || rows.length !== 1) throw new Error("Expected one snapshot row");
const [row] = rows;
if (edition.issue_id !== original.issue_id || row.id !== original.issue_id || row.pool !== "team" ||
    createHash("sha256").update(row.briefing_data).digest("hex") !== edition.before_sha256)
  throw new Error("Expected the exact stored first edition of team issue 8187");

const q = value => `'${value.replaceAll("'", "''")}'`;
const { facts, impacts } = edition.after;
const revised = blob => `json_set(${blob},'$.facts',json(${q(JSON.stringify(facts))})${numbered ? "" : `,'$.impacts',json(${q(JSON.stringify(impacts))})`})`;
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
  case "numbered-build": {
    const out = process.argv[3];
    const stored = JSON.parse(row.briefing_data);
    if (row.category !== original.category || JSON.stringify(stored.facts) !== JSON.stringify(original.after.facts)
        || stored.fact_titles != null) throw new Error("Unexpected predecessor metadata or facts");
    const precheck = `SELECT count(*) AS exact_before FROM team_issues WHERE ${guard};`;
    const apply = `UPDATE team_issues SET briefing_data=${revised("briefing_data")} WHERE ${guard};`;
    const rollback = `UPDATE team_issues SET briefing_data=${before} WHERE ${identity} AND briefing_data=${revised(before)};`;
    const rehearsal = `CREATE TABLE team_issues(id, status, title, category, briefing_data);
CREATE TABLE team_issue_sources(issue_id, article_id, provider, title);
CREATE TABLE issue_generation_issues(generation_id,issue_id);
CREATE TABLE issue_generation_state(generation_id,singleton);
CREATE TABLE archived_issues(issue_id);
CREATE TABLE issue_admin_state(issue_id,hidden_at);
INSERT INTO team_issues VALUES(8187,'published',${q(original.title)},${q(original.category)},${before});
INSERT INTO team_issue_sources SELECT 8187,json_extract(value,'$.article_id'),json_extract(value,'$.provider'),json_extract(value,'$.title') FROM json_each(${q(JSON.stringify(original.sources))});
CREATE TABLE ok(result INTEGER NOT NULL CHECK(result=1));
${precheck}
${apply}
INSERT INTO ok SELECT changes()=1 AND briefing_data=${revised(before)} FROM team_issues;
${apply}
INSERT INTO ok VALUES(changes()=0);
${rollback}
INSERT INTO ok SELECT changes()=1 AND briefing_data=${before} FROM team_issues;
SELECT 'apply, repeat apply and byte-exact rollback passed';`;
    mkdirSync(out, {recursive:true});
    for (const [name, sql] of Object.entries({precheck, apply, rollback, rehearsal}))
      writeFileSync(join(out, `${name}.sql`), sql + "\n");
    break;
  }
  case "preview": console.log(JSON.stringify({...JSON.parse(row.briefing_data), facts, impacts}, null, 2)); break;
  case "precheck": console.log(`SELECT count(*) AS exact_before FROM team_issues WHERE ${guard};`); break;
  case "apply": console.log(`UPDATE team_issues SET briefing_data=${revised("briefing_data")} WHERE ${guard};`); break;
  case "readback": console.log(`SELECT count(*) AS exact_after FROM team_issues WHERE ${identity} AND briefing_data=${revised(before)};`); break;
  default: throw new Error("Expected preview, precheck, apply or readback");
}
