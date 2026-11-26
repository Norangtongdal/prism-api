/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import { adminTokenMatches } from "../src/adapters/admin";
import { handle } from "../src/entry/router";
import { rebuildIssueClusters, issueIdentities } from "../src/adapters/issues";
import { initializeSchema } from "./setup-db";
import { isUserSuspended } from "../src/adapters/admin-extended";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

const token = "test-admin-token-with-sufficient-entropy";
const issueInput = {
  category: "사회",
  title: "운영 등록 이슈",
  summary: "공공누리 자료를 바탕으로 작성한 요약입니다.",
  body: "첫 번째 본문 문장입니다.\n두 번째 본문 문장입니다.",
  image_url: "https://images.example.org/team.jpg",
  image_attribution: "공공누리 제1유형, 기관 제공",
  thought_chips: { important: ["시민 안전"], opposing_concerns: ["상권 영향"] },
  sources: [{
    provider: "기관 자료",
    title: "공공 자료 제목",
    published_at: "2026-11-23T09:00:00Z",
    url: "https://source.example.org/report",
    attribution: "기관명, 자료 제목, 2026-11-23",
  }],
};

async function call(path: string, init: RequestInit = {}, adminToken: string | null = token): Promise<Response> {
  const headers = new Headers(init.headers);
  if (adminToken !== null) headers.set("Authorization", `Bearer ${adminToken}`);
  return handle(new Request(`https://api.example.org${path}`, { ...init, headers }), {
    ...env, ADMIN_TOKEN: token,
  } as Env);
}

beforeAll(() => initializeSchema(env.DB));

