/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { handle } from "../src/entry/router";
import { generatePendingSummaries } from "../src/adapters/summaries";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" { interface ProvidedEnv extends Env {} }

const ADMIN_TOKEN = "test-admin-token-with-sufficient-entropy";
const TEAM_BODY = "첫 번째 팀 이슈 본문 문장입니다.\n\n두 번째 팀 이슈 본문 문장입니다.";
const TEAM_SUMMARY = "행정 등록 팀 이슈 요약입니다.";
const TEAM_CHIPS = { important: ["공정성", "신뢰"], opposing_concerns: ["비용"] };

function teamInput(url: string) {
  return {
    category: "사회",
    title: "팀 이슈 브리핑 테스트",
    summary: TEAM_SUMMARY,
    body: TEAM_BODY,
    image_url: null,
    image_attribution: null,
    thought_chips: TEAM_CHIPS,
    sources: [{
      provider: "기관",
      title: "공공 자료",
      published_at: "2026-11-26T00:00:00Z",
      url,
      attribution: "공공누리",
    }],
  };
}

function aiBriefing(sourceRef: number): string {
  return JSON.stringify({
    summary: "AI가 만든 요약입니다.",
    body: ["AI가 만든 팀 이슈 브리핑 본문입니다."],
    unconfirmed: ["확인되지 않은 항목입니다."],
    perspectives: [{
      name: "공정성", keyword: "공정성", claim: "공정성 문제를 짚습니다.",
      evidence: "공공 자료에서 확인됩니다.", alternative: null, source_ref: sourceRef,
    }],
    concerns: ["비용"],
    related_refs: [],
    fact_titles: ["배경", "범위", "대응"], related_reasons: [],
    question: "이 문제를 어떻게 볼까요?",
    thought_start: { question: "가장 중요한 것은 무엇인가요?", issues: ["공정성", "비용", "신뢰", "속도"] },
    facts: ["공공 자료가 공개되었어요.", "지역 주민을 대상으로 한 자료예요.", "기관이 검토를 시작했어요."],
    impacts: [
      { situation: "이용자", change: "이용 방식이 바뀌어요.", worry: "혜택이 줄까 걱정돼요.", unknown: "적용 시점은 아직 몰라요." },
      { situation: "운영자", change: "운영 비용이 늘어나요.", worry: "부담이 커질까 걱정돼요.", unknown: "지원 여부는 아직 몰라요." },
      { situation: "공무원", change: "심사할 일이 늘어날 수 있어요.", worry: "일정이 늦어질까 걱정돼요.", unknown: "최종 결정은 아직 몰라요." },
    ],
  });
}

function providerMock(sourceRef: () => number, calls: Array<{ kind: string; input: string }>) {
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = JSON.parse(String(init?.body)) as {
      response_format?: { json_schema?: { name?: string } };
      messages?: Array<{ content: string }>;
    };
    const kind = request.response_format?.json_schema?.name ?? "summary";
    calls.push({ kind, input: (request.messages ?? []).map(message => message.content).join("\n") });
    if (kind === "issue_briefing") {
      return Response.json({ model: "test/structured", usage: { cost: 0.001 }, choices: [{ message: { content: aiBriefing(sourceRef()) } }] });
    }
    return Response.json({ model: "test/cheap", usage: { cost: 0.001 }, choices: [{ message: { content: "요약" } }] });
  });
}

const adminCall = (path: string, init: RequestInit = {}) =>
  handle(new Request(`https://api.example.org${path}`, init), { ...env, ADMIN_TOKEN } as Env);

const publicCall = (path: string, init: RequestInit = {}) =>
  handle(new Request(`https://api.example.org${path}`, init), { ...env, ADMIN_TOKEN } as Env);

async function createTeamIssue(url: string, status: "draft" | "published" = "published"): Promise<{ id: number; sourceId: number }> {
  const response = await adminCall("/admin/api/issues", {
    method: "POST",
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...teamInput(url), status }),
  });
  expect(response.status).toBe(201);
  const { item } = await response.json() as { item: { id: number; sources: Array<{ article_id: number }> } };
  return { id: item.id, sourceId: item.sources[0].article_id };
}

beforeAll(() => initializeSchema(env.DB));
afterEach(() => vi.unstubAllGlobals());

