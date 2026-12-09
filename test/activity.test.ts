/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import migration from "../migrations/0014_activity_briefing.sql?raw";
import { issueIsNew } from "../src/core/activity";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), env);
}

async function signup(email: string): Promise<{ id: number; token: string }> {
  const response = await call("/v1/auth/register", { method: "POST", headers: { "CF-Connecting-IP": email }, body: JSON.stringify({ email, password: "strong-passphrase-1" }) });
  expect(response.status).toBe(200);
  const { token } = await response.json() as { token: string };
  const row = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first<{ id: number }>();
  return { id: row!.id, token };
}

async function createIssue(email: string): Promise<{ issueId: number; articleId: number; owner: { id: number; token: string } }> {
  const owner = await signup(email);
  const now = Math.floor(Date.now() / 1000);
  const article = await env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at,summary,summary_model)
    VALUES(?,?,?,?,?,?,?,?) RETURNING id`).bind(`https://example.com/activity-${crypto.randomUUID()}`, "활동 이슈 기사", "test", "사회", "today", now, "요약", "test/model").first<{ id: number }>();
  const cluster = `activity-${crypto.randomUUID()}`;
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(cluster, "주말 통행 제한 이슈", "사회", now, now + 60).run();
  const issue = await env.DB.prepare("SELECT id FROM issues WHERE cluster_key=?").bind(cluster).first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)").bind(issue!.id, article!.id).run();
  await env.DB.prepare(`INSERT INTO issue_generation_issues(generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model,briefing_data)
    VALUES('legacy',?,?,?,?,?,?,?,?,?)`).bind(issue!.id, cluster, "주말 통행 제한 이슈", "사회", now, now + 60, "요약", "test/model",
      JSON.stringify({ body: ["확인된 본문 문장입니다."], unconfirmed: [], perspectives: ["이동 편의", "대기질 개선"].map(keyword => ({ name: keyword, keyword, claim: `${keyword}에 대한 주장입니다.`, evidence: "확인된 근거입니다.", alternative: null, source_ref: article!.id })), concerns: ["상권 영향"], related: [] })).run();
  await env.DB.prepare("INSERT INTO issue_generation_articles(generation_id,cluster_key,article_id) VALUES('legacy',?,?)").bind(cluster, article!.id).run();
  return { issueId: issue!.id, articleId: article!.id, owner };
}

async function nextPoolIssueId(): Promise<number> {
  const row = await env.DB.prepare(`SELECT COALESCE(MAX(id),0)+1 id FROM (
    SELECT issue_id id FROM issue_generation_issues
    UNION ALL SELECT issue_id id FROM archived_issues
    UNION ALL SELECT id FROM team_issues
    UNION ALL SELECT id FROM issues
  )`).first<{ id: number }>();
  return row!.id;
}

async function insertPoolArticle(issueId: number): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at)
    VALUES(?,?,?,?,?,?) RETURNING id`)
    .bind(`https://example.com/thought-pool-${issueId}`, `생각 이슈 ${issueId}`, "test", "사회", "today", now)
    .first<{ id: number }>();
  return row!.id;
}

