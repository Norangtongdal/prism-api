/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import worker from "../src/index";
import type { Env, BriefingData, Article } from "../src/types";
import manifest from "../scripts/briefing-patches/2026-11-26.manifest.json";
import revision from "../scripts/briefing-patches/8187-edition-2.json";
import numbered from "../scripts/briefing-patches/8187-numbered.json";
import { briefingSectionFailure, parseCachedBriefing } from "../src/core/briefing";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }
beforeAll(() => initializeSchema(env.DB));

it("recognizes both exact editions and refuses altered second-edition facts, rows or source identity", () => {
  for (const target of manifest.targets) {
    const sources = target.sources.map(s => ({id:s.article_id, title:s.title, provider:s.provider})) as Article[];
    const parse = (data: typeof target.after, refs = sources) => parseCachedBriefing(JSON.stringify(data),
      refs.map(s => s.id), [], refs, {id:target.issue_id, title:target.title});
    const first = parse(target.after);
    expect(first?.impacts).toEqual(target.after.impacts);
    expect(first?.impact_evidence?.map(e => e.kind)).toEqual(target.after.impacts.map(() => "editorial"));
    if (target.issue_id !== revision.issue_id) continue;
    expect(Object.keys(numbered.after)).toEqual(["facts"]);
    const [one, two, three] = numbered.after.facts;
    expect([one.replace(/자백했어요\.$/u, "자백했고,") + " " + two, three]).toEqual(target.after.facts);
    const split = {...target.after, ...numbered.after};
    expect(briefingSectionFailure(split)).toBeNull();
    expect(parse(split)).toMatchObject({facts: split.facts, impacts: first?.impacts, impact_evidence: first?.impact_evidence});
    const next = {...target.after, ...revision.after};
    const second = parse(next);
    expect(second?.facts).toEqual(next.facts);
    expect(second?.impacts).toEqual(next.impacts);
    expect(second?.impact_evidence).toEqual(first?.impact_evidence);
    for (const rejected of [parse({...next, facts:target.after.facts}),
      parse({...next, impacts:next.impacts.map((r,i) => i ? r : {...r, worry:"다른 내용이에요."})}),
      parse(next, sources.map((s,i) => i ? s : {...s, title:"다른 기사"}))]) {
      expect(rejected?.impact_evidence?.some(e => e.kind === "editorial")).not.toBe(true);
    }
  }
});

it("serves all four reviewed #8187 chips through public team detail without editing the stored briefing", async () => {
  const target = manifest.targets.find(t => t.issue_id === 8187)!;
  const before = JSON.stringify({...target.after, applies_to:"독자는 20대예요.", body:["공개 요약이에요."]});
  const id = target.issue_id;
  await env.DB.prepare(`INSERT INTO team_issues(id,category,title,summary,body,thought_chips_json,created_at,updated_at,status,briefing_data)
    VALUES(?,?,?,'fixture','public team text',?,1,1,'published',?)`).bind(id,target.category,target.title,
      JSON.stringify({important:[],opposing_concerns:[]}),before).run();
  for (const [index,s] of target.sources.entries()) {
    const url = `https://example.org/${s.article_id}`;
    await env.DB.prepare("INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body) VALUES(?,?,?,?,?,'2026-11-26',1,'private fixture sentinel')")
      .bind(s.article_id,url,s.title,s.provider,target.category).run();
    await env.DB.prepare("INSERT INTO team_issue_sources VALUES(?,?,?,?,?,'2026-11-26',?,'fixture')")
      .bind(id,index,s.article_id,s.provider,s.title,url).run();
  }
  const response = await worker.fetch!(new Request(`https://example.org/v1/issues/${id}`), env);
  expect(response.status).toBe(200);
  const detail = await response.json() as {briefing:BriefingData};
  expect(detail.briefing.impacts).toEqual(target.after.impacts);
  expect(detail.briefing.facts).toEqual(target.after.facts);
  expect(detail.briefing.impact_evidence?.map(e => e.kind)).toEqual(Array(4).fill("editorial"));
  expect(detail.briefing).not.toHaveProperty("applies_to");
  expect(JSON.stringify(detail)).not.toContain("private fixture sentinel");
  expect(await env.DB.prepare("SELECT briefing_data FROM team_issues WHERE id=?").bind(id).first("briefing_data")).toBe(before);
});
