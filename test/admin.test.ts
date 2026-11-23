/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import { adminTokenMatches } from "../src/adapters/admin";
import { handle } from "../src/entry/router";
import { rebuildIssueClusters, issueIdentities } from "../src/adapters/issues";
import { initializeSchema } from "./setup-db";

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
    const created = await call("/admin/api/issues", { method: "POST", body: JSON.stringify(issueInput) });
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
    const team = await call("/admin/api/issues", { method: "POST", body: JSON.stringify(issueInput) });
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
});
