/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import worker from "../src/index";
import type { Env, BriefingData } from "../src/types";
import manifest from "../scripts/briefing-patches/2026-11-26.manifest.json";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }
beforeAll(() => initializeSchema(env.DB));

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
  expect(detail.briefing.impact_evidence?.map(e => e.kind)).toEqual(Array(4).fill("editorial"));
  expect(detail.briefing).not.toHaveProperty("applies_to");
  expect(JSON.stringify(detail)).not.toContain("private fixture sentinel");
  expect(await env.DB.prepare("SELECT briefing_data FROM team_issues WHERE id=?").bind(id).first("briefing_data")).toBe(before);
});
