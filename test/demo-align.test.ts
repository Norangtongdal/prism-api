/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }

async function call(path: string, init: RequestInit = {}, envOverride?: Env): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), envOverride ?? env);
}

async function signup(email: string): Promise<{ token: string; id: number }> {
  const response = await call("/v1/auth/register", { method: "POST", headers: { "CF-Connecting-IP": email }, body: JSON.stringify({ email, password: "strong-passphrase-1" }) });
  expect(response.status).toBe(200);
  const { token } = await response.json() as { token: string };
  const user = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first<{ id: number }>();
  return { token, id: user!.id };
}

async function createIssue(email: string): Promise<{ articleId: number; issueId: number; userId: number; token: string }> {
  const author = await signup(email);
  await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
    .bind(`https://example.com/align-${crypto.randomUUID()}`, "정렬 확인 이슈", "test", "사회", "today", 1).run();
  const article = await env.DB.prepare("SELECT id FROM articles ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(`align-${crypto.randomUUID()}`, "정렬 확인 이슈", "사회", 1, 1).run();
  const issue = await env.DB.prepare("SELECT id FROM issues ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)").bind(issue!.id, article!.id).run();
  await env.DB.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at)
    SELECT id,cluster_key,title,category,created_at,updated_at FROM issues WHERE id=?`).bind(issue!.id).run();
  await env.DB.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issue!.id, article!.id).run();
  return { articleId: article!.id, issueId: issue!.id, userId: author.id, token: author.token };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe("demo alignment contract", () => {
  beforeAll(async () => { await initializeSchema(env.DB); });

  it("checks nickname availability with suggestions for 2–12 characters", async () => {
    const name = `중복${crypto.randomUUID().slice(0, 4)}`;
    const first = await call("/v1/auth/anonymous", {
      method: "POST", headers: { "CF-Connecting-IP": "nick-a" },
      body: JSON.stringify({ device_id: `dev-${crypto.randomUUID()}`, nickname: name }),
    });
    expect(first.status).toBe(200);
    const taken = await (await call(`/v1/nickname/check?nickname=${encodeURIComponent(name)}`)).json() as { available: boolean; suggestions: string[] };
    expect(taken.available).toBe(false);
    expect(taken.suggestions.length).toBeGreaterThan(0);
    expect(taken.suggestions.every(suggestion => Array.from(suggestion).length <= 12)).toBe(true);
    const free = await (await call(`/v1/nickname/check?nickname=${encodeURIComponent(`빈${crypto.randomUUID().slice(0, 6)}`)}`)).json() as { available: boolean };
    expect(free.available).toBe(true);
  });

  it("stores the accepted consents and version on the account", async () => {
    const device = `dev-${crypto.randomUUID()}`;
    const response = await call("/v1/auth/anonymous", {
      method: "POST", headers: { "CF-Connecting-IP": "consent-a" },
      body: JSON.stringify({
        device_id: device, nickname: `동의${crypto.randomUUID().slice(0, 4)}`,
        consents: { terms: true, privacy: true, age14: true, comments: true },
      }),
    });
    expect(response.status).toBe(200);
    const row = await env.DB.prepare("SELECT consents_json,consent_version FROM users WHERE device_key=?").bind(device)
      .first<{ consents_json: string; consent_version: string }>();
    expect(JSON.parse(row!.consents_json)).toEqual({ terms: true, privacy: true, age14: true, comments: true });
    expect(row!.consent_version).toBe("2026-12-10-v1");
    const missing = await call("/v1/auth/anonymous", {
      method: "POST", headers: { "CF-Connecting-IP": "consent-b" },
      body: JSON.stringify({
        device_id: `dev-${crypto.randomUUID()}`, nickname: `거부${crypto.randomUUID().slice(0, 4)}`,
        consents: { terms: true, privacy: true, age14: true },
      }),
    });
    expect(missing.status).toBe(400);
  });

  it("records bounded app events for the owning issue", async () => {
    const { articleId, issueId, token } = await createIssue("align-events@example.org");
    const response = await call("/v1/events", {
      method: "POST", headers: auth(token),
      body: JSON.stringify({ events: [
        { article: String(articleId), step: "briefing", action: "enter", value: "" },
        { article: String(articleId), step: "comment", action: "send", value: "15" },
      ] }),
    });
    expect(response.status).toBe(200);
    const rows = await env.DB.prepare("SELECT issue_id,step,action FROM app_events WHERE issue_id=? ORDER BY id").bind(issueId).all<{ issue_id: number; step: string; action: string }>();
    expect(rows.results).toEqual([{ issue_id: issueId, step: "briefing", action: "enter" }, { issue_id: issueId, step: "comment", action: "send" }]);
  });

  it("stores demo thought records and hides skipped rows from activity", async () => {
    const { issueId, token } = await createIssue("align-thought@example.org");
    const answers = {
      s1Key: "시험의 공정성", s1Clue: null, s1Text: "", s2Index: 0, s2Clue: null, s2Text: "",
      s3Keywords: ["설명 능력"], s3Unknown: false, s3Clue: null, s3Text: "풀이를 말로 설명하면 좋겠어요.",
    };
    const first = await call("/v1/me/thoughts", {
      method: "POST", headers: auth(token),
      body: JSON.stringify({ issue_id: issueId, mode: "comment_draft", answers, draft_initial: "초안", draft_final: "초안", draft_source: "ai", draft_form: 2 }),
    });
    expect(first.status).toBe(201);
    const skipped = await call("/v1/me/thoughts", {
      method: "POST", headers: auth(token), body: JSON.stringify({ issue_id: issueId, mode: "skipped" }),
    });
    expect(skipped.status).toBe(201);
    const list = await (await call("/v1/me/thoughts", { headers: auth(token) })).json() as { items: Array<{ mode: string; draft_final: string; draft_form: number }> };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ mode: "comment_draft", draft_final: "초안", draft_form: 2 });
  });

  it("stores v2 answers together with the demo mode and draft fields", async () => {
    const { issueId, token } = await createIssue("align-v2-mode@example.org");
    const body = {
      issue_id: issueId,
      thought_v2: {
        answers: {
          step1: { kind: "choice", value: "생활 방식 변화" },
          step2: { keywords: ["영향받는 사람"], text: "메모", clue: null },
          step3: { keywords: ["필요한 기준"], text: "", clue: null },
        },
        draft: "초안",
      },
      mode: "private",
      draft_initial: "초안",
      draft_final: "초안",
      draft_source: "template",
      draft_form: 1,
    };
    const saved = await call("/v1/me/thoughts", { method: "POST", headers: auth(token), body: JSON.stringify(body) });
    expect(saved.status, await saved.clone().text()).toBe(201);
    const row = await env.DB.prepare("SELECT mode,draft_source,draft_form FROM thoughts WHERE issue_id=? ORDER BY id DESC LIMIT 1").bind(issueId)
      .first<{ mode: string; draft_source: string; draft_form: number }>();
    expect(row).toMatchObject({ mode: "private", draft_source: "template", draft_form: 1 });
  });

  it("enforces the 500-character and five-per-minute comment limits", async () => {
    const { issueId, token } = await createIssue("align-comments@example.org");
    const long = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(token), body: JSON.stringify({ body: "가".repeat(501) }),
    });
    expect(long.status).toBe(400);
    for (let index = 0; index < 5; index += 1) {
      const posted = await call(`/v1/issues/${issueId}/comments`, {
        method: "POST", headers: auth(token), body: JSON.stringify({ body: `확인 댓글 ${index}` }),
      });
      expect(posted.status).toBe(201);
    }
    const limited = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(token), body: JSON.stringify({ body: "여섯 번째 댓글" }),
    });
    expect(limited.status).toBe(429);
  });

  it("returns a per-form template draft when the provider is unavailable", async () => {
    const answers = {
      step1: { kind: "choice", value: "아직 잘 모르겠어요" },
      step2: { keywords: ["아직 모르겠어요"], text: "", clue: null },
      step3: { keywords: [], text: "아직 판단하기 어려워요." },
    };
    const response = await call("/v1/ai/thought-draft", {
      method: "POST", headers: auth((await signup("align-draft@example.org")).token),
      body: JSON.stringify({ answers, form: 3 }),
    }, { ...env, OPENROUTER_API_KEY: "" });
    expect(response.status).toBe(200);
    const draft = await response.json() as { draft: string; source: string; form: number };
    expect(draft).toMatchObject({ source: "template", form: 3 });
    expect(draft.draft.trim().length).toBeGreaterThan(0);
  });

  it("serves the operator overview and CSV export", async () => {
    const now = Math.floor(Date.now() / 1000);
    const operator = await signup("align-overview@example.org");
    await env.DB.prepare(`INSERT INTO team_issues(id,category,title,summary,body,thought_chips_json,created_at,updated_at,status)
      VALUES(90001,'사회','운영 확인','요약','본문','{"important":[],"opposing_concerns":[]}',?,?, 'published')`).bind(now, now).run();
    await env.DB.prepare("INSERT INTO app_events(user_id,issue_id,article,step,action,value,created_at) VALUES(?,90001,'1','briefing','enter','',?)").bind(operator.id, now).run();
    await env.DB.prepare(`INSERT INTO thoughts(user_id,issue_id,body,created_at,updated_at,mode,answers_json,draft_final,draft_source,draft_form)
      VALUES(?,90001,'초안',?,?,'private','{"step1":{"kind":"choice","value":"시험의 공정성"}}','초안','ai',2)`).bind(operator.id, now, now).run();
    const token = "align-admin-token";
    const overview = await call("/admin/api/overview", { headers: auth(token) }, { ...env, ADMIN_TOKEN: token });
    expect(overview.status).toBe(200);
    const data = await overview.json() as { users: number; issues: Array<{ id: number; funnel: { briefing: number }; s1: Record<string, number>; sources: Array<{ form: number }> }> };
    const issue = data.issues.find(item => item.id === 90001)!;
    expect(issue.funnel.briefing).toBe(1);
    expect(issue.s1["시험의 공정성"]).toBe(1);
    expect(issue.sources.some(source => source.form === 2)).toBe(true);
    const csv = await call("/admin/api/export?table=participants", { headers: auth(token) }, { ...env, ADMIN_TOKEN: token });
    expect(csv.status).toBe(200);
    expect(csv.headers.get("Content-Type")).toContain("text/csv");
    const csvText = await csv.text();
    expect(csvText.startsWith("nickname") || csvText.startsWith("\uFEFFnickname")).toBe(true);
    const force = await call("/admin/api/issues/90001/regenerate-map", { method: "POST", headers: auth(token) }, { ...env, ADMIN_TOKEN: token });
    expect(force.status).toBe(200);
    expect(await force.json()).toMatchObject({ action: "regenerate-map", started: true });
  });
});