describe("admin API", () => {
  it("compares bearer tokens and disables admin routes when the secret is absent", async () => {
    expect(await adminTokenMatches(undefined, `Bearer ${token}`)).toBe(false);
    expect(await adminTokenMatches(token, null)).toBe(false);
    expect(await adminTokenMatches(token, "Bearer wrong")).toBe(false);
    expect(await adminTokenMatches(token, `Bearer ${token}`)).toBe(true);
    const serviceBindingResponse = await call("/admin/api/issues", { headers: { Origin: "https://aprism.bdev.io" } });
    expect(serviceBindingResponse.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const disabled = await handle(new Request("https://api.example.org/admin/api/issues"), {
      ...env, ADMIN_TOKEN: undefined,
    } as Env);
    expect(disabled.status).toBe(404);
    expect((await call("/admin/api/issues", {}, "wrong")).status).toBe(401);
    expect((await call("/admin/api/issues", { headers: {} }, null)).status).toBe(401);
  });

  it("creates, edits, lists, and exposes team issues in issue and home responses", async () => {
    const created = await call("/admin/api/issues", { method: "POST", body: JSON.stringify({ ...issueInput, status: "published" }) });
    expect(created.status).toBe(201);
    const item = (await created.json() as { item: any }).item;
    expect(item).toMatchObject({ title: issueInput.title, body: issueInput.body });
    expect(item.sources[0]).toMatchObject({ title: "공공 자료 제목", attribution: issueInput.sources[0].attribution });
    const id = item.id as number;
    expect(await issueIdentities(env.DB)).toEqual(expect.arrayContaining([
      expect.objectContaining({ issue_id: id, cluster_key: `team:${id}` }),
    ]));
    await rebuildIssueClusters(env.DB, Math.floor(Date.now() / 1000));

    const listed = await call("/admin/api/issues");
    expect((await listed.json() as { items: any[] }).items.map(value => value.id)).toContain(id);
    expect((await call(`/admin/api/issues/${id}`)).status).toBe(200);

    const editedInput = { ...issueInput, title: "수정된 운영 이슈" };
    const edited = await call(`/admin/api/issues/${id}`, { method: "PUT", body: JSON.stringify(editedInput) });
    expect((await edited.json() as { item: any }).item.title).toBe(editedInput.title);
    const detail = await call(`/v1/issues/${id}`, {}, null);
    const detailBody = await detail.json() as any;
    expect(detailBody).toMatchObject({
      id, title: editedInput.title, kind: "team",
      briefing: { body: ["첫 번째 본문 문장입니다.", "두 번째 본문 문장입니다."] },
      thought_chips: issueInput.thought_chips,
    });
    expect(detailBody.briefing.perspectives[0]).toMatchObject({
      keyword: "시민 안전", source_ref: item.sources[0].article_id,
    });
    const publicList = await call("/v1/issues");
    expect((await publicList.json() as { items: any[] }).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, kind: "team", title: editedInput.title }),
    ]));
    const feed = await call("/v1/home?sort=newest", {}, null);
    expect((await feed.json() as { items: any[] }).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, title: editedInput.title, kind: "team" }),
    ]));
  });

  it("lists reported comments and supports reversible hide followed by delete", async () => {
    const team = await call("/admin/api/issues", { method: "POST", body: JSON.stringify({ ...issueInput, status: "published" }) });
    const issueId = (await team.json() as { item: any }).item.id as number;
    const articleId = (await (await call(`/v1/issues/${issueId}`)).json() as any).articles[0].id as number;
    await env.DB.prepare("INSERT INTO users(id,email,password_hash,created_at) VALUES(901,'admin-test@example.org','x',1)").run();
    const inserted = await env.DB.prepare("INSERT INTO comments(user_id,article_id,issue_id,body,created_at) VALUES(901,?,?,?,?)")
      .bind(articleId, issueId, "문제 댓글", 2).run();
    const commentId = Number(inserted.meta.last_row_id);
    await env.DB.prepare("INSERT INTO comment_reports(comment_id,reporter_id,reason,note,block_user,created_at) VALUES(?,901,'스팸·광고',NULL,0,3)")
      .bind(commentId).run();
    const reports = await call("/admin/api/comments?status=reported");
    expect((await reports.json() as { items: any[] }).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: commentId, reports: expect.arrayContaining([expect.objectContaining({ reason: "스팸·광고" })]) }),
    ]));

    expect((await call(`/admin/api/comments/${commentId}/hide`, { method: "POST" })).status).toBe(200);
    const publicList = await call(`/v1/issues/${issueId}/comments`, {}, null);
    expect(JSON.stringify(await publicList.json())).not.toContain("문제 댓글");
    expect((await call(`/admin/api/comments/${commentId}/unhide`, { method: "POST" })).status).toBe(200);
    expect(JSON.stringify(await (await call(`/v1/issues/${issueId}/comments`, {}, null)).json())).toContain("문제 댓글");
    expect((await call(`/admin/api/comments/${commentId}`, { method: "DELETE" })).status).toBe(200);
    expect(JSON.stringify(await (await call(`/v1/issues/${issueId}/comments`, {}, null)).json())).not.toContain("문제 댓글");
  });

  it("rejects invalid issue fields server-side", async () => {
    const invalid = { ...issueInput, image_url: "javascript:alert(1)" };
    expect((await call("/admin/api/issues", { method: "POST", body: JSON.stringify(invalid) })).status).toBe(400);
  });

  it("defaults new team issues to drafts, excludes drafts publicly, and records publish transitions", async () => {
    const uniqueInput = { ...issueInput, sources:[{...issueInput.sources[0],url:"https://source.example.org/draft-delete"}] };
    const created = await call("/admin/api/issues", { method: "POST", body: JSON.stringify(uniqueInput) });
    const item = (await created.json() as { item: any }).item;
    expect(item.status).toBe("draft");
    expect((await call(`/v1/issues/${item.id}`, {}, null)).status).toBe(404);
    expect((await call(`/v1/articles/${item.sources[0].article_id}`,{},null)).status).toBe(404);
    expect((await (await call("/v1/articles?q=공공 자료 제목",{},null)).json() as any).items)
      .not.toEqual(expect.arrayContaining([expect.objectContaining({id:item.sources[0].article_id})]));
    expect((await call("/v1/home?sort=newest", {}, null)).status).toBe(200);
    expect((await call(`/admin/api/issues/${item.id}/publish`, { method: "POST" })).status).toBe(200);
    expect((await call(`/v1/issues/${item.id}`, {}, null)).status).toBe(200);
    expect((await call(`/admin/api/issues/${item.id}/unpublish`, { method: "POST" })).status).toBe(200);
    expect((await call(`/v1/issues/${item.id}`, {}, null)).status).toBe(404);
    expect((await call(`/admin/api/issues/${item.id}`,{method:"DELETE"})).status).toBe(200);
    expect((await call(`/admin/api/issues/${item.id}`)).status).toBe(404);
    expect(await env.DB.prepare("SELECT id FROM articles WHERE id=?").bind(item.sources[0].article_id).first()).toBeNull();
    const log = await call("/admin/api/audit-log?target_type=team_issue");
    expect((await log.json() as any).items.map((entry: any) => entry.actor)).toContain("ADMIN");
  });

  it("resolves reports and removes them from unresolved lists", async () => {
    const userId = 991;
    await env.DB.prepare("INSERT INTO users(id,email,password_hash,created_at) VALUES(?,?,?,?)")
      .bind(userId,`report-${userId}@example.org`,"never-return-this-hash",1).run();
    const issueId = 800001;
    const articleId = 800002;
    await env.DB.prepare("INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?,?)")
      .bind(articleId,`https://example.org/${articleId}`,"테스트 기사","기관","사회","2026-01-01",1).run();
    await env.DB.prepare("INSERT INTO comments(id,user_id,article_id,issue_id,body,created_at) VALUES(?,?,?,?,?,?)")
      .bind(800003,userId,articleId,issueId,"신고 댓글",2).run();
    await env.DB.prepare("INSERT INTO comment_reports(id,comment_id,reporter_id,reason,block_user,created_at) VALUES(?,?,?,?,?,?)")
      .bind(800004,800003,userId,"스팸·광고",0,3).run();
    const before = await call("/admin/api/reports");
    expect((await before.json() as any).items).toEqual(expect.arrayContaining([expect.objectContaining({ id:800004,resolution:null })]));
    expect((await call("/admin/api/reports/800004/resolve",{method:"POST",body:JSON.stringify({resolution:"rejected"})})).status).toBe(200);
    expect((await (await call("/admin/api/reports")).json() as any).items).not.toEqual(expect.arrayContaining([expect.objectContaining({id:800004})]));
    await env.DB.prepare("INSERT INTO comment_reports(id,comment_id,reporter_id,reason,block_user,created_at) VALUES(800005,800003,?,'기타',0,4)").bind(userId).run();
    expect((await call("/admin/api/reports/800005/resolve",{method:"POST",body:JSON.stringify({resolution:"processed"})})).status).toBe(200);
    expect((await call("/admin/api/comments?status=reported")).status).toBe(200);
    expect((await (await call("/admin/api/audit-log?action=report.rejected")).json() as any).items)
      .toEqual(expect.arrayContaining([expect.objectContaining({actor:"ADMIN",target_id:"800004"})]));
  });

  it("searches users without exposing credentials and rejects UGC writes while suspended", async () => {
    const userId = 992;
    const userToken = "a".repeat(43);
    const tokenHash = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(userToken)))))
      .replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
    await env.DB.prepare("INSERT INTO users(id,email,password_hash,nickname,created_at) VALUES(?,?,?,?,?)")
      .bind(userId,"private@example.org","NEVER-EXPOSE-HASH","관리자검색",10).run();
    await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)")
      .bind(tokenHash,userId,Math.floor(Date.now()/1000)+3600).run();
    const search = await call("/admin/api/users?q=관리자검색");
    const serialized = JSON.stringify(await search.json());
    expect(serialized).toContain("private@example.org");
    expect(serialized).not.toContain("NEVER-EXPOSE-HASH");
    expect((await call(`/admin/api/users/${userId}/suspend`,{method:"POST",body:JSON.stringify({reason:"테스트"})})).status).toBe(200);
    expect(await isUserSuspended(env.DB,userId)).toBe(true);
    for (const [path,method] of [["/v1/me/thoughts","POST"],["/v1/issues/1/comments","POST"],["/v1/comments/1/report","POST"],["/v1/comments/1","PATCH"]] as const) {
      const blocked = await handle(new Request(`https://api.example.org${path}`,{method,headers:{Authorization:`Bearer ${userToken}`,"Content-Type":"application/json"},body:JSON.stringify({body:"차단되어야 함"})}),{...env} as Env);
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toEqual({error:"user_suspended"});
    }
    expect((await call(`/admin/api/users/${userId}/unsuspend`,{method:"POST"})).status).toBe(200);
    expect(await isUserSuspended(env.DB,userId)).toBe(false);
  });

  it("publishes notices newest first and hides drafts from the public endpoint", async () => {
    const draft = await call("/admin/api/notices",{method:"POST",body:JSON.stringify({title:"비공개",body:"숨김",published:false,pinned:false})});
    expect(draft.status).toBe(201);
    const draftItem = (await draft.json() as any).item;
    expect((await (await call("/v1/notices",{},null)).json() as any).items).not.toContainEqual(expect.objectContaining({id:draftItem.id}));
    const published = await call(`/admin/api/notices/${draftItem.id}`,{method:"PUT",body:JSON.stringify({title:"공지",body:"공개 내용",published:true,pinned:false})});
    expect(published.status).toBe(200);
    expect((await (await call("/v1/notices",{},null)).json() as any).items[0]).toMatchObject({id:draftItem.id,title:"공지"});
    expect((await call(`/admin/api/notices/${draftItem.id}`,{method:"DELETE"})).status).toBe(200);
  });

  it("filters crawled issues, applies ordered pins, and clears briefing backoff on regeneration", async () => {
    const generation = await env.DB.prepare("SELECT generation_id FROM issue_generation_state WHERE singleton=1").first<{generation_id:string}>();
    const articleId = 880001;
    const issueId = 880002;
    await env.DB.prepare("INSERT INTO articles(id,url,title,provider,category,published_at,fetched_at,body) VALUES(?,?,?,?,?,?,?,?)")
      .bind(articleId,"https://example.org/crawled","크롤 관리 대상","기관","사회","2026-01-01",1,"본문").run();
    await env.DB.prepare("INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,briefing_data) VALUES(?,?,?,?,?,?,?,?)")
      .bind(generation!.generation_id,issueId,"admin-test-cluster","크롤 관리 대상","사회",1,1,'{"body":["old"]}').run();
    await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES(?,?,?)")
      .bind(generation!.generation_id,"admin-test-cluster",articleId).run();
    await env.DB.prepare("INSERT INTO summary_backoff(kind,target_id,attempts,last_attempt) VALUES('issue',?,5,1)").bind(issueId).run();
    expect((await call(`/admin/api/crawled-issues?q=크롤 관리 대상`)).status).toBe(200);
    expect((await call(`/admin/api/crawled-issues/${issueId}/pin`,{method:"POST"})).status).toBe(200);
    const publicList = await call("/v1/issues",{},null);
    expect((await publicList.json() as any).items[0].id).toBe(issueId);
    expect((await call(`/admin/api/crawled-issues/${issueId}/regenerate-briefing`,{method:"POST"})).status).toBe(200);
    expect(await env.DB.prepare("SELECT briefing_data FROM issue_generation_issues WHERE issue_id=?").bind(issueId).first("briefing_data")).toBeNull();
    expect(await env.DB.prepare("SELECT target_id FROM summary_backoff WHERE kind='issue' AND target_id=?").bind(issueId).first()).toBeNull();
    expect((await call(`/admin/api/crawled-issues/${issueId}/hide`,{method:"POST"})).status).toBe(200);
    expect((await call(`/v1/issues/${issueId}`,{},null)).status).toBe(404);
    expect((await call("/v1/home?sort=newest",{},null)).status).toBe(200);
    await env.DB.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at)
      VALUES(?,?,?,?,1,1)`).bind(issueId,"admin-test-cluster","크롤 관리 대상","사회").run();
    await env.DB.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueId,articleId).run();
    await env.DB.prepare("DELETE FROM issue_generation_issues WHERE generation_id=? AND issue_id=?").bind(generation!.generation_id,issueId).run();
    const persistedState = (await call(`/admin/api/crawled-issues?q=크롤 관리 대상`)).json();
    expect((await persistedState as any).items).toEqual(expect.arrayContaining([expect.objectContaining({id:issueId,hidden_at:expect.any(Number),pinned_position:1})]));
    await env.DB.prepare("INSERT INTO issue_admin_state(issue_id,pinned_position,updated_at) VALUES(991001,2,1),(991002,3,1)").run();
    const cappedId = 880003;
    await env.DB.prepare("INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,'사회',1,1)")
      .bind(cappedId,"pin-cap-cluster","pin cap").run();
    expect((await call(`/admin/api/crawled-issues/${cappedId}/pin`,{method:"POST"})).status).toBe(409);
    expect((await call(`/admin/api/crawled-issues/${issueId}/unhide`,{method:"POST"})).status).toBe(200);
    expect((await call(`/v1/issues/${issueId}`,{},null)).status).toBe(200);
  });

  it("returns the dashboard counters and scheduled run summary contract", async () => {
    await env.DB.prepare("INSERT INTO scheduled_run_summaries(started_at,finished_at,status,summary_json) VALUES(1,2,'ok','{\"clusters\":3}')").run();
    // An AI-only run finishes later but is not the scheduled ingestion summary.
    await env.DB.prepare("INSERT INTO scheduled_run_summaries(started_at,finished_at,status,summary_json) VALUES(3,4,'ok','{\"kind\":\"ai\",\"clusters\":0}')").run();
    const result = await call("/admin/api/dashboard");
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      day:{time_zone:"Asia/Seoul",signups:expect.any(Number),comments:expect.any(Number),reports:expect.any(Number)},
      open_reports:expect.any(Number),
      issues:{live:expect.any(Number),archived:expect.any(Number),team_published:expect.any(Number),team_draft:expect.any(Number),hidden:expect.any(Number)},
      ai_spend:{month:expect.stringMatching(/^\d{4}-\d{2}$/),spent_micros:expect.any(Number)},
      last_scheduled_run:{status:"ok",summary:{clusters:3}},
    });
  });
});
