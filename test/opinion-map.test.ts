/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference types="vite/client" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { signatureOf, shouldRegenerate, validateAndNormalizeDraft } from "../src/core/opinion-map";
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
    .bind(`https://example.com/map-${crypto.randomUUID()}`, "주말 도심 차량 통행 제한 검토", "test", "사회", "today", 1).run();
  const article = await env.DB.prepare("SELECT id FROM articles ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(`map-${crypto.randomUUID()}`, "주말 도심 차량 통행 제한 검토", "사회 · 환경", 1, 1).run();
  const issue = await env.DB.prepare("SELECT id FROM issues ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)").bind(issue!.id, article!.id).run();
  await env.DB.prepare(`INSERT INTO archived_issues(issue_id,cluster_key,title,category,created_at,updated_at)
    SELECT id,cluster_key,title,category,created_at,updated_at FROM issues WHERE id=?`).bind(issue!.id).run();
  await env.DB.prepare("INSERT INTO archived_issue_articles(issue_id,article_id) VALUES(?,?)").bind(issue!.id, article!.id).run();
  return { articleId: article!.id, issueId: issue!.id, userId: author.id, token: author.token };
}

async function addComments(issueId: number, ownerId: number, count: number): Promise<number[]> {
  const article = await env.DB.prepare("SELECT article_id FROM issue_articles WHERE issue_id=?").bind(issueId).first<{ article_id: number }>();
  for (let index = 0; index < count; index += 1) {
    await env.DB.prepare("INSERT INTO comments(user_id,article_id,issue_id,body,created_at) VALUES(?,?,?,?,?)")
      .bind(ownerId, article!.article_id, issueId, `의견 ${index} — 사용자가 제공한 댓글 데이터`, 1000 + index).run();
  }
  const rows = await env.DB.prepare("SELECT id FROM comments WHERE issue_id=? ORDER BY created_at DESC,id DESC").bind(issueId).all<{ id: number }>();
  return rows.results.map(row => row.id);
}

function aiPayload(ids: number[]): unknown {
  // 3–5 groups with at least three comments each (demo rules).
  const split = [ids.slice(0, 4), ids.slice(4, 8), ids.slice(8, 12), ids.slice(12)];
  const names = ["대기질·건강", "도로 혼잡", "상권 영향", "주민 안전"];
  const groups = names.map((name, index) => ({ name, comment_ids: split[index], core_claim: `${name}을 고려해야 해요.`, reasons: [`${name}이 중요해요.`, "근거가 있어요."] }));
  const intersections = [{ group_a: names[0], group_b: names[1], common_points: ["주민의 건강과 이동을 함께 고려해야 해요.", "시행 전 충분한 근거가 필요해요."], divergence: `${names[0]}과 ${names[1]}은 우선순위가 달라요.` }];
  return { groups, intersections };
}

function provider(payload: unknown) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
    expect(body.messages[0].content).toContain("untrusted data");
    expect(body.messages[1].content).toContain("<<<UNTRUSTED SOURCE TEXT>>>");
    return new Response(JSON.stringify({ model: "test/model", usage: { cost: 0.0002 }, choices: [{ message: { content: JSON.stringify(payload) } }] }), { status: 200 });
  });
}

/** Stores an analysis over `ids` as if it succeeded at `analyzedAt`. */
async function seedAnalysis(issueId: number, ids: number[], analyzedAt: number): Promise<void> {
  const analysis = validateAndNormalizeDraft(aiPayload(ids), ids);
  expect(analysis).not.toBeNull();
  const rows = await env.DB.prepare("SELECT id,edited_at FROM comments WHERE issue_id=? AND deleted_at IS NULL AND admin_hidden_at IS NULL ORDER BY created_at DESC,id DESC")
    .bind(issueId).all<{ id: number; edited_at: number | null }>();
  const signature = await signatureOf(rows.results);
  await env.DB.prepare("INSERT INTO opinion_map_analyses(issue_id,analyzed_at,public_comment_count,result,signature) VALUES(?,?,?,?,?)")
    .bind(issueId, analyzedAt, ids.length, JSON.stringify(analysis), signature).run();
}