describe("team issue AI briefing", () => {
  it("keeps saved public related articles after newer crawl arrivals without widening visibility", async () => {
    const team = await createTeamIssue("https://source.example.org/related-original");
    const draft = await createTeamIssue("https://source.example.org/related-draft", "draft");
    const inserted: number[] = [];
    const published = "2026-11-26T00:00:00Z";
    async function article(slug: string, category: string, body: string | null, fetchedAt: number) {
      const result = await env.DB.prepare(`INSERT INTO articles(url,title,provider,category,published_at,fetched_at,body)
        VALUES(?,?,?,?,?,?,?)`).bind(`https://source.example.org/${slug}`, slug, "Test", category, published, fetchedAt, body).run();
      const id = Number(result.meta.last_row_id);
      inserted.push(id);
      return id;
    }
    const snapshot = (id: number) => ({
      id, url: `https://source.example.org/related/${id}`, title: "Related", provider: "Test",
      category: "사회", published_at: published, summary: null, ai_generated: false, summary_model: null,
    });
    try {
      const older = await article("related-older", "사회", "Public body.", 1);
      const wrongCategory = await article("related-other-category", "경제", "Public body.", 2);
      const bodyless = await article("related-bodyless", "사회", null, 2);
      const invalidMedia = await article("related-invalid-media", "사회", "Public body.", 3);
      const outsideCap = await article("related-outside-cap", "사회", "Public body.", 4);
      await env.DB.prepare("UPDATE articles SET body=? WHERE id=?").bind("Draft-only body.", draft.sourceId).run();
      const original = { ...snapshot(team.sourceId), url: "https://source.example.org/related-original", provider: "지스트신문" };
      const saved = { ...snapshot(older), image_url: "https://source.example.org/thumb.jpg", video_url: "https://source.example.org/video" };
      await env.DB.prepare("UPDATE team_issues SET briefing_data=? WHERE id=?").bind(JSON.stringify({
        ...JSON.parse(aiBriefing(team.sourceId)),
        related: [original, saved, snapshot(older), snapshot(wrongCategory), snapshot(bodyless),
          snapshot(draft.sourceId), { ...snapshot(invalidMedia), image_url: 1 }, null, snapshot(outsideCap)],
        related_reasons: [{ id: older, reason: "Keep this link." }, { id: wrongCategory, reason: "Drop with its link." }],
      }), team.id).run();

      async function expectSavedLinks() {
        const response = await publicCall(`/v1/issues/${team.id}`);
        expect(response.status).toBe(200);
        const issue = await response.json();
        expect(issue).toMatchObject({
          briefing: { related: [original, saved], related_reasons: [{ id: older, reason: "Keep this link." }] },
        });
      }
      await expectSavedLinks();
      for (let i = 0; i < 8; i++) await article(`related-arrival-${i}`, "사회", "New unrelated body.", 10 + i);
      await expectSavedLinks();
    } finally {
      for (const issue of [team, draft]) {
        await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(issue.id).run();
        await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(issue.id).run();
        await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(issue.sourceId).run();
      }
      for (const id of inserted) await env.DB.prepare("DELETE FROM articles WHERE id=?").bind(id).run();
    }
  });

  it("generates and persists a briefing from the team summary, body and sources", async () => {
    const team = await createTeamIssue("https://source.example.org/team-briefing");
    const calls: Array<{ kind: string; input: string }> = [];
    const sourceRef = () => team.sourceId;
    vi.stubGlobal("fetch", providerMock(sourceRef, calls));
    const now = Math.floor(Date.parse("2026-11-26T12:00:00Z") / 1000);
    try {
      await generatePendingSummaries({ ...env, OPENROUTER_API_KEY: "test", OPENROUTER_MODEL: "test/cheap" } as Env, now);

      const briefingCall = calls.find(call => call.kind === "issue_briefing");
      expect(briefingCall).toBeDefined();
      expect(briefingCall!.input).toContain(TEAM_SUMMARY);
      expect(briefingCall!.input).toContain("첫 번째 팀 이슈 본문 문장입니다.");
      expect(briefingCall!.input).toContain("공공 자료");

      const row = await env.DB.prepare("SELECT briefing_data,briefing_model FROM team_issues WHERE id=?")
        .bind(team.id).first<{ briefing_data: string | null; briefing_model: string | null }>();
      expect(row?.briefing_model).toBe("test/structured");
      expect(JSON.parse(row!.briefing_data!)).toMatchObject({
        body: ["AI가 만든 팀 이슈 브리핑 본문입니다."],
        related: [],
      });

      const detail = await publicCall(`/v1/issues/${team.id}`);
      expect(detail.status).toBe(200);
      const body = await detail.json() as {
        summary: string; kind: string; ai_generated: boolean; thought_chips: unknown;
        briefing: { body: string[]; perspectives: Array<{ source_ref: number }>; question: string };
      };
      expect(body).toMatchObject({
        summary: TEAM_SUMMARY,
        kind: "team",
        ai_generated: false,
        thought_chips: TEAM_CHIPS,
      });
      expect(body.briefing.body).toEqual(["AI가 만든 팀 이슈 브리핑 본문입니다."]);
      expect(body.briefing.perspectives[0].source_ref).toBe(team.sourceId);
      expect(body.briefing.question).toBe("이 문제를 어떻게 볼까요?");
    } finally {
      await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM summary_backoff WHERE kind='team_issue' AND target_id=?").bind(team.id).run();
    }
  });

  it("falls back to the deterministic briefing when the cached briefing is invalid", async () => {
    const team = await createTeamIssue("https://source.example.org/team-fallback");
    try {
      await env.DB.prepare("UPDATE team_issues SET briefing_data=? WHERE id=?")
        .bind(JSON.stringify({ body: ["무효"], perspectives: [{ source_ref: 999999 }] }), team.id).run();
      const detail = await publicCall(`/v1/issues/${team.id}`);
      const body = await detail.json() as { briefing: { body: string[]; perspectives: Array<{ source_ref: number }> } };
      expect(body.briefing.body).toEqual(["첫 번째 팀 이슈 본문 문장입니다.", "두 번째 팀 이슈 본문 문장입니다."]);
      expect(body.briefing.perspectives[0].source_ref).toBe(team.sourceId);
    } finally {
      await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(team.id).run();
    }
  });

  it("clears the cached briefing through the admin regenerate-briefing route", async () => {
    const team = await createTeamIssue("https://source.example.org/team-regenerate");
    try {
      await env.DB.prepare("UPDATE team_issues SET briefing_data=?,briefing_model=? WHERE id=?")
        .bind(JSON.stringify({ body: [] }), "test/structured", team.id).run();
      const response = await adminCall(`/admin/api/issues/${team.id}/regenerate-briefing`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(response.status).toBe(200);
      const row = await env.DB.prepare("SELECT briefing_data,briefing_model FROM team_issues WHERE id=?")
        .bind(team.id).first<{ briefing_data: string | null; briefing_model: string | null }>();
      expect(row).toEqual({ briefing_data: null, briefing_model: null });
    } finally {
      await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(team.id).run();
    }
  });

  it("invalidates the cached briefing when the admin replaces the team issue via PUT", async () => {
    const team = await createTeamIssue("https://source.example.org/team-invalidate");
    try {
      await env.DB.prepare("UPDATE team_issues SET briefing_data=?,briefing_model=? WHERE id=?")
        .bind(JSON.stringify({ body: ["이전 AI 브리핑"] }), "test/structured", team.id).run();
      const response = await adminCall(`/admin/api/issues/${team.id}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify(teamInput("https://source.example.org/team-invalidate")),
      });
      expect(response.status).toBe(200);
      const row = await env.DB.prepare("SELECT briefing_data,briefing_model FROM team_issues WHERE id=?")
        .bind(team.id).first<{ briefing_data: string | null; briefing_model: string | null }>();
      expect(row).toEqual({ briefing_data: null, briefing_model: null });
      const detail = await publicCall(`/v1/issues/${team.id}`);
      const body = await detail.json() as { briefing: { body: string[] } };
      expect(body.briefing.body).toEqual(["첫 번째 팀 이슈 본문 문장입니다.", "두 번째 팀 이슈 본문 문장입니다."]);
    } finally {
      await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(team.id).run();
    }
  });
});

describe("team issue comments", () => {
  async function register(email: string): Promise<string> {
    const response = await publicCall("/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": email },
      body: JSON.stringify({ email, password: "strong-password-123" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { token: string };
    return body.token;
  }

  it("posts and lists comments on a published team issue through both routes", async () => {
    const team = await createTeamIssue("https://source.example.org/team-comments");
    const token = await register(`team-comment-${team.id}@example.org`);
    try {
      const posted = await publicCall(`/v1/issues/${team.id}/comments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ body: "팀 이슈 댓글입니다." }),
      });
      expect(posted.status).toBe(201);
      const created = await posted.json() as { id: number; issue_id: number; body: string };
      expect(created).toMatchObject({ issue_id: team.id, body: "팀 이슈 댓글입니다." });

      const listed = await publicCall(`/v1/issues/${team.id}/comments`);
      expect(listed.status).toBe(200);
      const items = await listed.json() as { items: Array<{ id: number; body: string }> };
      expect(items.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: created.id, body: "팀 이슈 댓글입니다." })]));

      const articlePosted = await publicCall(`/v1/articles/${team.sourceId}/comments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ body: "기사 경로 팀 이슈 댓글입니다." }),
      });
      expect(articlePosted.status).toBe(201);
      const articleCreated = await articlePosted.json() as { issue_id: number };
      expect(articleCreated.issue_id).toBe(team.id);
    } finally {
      await env.DB.prepare("DELETE FROM comments WHERE issue_id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(team.id).run();
    }
  });

  it("rejects comments on a draft team issue", async () => {
    const team = await createTeamIssue("https://source.example.org/team-draft-comments", "draft");
    const token = await register(`team-draft-comment-${team.id}@example.org`);
    try {
      const posted = await publicCall(`/v1/issues/${team.id}/comments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ body: "초안 댓글입니다." }),
      });
      expect(posted.status).toBe(404);
      const listed = await publicCall(`/v1/issues/${team.id}/comments`);
      expect(listed.status).toBe(404);
    } finally {
      await env.DB.prepare("DELETE FROM team_issue_sources WHERE issue_id=?").bind(team.id).run();
      await env.DB.prepare("DELETE FROM team_issues WHERE id=?").bind(team.id).run();
    }
  });
});