async function saveV2Thought(issueId: number, token: string, step1: { kind: "choice" | "custom"; value: string }) {
  return call("/v1/me/thoughts", {
    method: "POST",
    headers: auth(token),
    body: JSON.stringify({
      issue_id: issueId,
      thought_v2: {
        answers: {
          step1,
          step2: { keywords: ["영향"], text: "" },
          step3: { keywords: ["기준"], text: "" },
        },
        draft: "사용자가 작성한 비공개 생각 초안이에요.",
      },
    }),
  });
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
beforeAll(() => initializeSchema(env.DB));

describe("Activity and M01 private records", () => {
  it("backfills saved and thought issue IDs through issue_articles without rewriting article IDs", async () => {
    const { issueId, articleId, owner } = await createIssue("activity-backfill@example.org");
    await env.DB.prepare("INSERT INTO saved(user_id,article_id) VALUES(?,?)").bind(owner.id, articleId).run();
    await env.DB.prepare("INSERT INTO thoughts(user_id,article_id,body,created_at) VALUES(?,?,?,?)").bind(owner.id, articleId, "legacy thought", 1).run();
    const statements = migration.split(";").map(sql => sql.trim()).filter(sql => sql.startsWith("UPDATE "));
    await env.DB.batch(statements.map(statement => env.DB.prepare(statement)));
    const saved = await env.DB.prepare("SELECT article_id,issue_id,saved_at FROM saved WHERE user_id=?").bind(owner.id).first<{ article_id: number; issue_id: number; saved_at: number }>();
    const thought = await env.DB.prepare("SELECT article_id,issue_id,updated_at FROM thoughts WHERE user_id=?").bind(owner.id).first<{ article_id: number; issue_id: number; updated_at: number }>();
    expect(saved).toMatchObject({ article_id: articleId, issue_id: issueId });
    expect(saved!.saved_at).toBeGreaterThan(0);
    expect(thought).toMatchObject({ article_id: articleId, issue_id: issueId, updated_at: 1 });
  });

  it("saves and unsaves by issue, returns new-story state relative to save and last-view time", async () => {
    const { issueId, articleId, owner } = await createIssue("activity-save@example.org");
    const unsavedSibling = await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?) RETURNING id")
      .bind(`https://example.com/activity-sibling-${crypto.randomUUID()}`, "저장하지 않은 같은 이슈 기사", "test", "사회", "today", 1).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueId, unsavedSibling!.id).run();
    expect(issueIsNew(201, 100, 150)).toBe(true);
    expect(issueIsNew(150, 100, 150)).toBe(false);
    expect((await call(`/v1/issues/${issueId}/saved`, { method: "POST" })).status).toBe(401);
    const saved = await call(`/v1/issues/${issueId}/saved`, { method: "POST", headers: auth(owner.token) });
    expect(saved.status, await saved.clone().text()).toBe(200);
    const first = (await saved.json() as { items: Array<{ id: number; issue_id: number; is_new: boolean; saved_at: number; articles: unknown[] }> }).items;
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ id: issueId, issue_id: issueId, is_new: true, articles: expect.any(Array) });
    expect(first[0].saved_at).toBeGreaterThan(0);
    const otherOwner = await signup("activity-save-other@example.org");
    const otherSaved = await call("/v1/me/saved-issues", { headers: auth(otherOwner.token) });
    expect((await otherSaved.json() as { items: unknown[] }).items).toEqual([]);
    await call(`/v1/issues/${issueId}/saved`, { method: "DELETE", headers: auth(otherOwner.token) });
    const ownerStillSaved = await call("/v1/me/saved-issues", { headers: auth(owner.token) });
    expect((await ownerStillSaved.json() as { items: unknown[] }).items).toHaveLength(1);
    await env.DB.prepare("INSERT OR REPLACE INTO home_view_cursors(user_id,last_viewed_at) VALUES(?,?)").bind(owner.id, first[0].saved_at + 60).run();
    const viewed = await call("/v1/me/saved-issues", { headers: auth(owner.token) });
    expect((await viewed.json() as { items: Array<{ is_new: boolean }> }).items[0].is_new).toBe(false);
    const legacySaved = await call(`/v1/me/saved/${articleId}`, { method: "POST", headers: auth(owner.token) });
    expect(legacySaved.status).toBe(200);
    const legacyItems = (await legacySaved.json() as { items: Array<Record<string, unknown>> }).items;
    expect(legacyItems).toContainEqual(expect.objectContaining({ id: articleId, title: "활동 이슈 기사" }));
    expect(legacyItems.every(item => !Object.hasOwn(item, "articles"))).toBe(true);
    const legacyList = await call("/v1/me/saved", { headers: auth(owner.token) });
    const legacyArticleItems = (await legacyList.json() as { items: Array<Record<string, unknown>> }).items;
    expect(legacyArticleItems).toContainEqual(expect.objectContaining({ id: articleId }));
    expect(legacyArticleItems).not.toContainEqual(expect.objectContaining({ id: unsavedSibling!.id }));
    expect((await call(`/v1/me/saved/${articleId}`, { method: "DELETE", headers: auth(owner.token) })).status).toBe(200);
    const removed = await call(`/v1/issues/${issueId}/saved`, { method: "DELETE", headers: auth(owner.token) });
    expect((await removed.json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it("validates, scopes, edits, and deletes structured M01 thoughts by owner", async () => {
    const { issueId, owner } = await createIssue("activity-thought@example.org");
    expect((await call("/v1/me/thoughts", { headers: auth(owner.token) })).status).toBe(200);
    expect((await call("/v1/me/thoughts")).status).toBe(401);
    const payload = { issue_id: issueId, q1: { kind: "choice", value: "이동 편의" }, q2_text: "대체 이동 수단을 함께 검토해야 해요.", q3: { kind: "custom", value: "주말 장보기 동선" } };
    expect((await call("/v1/me/thoughts", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ ...payload, q2_text: "x".repeat(501) }) })).status).toBe(400);
    expect((await call("/v1/me/thoughts", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ ...payload, q1: { kind: "choice", value: "없는 관점" } }) })).status).toBe(400);
    expect((await call("/v1/me/thoughts", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ ...payload, q3: { kind: "custom", value: "x".repeat(121) } }) })).status).toBe(400);
    const skippedQ1 = await call("/v1/me/thoughts", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ ...payload, q1: null }) });
    expect(skippedQ1.status).toBe(201);
    const skippedList = await call("/v1/me/thoughts", { headers: auth(owner.token) });
    expect((await skippedList.json() as { items: Array<{ q1: unknown }> }).items[0].q1).toBeNull();
    const created = await call("/v1/me/thoughts", { method: "POST", headers: auth(owner.token), body: JSON.stringify(payload) });
    expect(created.status).toBe(201);
    const thought = await created.json() as { id: number; issue_id: number; title: string; q1: { value: string }; q3: { value: string }; is_private: boolean };
    expect(thought).toMatchObject({ issue_id: issueId, title: "주말 통행 제한 이슈", q1: { value: "이동 편의" }, q3: { value: "주말 장보기 동선" }, is_private: true });
    const other = await signup("activity-thought-other@example.org");
    expect((await call(`/v1/me/thoughts/${thought.id}`, { method: "PATCH", headers: auth(other.token), body: JSON.stringify(payload) })).status).toBe(404);
    const customEdit = { ...payload, q2_text: "수정된 이유", q3: { kind: "custom", value: "수정된 직접 입력 우려" } };
    const updated = await call(`/v1/me/thoughts/${thought.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify(customEdit) });
    expect(updated.status).toBe(200);
    expect((await updated.json() as { q2_text: string; q3: { kind: string; value: string }; updated_at: number })).toMatchObject({
      q2_text: "수정된 이유", q3: { kind: "custom", value: "수정된 직접 입력 우려" },
    });
    expect((await call(`/v1/me/thoughts/${thought.id}`, { method: "DELETE", headers: auth(other.token) })).status).toBe(404);
    expect((await call(`/v1/me/thoughts/${thought.id}`, { method: "DELETE", headers: auth(owner.token) })).status).toBe(200);
    const listed = await call("/v1/me/thoughts", { headers: auth(owner.token) });
    expect((await listed.json() as { items: Array<{ q1: unknown }> }).items).toMatchObject([{ q1: null }]);
  });

  it("limits Q3 choices to the issue's AI concerns and keeps an already-saved choice editable", async () => {
    const { issueId, owner } = await createIssue("activity-q3@example.org");
    const payload = { issue_id: issueId, q1: null, q2_text: "대체 이동 수단을 함께 검토해야 해요.", q3: { kind: "choice", value: "상권 영향" } };
    const created = await call("/v1/me/thoughts", { method: "POST", headers: auth(owner.token), body: JSON.stringify(payload) });
    expect(created.status).toBe(201);
    const thought = await created.json() as { id: number; q3_options: string[]; q3: unknown };
    expect(thought).toMatchObject({ q3: { kind: "choice", value: "상권 영향" }, q3_options: ["상권 영향"] });
    expect((await call("/v1/me/thoughts", { method: "POST", headers: auth(owner.token), body: JSON.stringify({ ...payload, q3: { kind: "choice", value: "상권 위축" } }) })).status).toBe(400);
    await env.DB.prepare("UPDATE thoughts SET q3_json=? WHERE id=?").bind(JSON.stringify({ kind: "choice", value: "상권 위축" }), thought.id).run();
    const kept = await call(`/v1/me/thoughts/${thought.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ ...payload, q3: { kind: "choice", value: "상권 위축" } }) });
    expect(kept.status).toBe(200);
    expect((await call(`/v1/me/thoughts/${thought.id}`, { method: "PATCH", headers: auth(owner.token), body: JSON.stringify({ ...payload, q3: { kind: "choice", value: "주변 도로 혼잡" } }) })).status).toBe(400);
  });

  it("serves adaptive AI fallbacks and stores the complete private v2 thought record", async () => {
    const { issueId, owner } = await createIssue("activity-thought-v2@example.org");
    await env.DB.prepare("INSERT OR IGNORE INTO issue_generations(generation_id,created_at) VALUES('legacy',?)")
      .bind(Math.floor(Date.now() / 1000)).run();
    await env.DB.prepare("INSERT OR REPLACE INTO issue_generation_state(singleton,generation_id) VALUES(1,'legacy')").run();
    await env.DB.prepare("UPDATE issue_generation_issues SET briefing_data=? WHERE generation_id='legacy' AND issue_id=?")
      .bind(JSON.stringify({
        body: ["확인된 본문 문장입니다."], unconfirmed: [], perspectives: [], concerns: [], related: [],
        thought_start: { question: "이 이슈에서 가장 신경 쓰이는 점은 무엇인가요?", issues: ["시험의 공정성", "지식 시험의 의미", "감시 확대", "접근성 격차"] },
      }), issueId).run();

    const headers = auth(owner.token);
    const next = await call("/v1/ai/thought-next", {
      method: "POST", headers,
      body: JSON.stringify({ issue_id: issueId, step: 2, answers: { step1: { kind: "choice", value: "시험의 공정성" } } }),
    });
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({ fallback: true, step: 2, question: expect.stringMatching(/요\?$/) });
    const badChoice = await call("/v1/ai/thought-next", {
      method: "POST", headers,
      body: JSON.stringify({ issue_id: issueId, step: 2, answers: { step1: { kind: "choice", value: "없는 쟁점" } } }),
    });
    expect(badChoice.status).toBe(400);
    const draftResponse = await call("/v1/ai/thought-draft", {
      method: "POST", headers,
      body: JSON.stringify({
        answers: {
          step1: { kind: "choice", value: "시험의 공정성" },
          step2: { keywords: ["평가 기준"], text: "과정을 봐야 해요.", clue: null },
          step3: { keywords: ["설명 능력"], text: "풀이를 설명하면 좋겠어요." },
        },
      }),
    });
    expect(draftResponse.status).toBe(200);
    const draft = await draftResponse.json() as { fallback: boolean; draft: string; source: string; form: number };
    expect(draft.fallback).toBe(true);
    expect(draft.source).toBe("template");
    expect(draft.form).toBeGreaterThanOrEqual(1);
    expect(draft.form).toBeLessThanOrEqual(5);
    expect(draft.draft.trim().length).toBeGreaterThan(0);

    const payload = {
      issue_id: issueId,
      thought_v2: {
        answers: {
          step1: { kind: "choice", value: "시험의 공정성" },
          step2: { keywords: ["평가 기준"], text: "과정을 봐야 해요.", clue: null },
          step3: { keywords: ["설명 능력"], text: "풀이를 설명하면 좋겠어요." },
        },
        draft: "저는 답에 이르는 과정을 함께 평가해야 한다고 생각해요.",
      },
    };
    const saved = await call("/v1/me/thoughts", { method: "POST", headers, body: JSON.stringify(payload) });
    expect(saved.status).toBe(201);
    const record = await saved.json() as { id: number; thought_v2: unknown; body: string };
    expect(record).toMatchObject({ thought_v2: payload.thought_v2, body: payload.thought_v2.draft });
    const revisedPayload = {
      issue_id: issueId,
      thought_v2: {
        answers: {
          ...payload.thought_v2.answers,
          step3: { keywords: ["답변 과정"], text: "풀이 설명을 평가하면 좋겠어요." },
        },
        draft: "저는 정답보다 풀이 과정을 더 중요하게 평가해야 한다고 생각해요.",
      },
    };
    const revised = await call(`/v1/me/thoughts/${record.id}`, {
      method: "PATCH", headers, body: JSON.stringify(revisedPayload),
    });
    expect(revised.status).toBe(200);
    expect(await revised.json()).toMatchObject({
      body: revisedPayload.thought_v2.draft,
      thought_v2: revisedPayload.thought_v2,
    });
    const invalidV2 = await call(`/v1/me/thoughts/${record.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ ...revisedPayload, thought_v2: { ...revisedPayload.thought_v2, draft: "x".repeat(1001) } }),
    });
    expect(invalidV2.status).toBe(400);
    const legacyEdit = await call(`/v1/me/thoughts/${record.id}`, {
      method: "PATCH", headers,
      body: JSON.stringify({ issue_id: issueId, q1: null, q2_text: "legacy edit", q3: { kind: "choice", value: "상권 영향" } }),
    });
    expect(legacyEdit.status).toBe(400);
    const stillV2 = await call("/v1/me/thoughts", { headers });
    expect((await stillV2.json() as { items: Array<{ id: number; thought_v2: unknown }> }).items)
      .toContainEqual(expect.objectContaining({ id: record.id, thought_v2: revisedPayload.thought_v2 }));
    const listed = await call("/v1/me/thoughts", { headers });
    expect((await listed.json() as { items: Array<{ thought_v2: unknown }> }).items)
      .toContainEqual(expect.objectContaining({ thought_v2: revisedPayload.thought_v2 }));
  });

  it("saves and edits a private M01 thought for a published team issue using its public cached briefing", async () => {
    const owner = await signup("activity-team-thought@example.org");
    const issueId = await nextPoolIssueId();
    const articleId = await insertPoolArticle(issueId);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`INSERT INTO team_issues(id,category,title,summary,body,thought_chips_json,created_at,updated_at,status,briefing_data)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(
      issueId, "사회", "팀 이슈 생각 저장", "팀 요약", "팀 본문",
      JSON.stringify({ important: ["공정성"], opposing_concerns: ["비용"] }), now, now, "published",
      JSON.stringify({
        body: ["캐시된 팀 브리핑입니다."], unconfirmed: [], related: [], concerns: ["비용"],
        perspectives: [{ name: "공정성", keyword: "공정성", claim: "공정성 관점입니다.", evidence: "자료에서 확인돼요.", alternative: null, source_ref: articleId }],
        thought_start: { question: "무엇을 살펴볼까요?", issues: ["공정성", "비용", "신뢰", "접근성"] },
      }),
    ).run();
    await env.DB.prepare(`INSERT INTO team_issue_sources(issue_id,position,article_id,provider,title,published_at,url,attribution)
      VALUES(?,?,?,?,?,?,?,?)`).bind(issueId, 0, articleId, "test", "원문", "today", `https://example.com/thought-pool-${issueId}`, "test").run();
    try {
      const created = await saveV2Thought(issueId, owner.token, { kind: "choice", value: "공정성" });
      expect(created.status, await created.clone().text()).toBe(201);
      const record = await created.json() as { id: number; article_id: number; issue_id: number; thought_v2: unknown };
      expect(record).toMatchObject({ issue_id: issueId, article_id: articleId });

      const edited = await call(`/v1/me/thoughts/${record.id}`, {
        method: "PATCH",
        headers: auth(owner.token),
        body: JSON.stringify({
          issue_id: issueId,
          thought_v2: {
            answers: {
              step1: { kind: "choice", value: "공정성" },
              step2: { keywords: ["영향"], text: "누가 영향을 받을까요?" },
              step3: { keywords: ["기준"], text: "" },
            },
            draft: "수정한 팀 이슈 생각이에요.",
          },
        }),
      });
      expect(edited.status, await edited.clone().text()).toBe(200);
      expect(await edited.json()).toMatchObject({ issue_id: issueId, body: "수정한 팀 이슈 생각이에요." });
    } finally {
      await env.DB.prepare("DELETE FROM thoughts WHERE issue_id=?").bind(issueId).run();
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(issueId).run();
      await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(articleId).run();
    }
  });

  it("saves a private M01 thought for an archived issue", async () => {
    const owner = await signup("activity-archive-thought@example.org");
    const issueId = await nextPoolIssueId();
    const articleId = await insertPoolArticle(issueId);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at)
      VALUES(?,?,?,?,?,?)`).bind(issueId, `archive-${issueId}`, "보관된 생각 이슈", "사회", now, now).run();
    await env.DB.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueId, articleId).run();
    try {
      const created = await saveV2Thought(issueId, owner.token, { kind: "custom", value: "직접 적은 쟁점" });
      expect(created.status, await created.clone().text()).toBe(201);
      expect(await created.json()).toMatchObject({ issue_id: issueId, article_id: articleId });
    } finally {
      await env.DB.prepare("DELETE FROM thoughts WHERE issue_id=?").bind(issueId).run();
      await env.DB.prepare("DELETE FROM archived_issues WHERE issue_id=?").bind(issueId).run();
      await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(articleId).run();
    }
  });

  it("does not allow private M01 thoughts for draft team issues", async () => {
    const owner = await signup("activity-draft-team-thought@example.org");
    const issueId = await nextPoolIssueId();
    const articleId = await insertPoolArticle(issueId);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(`INSERT INTO team_issues(id,category,title,summary,body,thought_chips_json,created_at,updated_at,status)
      VALUES(?,?,?,?,?,?,?,?,?)`).bind(
      issueId, "사회", "비공개 초안 이슈", "요약", "본문",
      JSON.stringify({ important: ["공정성"], opposing_concerns: [] }), now, now, "draft",
    ).run();
    await env.DB.prepare(`INSERT INTO team_issue_sources(issue_id,position,article_id,provider,title,published_at,url,attribution)
      VALUES(?,?,?,?,?,?,?,?)`).bind(issueId, 0, articleId, "test", "원문", "today", `https://example.com/thought-pool-${issueId}`, "test").run();
    try {
      const response = await saveV2Thought(issueId, owner.token, { kind: "custom", value: "직접 적은 쟁점" });
      expect(response.status, await response.clone().text()).toBe(404);
    } finally {
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(issueId).run();
      await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(articleId).run();
    }
  });

  it("lists only the viewer's non-deleted comments with issue title", async () => {
    const { issueId, articleId, owner } = await createIssue("activity-comments@example.org");
    const other = await signup("activity-comment-other@example.org");
    await env.DB.prepare("INSERT INTO comments(user_id,article_id,issue_id,body,created_at) VALUES(?,?,?,?,?)").bind(owner.id, articleId, issueId, "own comment", 10).run();
    await env.DB.prepare("INSERT INTO comments(user_id,article_id,issue_id,body,created_at,deleted_at) VALUES(?,?,?,?,?,?)").bind(owner.id, articleId, issueId, "deleted comment", 11, 12).run();
    await env.DB.prepare("INSERT INTO comments(user_id,article_id,issue_id,body,created_at) VALUES(?,?,?,?,?)").bind(other.id, articleId, issueId, "other comment", 13).run();
    expect((await call("/v1/me/comments")).status).toBe(401);
    const response = await call("/v1/me/comments", { headers: auth(owner.token) });
    const items = (await response.json() as { items: Array<{ body: string; issue_title: string }> }).items;
    expect(items).toEqual([expect.objectContaining({ body: "own comment", issue_title: "주말 통행 제한 이슈" })]);
    // `reacted` is a JSON boolean, not SQLite's 0/1 (the app model is a bool).
    expect((items[0] as unknown as { reacted: unknown }).reacted).toBe(false);
    const own = await env.DB.prepare("SELECT id FROM comments WHERE body='own comment' AND user_id=?").bind(owner.id).first<{ id: number }>();
    await env.DB.prepare("INSERT INTO comment_reactions(comment_id,user_id,created_at) VALUES(?,?,?)").bind(own!.id, owner.id, 20).run();
    const reacted = (await (await call("/v1/me/comments", { headers: auth(owner.token) })).json() as { items: Array<{ reacted: unknown; reaction_count: number }> }).items;
    expect(reacted[0]).toEqual(expect.objectContaining({ reacted: true, reaction_count: 1 }));
  });
});