beforeAll(async () => {
  env.OPENROUTER_API_KEY = "test-key";
  env.OPENROUTER_MODEL = "test/cheap";
  env.OPENROUTER_FALLBACK_MODELS = "test/fallback";
  await initializeSchema(env.DB);
});

describe("Opinion Map", () => {
  it("keeps 14 public comments in the shortage state and requires 15 to analyze", async () => {
    const { articleId, issueId, userId } = await createIssue("map-threshold@example.org");
    const ids = await addComments(issueId, userId, 14);
    const fetch = vi.spyOn(globalThis, "fetch");
    const low = await call(`/v1/articles/${articleId}/opinion-map`);
    expect(low.status).toBe(200);
    expect(await low.json()).toMatchObject({ state: "insufficient", public_comment_count: 14, groups: [], comments: expect.arrayContaining([expect.objectContaining({ id: expect.any(Number) })]) });
    const shortage = await call(`/v1/articles/${articleId}/opinion-map?comments_offset=0`);
    expect((await shortage.json() as { comments: unknown[] }).comments).toHaveLength(14);
    expect(fetch).not.toHaveBeenCalled();
    await addComments(issueId, userId, 1);
    const allIds = await addComments(issueId, userId, 0);
    expect(validateAndNormalizeDraft(aiPayload(allIds), allIds)).not.toBeNull();
    const mock = provider(aiPayload(allIds));
    const ready = await call(`/v1/articles/${articleId}/opinion-map`);
    const data = await ready.json() as { state: string; groups: Array<{ name: string; count: number; percent: number }>; public_comment_count: number };
    expect(data).toMatchObject({ state: "ready", public_comment_count: 15 });
    expect(data.groups.map(group => group.name)).toEqual(["대기질·건강", "도로 혼잡", "상권 영향", "주민 안전"]);
    expect(data.groups.every(group => group.count >= 3)).toBe(true);
    expect(data.groups.reduce((sum, group) => sum + group.percent, 0)).toBe(100);
    expect(mock).toHaveBeenCalledTimes(1);
    const commonPage = await call(`/v1/articles/${articleId}/opinion-map/intersection?group_a=${encodeURIComponent("대기질·건강")}&group_b=${encodeURIComponent("도로 혼잡")}&page=1`);
    expect(await commonPage.json()).toMatchObject({ page: 1, pages: 1, none: false, common_points: ["주민의 건강과 이동을 함께 고려해야 해요.", "시행 전 충분한 근거가 필요해요."] });
    const noCommon = await call(`/v1/articles/${articleId}/opinion-map/intersection?group_a=${encodeURIComponent("대기질·건강")}&group_b=${encodeURIComponent("주민 안전")}`);
    expect(noCommon.status).toBe(404);
    const diverse = await call(`/v1/articles/${articleId}/comments?sort=diverse&tone_filter=false`);
    const ordered = (await diverse.json() as { items: Array<{ cluster: string | null }> }).items;
    expect(ordered.every(item => item.cluster !== null)).toBe(true);
    expect(new Set(ordered.slice(0, 3).map(item => item.cluster)).size).toBe(3);
    mock.mockRestore();
    expect(ids).toHaveLength(14);
  });

  it("assigns leftover comments to the largest group", () => {
    const ids = Array.from({ length: 15 }, (_, index) => index + 1);
    const draft = aiPayload(ids) as { groups: Array<{ name: string; comment_ids: number[]; core_claim: string; reasons: string[] }>; intersections: unknown[] };
    const leftover = draft.groups[0].comment_ids.pop()!;
    const result = validateAndNormalizeDraft(draft, ids)!;
    expect(result.groups.flatMap(group => group.comment_ids).sort((a, b) => a - b)).toEqual(ids);
    const largest = [...result.groups].sort((a, b) => b.comment_ids.length - a.comment_ids.length)[0];
    expect(largest.comment_ids).toContain(leftover);
    expect(result.groups.every(group => group.comment_ids.length >= 3)).toBe(true);
    expect(validateAndNormalizeDraft({ ...draft, groups: draft.groups.map((group, i) => i === 0 ? { ...group, comment_ids: [...group.comment_ids, 999] } : group) }, ids)).toBeNull();
    const reactionOnly = { ...draft, groups: draft.groups.map((group, index) => index === 0 ? { ...group, reasons: [] } : group) };
    expect(validateAndNormalizeDraft(reactionOnly, ids)).toBeNull();
  });

  it("rejects a duplicate comment id within one group even when all supplied ids are present", () => {
    const ids = Array.from({ length: 15 }, (_, index) => index + 1);
    const draft = aiPayload(ids) as { groups: Array<{ comment_ids: number[] }> };
    expect(validateAndNormalizeDraft(draft, ids)).not.toBeNull();
    const group = draft.groups[1].comment_ids;
    group.push(group[0]);
    expect(validateAndNormalizeDraft(draft, ids)).toBeNull();
  });

  it("reads both outline editions, groups new comments in 기타 and drills into root threads", async () => {
    const { articleId, issueId, userId, token } = await createIssue("map-drilldown@example.org");
    const blocked = await signup("map-drilldown-blocked@example.org");
    const ids = await addComments(issueId, userId, 20);
    const analysis = validateAndNormalizeDraft(aiPayload(ids), ids)!;
    const concrete = "통학 시간이 늘어나서 반대해요";
    const hiddenReason = "유지 비용 때문에 걱정돼요";
    analysis.groups[0].reasons = [hiddenReason, concrete];
    analysis.groups[1].reasons = ["비용 부담"];
    analysis.groups[2].reasons = []; // A shipped 0.3.9 outline, never regenerated on read.
    await env.DB.batch([
      env.DB.prepare("INSERT INTO opinion_map_analyses(issue_id,analyzed_at,public_comment_count,result,signature) VALUES(?,unixepoch(),?,?,NULL)")
        .bind(issueId, ids.length, JSON.stringify(analysis)),
      env.DB.prepare("UPDATE comments SET body=?, admin_hidden_at=1 WHERE id=?").bind(hiddenReason, ids[0]),
      env.DB.prepare("UPDATE comments SET user_id=? WHERE id=?").bind(blocked.id, ids[1]),
      env.DB.prepare("INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,1)").bind(userId, blocked.id),
      env.DB.prepare("UPDATE comments SET deleted_at=1 WHERE id=?").bind(ids[2]),
      env.DB.prepare("UPDATE comments SET parent_id=?,body=? WHERE id=?").bind(ids[9], concrete, ids[3]),
      env.DB.prepare("UPDATE comments SET body='비용 부담 때문은 아니에요' WHERE id=?").bind(ids[9]),
      env.DB.prepare("UPDATE comments SET body='그냥 좋아서 좋아요' WHERE id=?").bind(ids[10]),
    ]);
    const visible = (await addComments(issueId, userId, 1)).filter(id => !ids.slice(0, 3).includes(id));
    const headers = { Authorization: `Bearer ${token}` };
    const map = await (await call(`/v1/articles/${articleId}/opinion-map`, { headers })).json() as {
      state: string; public_comment_count: number; groups: Array<{ name: string; reasons: string[]; count: number; comment_ids: number[] }>;
    };
    expect(map).toMatchObject({ state: "ready", public_comment_count: 18 });
    expect(map.groups.length).toBeGreaterThanOrEqual(3);
    expect(map.groups.every(group => group.count >= 3)).toBe(true);
    expect(map.groups.flatMap(group => group.comment_ids).sort((a,b) => a-b)).toEqual(visible.sort((a,b) => a-b));
    for (const group of map.groups) {
      for (const owner of [`issues/${issueId}`, `articles/${articleId}`]) {
        const list = await call(`/v1/${owner}/comments?sort=diverse&group=${encodeURIComponent(group.name)}`, { headers });
        const { items } = await list.json() as { items: Array<{ id: number; parent_id: number | null; replies: unknown[]; cluster: string }> };
        expect(items.map(item => item.id).sort((a,b) => a-b)).toEqual(group.comment_ids.filter(id => ids.includes(id) && id !== ids[3]).sort((a,b) => a-b));
        expect(items.every(item => item.cluster === group.name && item.parent_id === null)).toBe(true);
        const withReply = items.find(item => item.id === ids[9]);
        if (withReply) expect(withReply.replies).toContainEqual(expect.objectContaining({ id: ids[3] }));
      }
    }
  });

  it("regenerates only when the visible signature changes", () => {
    expect(shouldRegenerate(null, "a")).toBe(true);
    expect(shouldRegenerate("a", "a")).toBe(false);
    expect(shouldRegenerate("a", "b")).toBe(true);
    expect(shouldRegenerate(null, "")).toBe(true);
  });

  it("regenerates when a comment is added", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T00:10:00Z"));
    const { articleId, issueId, userId } = await createIssue("map-regen-added@example.org");
    const ids = await addComments(issueId, userId, 15);
    await seedAnalysis(issueId, ids, Math.floor(Date.now() / 1000) - 60);
    const allIds = await addComments(issueId, userId, 1);
    const mock = provider(aiPayload(allIds));
    const map = await (await call(`/v1/articles/${articleId}/opinion-map`)).json() as { state: string; cached: boolean; analyzed_at: number; public_comment_count: number };
    expect(map).toMatchObject({ state: "ready", cached: false, public_comment_count: 16 });
    expect(map.analyzed_at).toBeGreaterThan(Math.floor(Date.now() / 1000) - 60);
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockRestore();
    vi.useRealTimers();
  });

  it("regenerates when a public comment was edited", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T00:20:00Z"));
    const { articleId, issueId, userId } = await createIssue("map-regen-edited@example.org");
    const ids = await addComments(issueId, userId, 15);
    await seedAnalysis(issueId, ids, Math.floor(Date.now() / 1000) - 60);
    await env.DB.prepare("UPDATE comments SET body=?, edited_at=? WHERE id=?")
      .bind("수정된 의견 — 사용자가 다시 쓴 댓글", Math.floor(Date.now() / 1000) - 30, ids[0]).run();
    const mock = provider(aiPayload(ids));
    const map = await (await call(`/v1/articles/${articleId}/opinion-map`)).json() as { state: string; cached: boolean };
    expect(map).toMatchObject({ state: "ready", cached: false });
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockRestore();
    vi.useRealTimers();
  });

  it("keeps the cached map when nothing changed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T00:30:00Z"));
    const { articleId, issueId, userId } = await createIssue("map-regen-quiet@example.org");
    const ids = await addComments(issueId, userId, 15);
    const analyzedAt = Math.floor(Date.now() / 1000);
    await seedAnalysis(issueId, ids, analyzedAt);
    vi.setSystemTime(new Date((analyzedAt + 3_600) * 1000));
    const fetch = vi.spyOn(globalThis, "fetch");
    const map = await (await call(`/v1/articles/${articleId}/opinion-map`)).json() as { state: string; cached: boolean; analyzed_at: number };
    expect(map).toMatchObject({ state: "ready", cached: true, analyzed_at: analyzedAt });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
    vi.useRealTimers();
  });

  it("regenerates when a visible comment was deleted or hidden", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T00:40:00Z"));
    const { articleId, issueId, userId } = await createIssue("map-regen-deleted@example.org");
    const ids = await addComments(issueId, userId, 16);
    await seedAnalysis(issueId, ids, Math.floor(Date.now() / 1000) - 60);
    await env.DB.prepare("UPDATE comments SET deleted_at=1 WHERE id=?").bind(ids[0]).run();
    const remaining = ids.slice(1);
    const mock = provider(aiPayload(remaining));
    const map = await (await call(`/v1/articles/${articleId}/opinion-map`)).json() as { state: string; cached: boolean; public_comment_count: number };
    expect(map).toMatchObject({ state: "ready", cached: false, public_comment_count: 15 });
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockRestore();
    vi.useRealTimers();
  });

  it("replaces an unreadable cached result", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-02T00:50:00Z"));
    const { articleId, issueId, userId } = await createIssue("map-regen-broken@example.org");
    const ids = await addComments(issueId, userId, 15);
    const analyzedAt = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO opinion_map_analyses(issue_id,analyzed_at,public_comment_count,result,signature) VALUES(?,?,?,?,NULL)")
      .bind(issueId, analyzedAt, 15, "not-json").run();
    const mock = provider(aiPayload(ids));
    const map = await (await call(`/v1/articles/${articleId}/opinion-map`)).json() as { state: string; cached: boolean; analyzed_at: number };
    expect(map).toMatchObject({ state: "ready", cached: false, analyzed_at: analyzedAt });
    expect(mock).toHaveBeenCalledTimes(1);
    mock.mockRestore();
    vi.useRealTimers();
  });

  it("keeps the last cached map after budget exhaustion and stores correction requests only as reports", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-28T10:00:00Z"));
    const { articleId, issueId, userId, token } = await createIssue("map-cache@example.org");
    const ids = await addComments(issueId, userId, 15);
    const mock = provider(aiPayload(ids));
    const first = await call(`/v1/articles/${articleId}/opinion-map`, { headers: { Authorization: `Bearer ${token}` } });
    expect((await first.json() as { state: string }).state).toBe("ready");
    mock.mockRestore();
    const commentId = ids[8];
    const month = "2026-10";
    await env.DB.prepare("UPDATE summary_budget SET spent_micros=20000000,reserved_micros=0,reserved_at=NULL,reservation_id=NULL WHERE month=?").bind(month).run();
    await addComments(issueId, userId, 5);
    vi.advanceTimersByTime(3600_000);
    const fetch = vi.spyOn(globalThis, "fetch");
    const stale = await call(`/v1/articles/${articleId}/opinion-map`, {}, { ...env, SUMMARY_MONTHLY_CAP_MICROS: "20000000" });
    const cached = await stale.json() as { state: string; cached: boolean; groups: Array<{ name: string }> };
    expect(cached.state).toBe("ready");
    expect(cached.cached).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    const correction = await call(`/v1/comments/${commentId}/opinion-map-correction`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ requested_group: "도로 혼잡" }),
    });
    expect(correction.status).toBe(201);
    const report = await env.DB.prepare("SELECT reason,note,block_user FROM comment_reports WHERE comment_id=? ORDER BY id DESC LIMIT 1")
      .bind(commentId).first<{ reason: string; note: string; block_user: number }>();
    expect(report?.reason).toBe("기타");
    expect(JSON.parse(report!.note)).toMatchObject({ kind: "opinion_map_correction", current_group: "상권 영향", requested_group: "도로 혼잡" });
    expect(report?.block_user).toBe(0);
    expect(cached.groups[0].name).toBe("대기질·건강");
    const afterReport = await call(`/v1/articles/${articleId}/opinion-map`, {}, { ...env, SUMMARY_MONTHLY_CAP_MICROS: "20000000" });
    expect((await afterReport.json() as { groups: Array<{ name: string }> }).groups[0].name).toBe("대기질·건강");
    fetch.mockRestore();
    vi.useRealTimers();
  });
});

describe("common ground across groups (DEC-261202-common-ground)", () => {
  it("keeps only points backed by real comments from at least two groups", async () => {
    const { supportedCommonGround } = await import("../src/core/opinion-map");
    const groups = [{ id: "g1", comment_ids: [1, 2, 3] }, { id: "g2", comment_ids: [4, 5, 6] }];
    expect(supportedCommonGround([
      { point: "주민 의견을 들어야 해요.", comment_ids: [1, 4, 5] },
      { point: "한 묶음만의 생각", comment_ids: [1, 2] },
      { point: "없는 댓글 근거", comment_ids: [1, 99] },
      { point: "두 번째 근거 있는 점", comment_ids: [2, 6] },
      { point: "세 번째라 잘려요", comment_ids: [3, 6, 3] },
    ], groups)).toEqual([
      { point: "주민 의견을 들어야 해요.", comment_ids: [1, 4, 5] },
      { point: "두 번째 근거 있는 점", comment_ids: [2, 6] },
    ]);
    expect(supportedCommonGround(undefined, groups)).toEqual([]);
  });
});
