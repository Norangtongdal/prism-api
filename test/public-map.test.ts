/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";
import worker from "../src/index";
import { initializeSchema } from "./setup-db";
import type { Env } from "../src/types";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }
beforeAll(() => initializeSchema(env.DB));

it("authorizes map, header and cached intersection against the public detail's current members", async () => {
  const issue = 19101, old = 19102, current = 19103, team = 19104;
  for (const id of [old, current, team]) await env.DB.prepare(
    "INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at) VALUES(?,?, 'fixture','test','사회','2026-01-01',1)"
  ).bind(id, `https://example.org/${id}`).run();
  await env.DB.prepare("INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at) VALUES(?,'qa','archived','사회',1,1)").bind(issue).run();
  await env.DB.prepare("INSERT INTO archived_issue_articles VALUES(?,?)").bind(issue, old).run();
  const cached = JSON.stringify({groups:[{name:"A"},{name:"B"}],intersections:[{group_a:"A",group_b:"B",common_points:["fixture intersection"],divergence:"fixture"}]});
  for (const id of [issue, team]) await env.DB.prepare("INSERT INTO opinion_map_analyses(issue_id,analyzed_at,public_comment_count,result,signature) VALUES(?,1,0,?,NULL)").bind(id, cached).run();
  const checked = async (article: number, allowed: boolean, title: string) => {
    const statements: string[] = [];
    const db = new Proxy(env.DB, {get(target, key) {
      if (key === "prepare") return (sql: string) => { statements.push(sql); return target.prepare(sql); };
      return Reflect.get(target, key, target);
    }});
    for (const suffix of ["", "/intersection?group_a=A&group_b=B"]) {
      const response = await worker.fetch!(new Request(`https://example.org/v1/articles/${article}/opinion-map${suffix}`), {...env, DB:db});
      expect(response.status).toBe(allowed ? 200 : 404);
      expect(await response.json()).toMatchObject(!allowed ? {error:"not_found"} : suffix
        ? {common_points:["fixture intersection"]} : {header:{title,source_count:1},state:"insufficient"});
    }
    if (!allowed) expect(statements.join(" ")).not.toMatch(/opinion_map_analyses|summary_budget|FROM comments c WHERE c\.issue_id=\? /i);
  };
  await checked(old, true, "archived");
  await env.DB.prepare("INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at) VALUES('legacy',?,'qa-live','live','사회',1,2)").bind(issue).run();
  await env.DB.prepare("INSERT INTO issue_generation_articles VALUES('legacy','qa-live',?)").bind(current).run();
  await checked(old, false, "");
  await checked(current, true, "live");
  await env.DB.prepare("INSERT INTO issue_admin_state(issue_id,hidden_at,updated_at) VALUES(?,1,1)").bind(issue).run();
  await checked(current, false, "");
  await checked(old, false, "");
  await env.DB.prepare("INSERT INTO team_issues(id,title,category,summary,body,thought_chips_json,created_at,updated_at,status) VALUES(?,'team','사회','summary','body',?,1,1,'published')").bind(team,JSON.stringify({important:[],opposing_concerns:[]})).run();
  await env.DB.prepare("INSERT INTO team_issue_sources VALUES(?,0,?,'test','fixture','2026-01-01','https://example.org','test')").bind(team,team).run();
  await checked(team, true, "team");
  await env.DB.prepare("UPDATE team_issues SET status='draft' WHERE id=?").bind(team).run();
  await checked(team, false, "");
});
