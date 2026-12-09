/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/types";
import worker from "../src/index";
import { validateBoothEvents, validateBoothSurvey } from "../src/core/booth";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch!(new Request(`https://example.com${path}`, init), {
    ...env,
    PASSWORD_HASH_LIMITER: { limit: async () => ({ success: true }) },
  });
}

const post = (token: string, payload: unknown = {}): RequestInit => ({
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});

async function publicIssue(): Promise<number> {
  const suffix = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(`booth-${suffix}`, "부스 이슈", "사회", 1, 1).run();
  const row = await env.DB.prepare("SELECT id FROM issues ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  return row!.id;
}

async function anonymous(): Promise<string> {
  const device = `booth-${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
  const response = await call("/v1/auth/anonymous", {
    method: "POST",
    body: JSON.stringify({ device_id: device, nickname: `부${device.slice(-6)}` }),
  });
  expect(response.status).toBe(200);
  return (await response.json() as { token: string }).token;
}

beforeAll(() => initializeSchema(env.DB));
beforeEach(async () => { await env.DB.prepare("DELETE FROM auth_attempts").run(); });

describe("booth payload validation", () => {
  it("accepts bounded survey answers and rejects other shapes", () => {
    expect(validateBoothSurvey({ answers: { q1: 5, q6: "잘 맞았다", q10_other: " 글씨 ", q11: "" } }))
      .toEqual({ q1: 5, q6: "잘 맞았다", q10_other: "글씨", q11: "" });
    expect(validateBoothSurvey({ answers: {} })).toBeNull();
    expect(validateBoothSurvey({ answers: { q1: 6 } })).toBeNull();
    expect(validateBoothSurvey({ answers: { q1: 2.5 } })).toBeNull();
    expect(validateBoothSurvey({ answers: { name: "x" } })).toBeNull();
    expect(validateBoothSurvey({ answers: { q11: "가".repeat(501) } })).toBeNull();
    expect(validateBoothSurvey({ answers: { q1: 1 }, extra: true })).toBeNull();
  });

  it("accepts 1–20 lowercase-token events", () => {
    expect(validateBoothEvents({ events: [{ step: "briefing", action: "chip", value: "수험생" }] }))
      .toEqual([{ step: "briefing", action: "chip", value: "수험생" }]);
    expect(validateBoothEvents({ events: [] })).toBeNull();
    expect(validateBoothEvents({ events: Array.from({ length: 21 }, () => ({ step: "a", action: "b", value: "" })) })).toBeNull();
    expect(validateBoothEvents({ events: [{ step: "Briefing", action: "chip", value: "" }] })).toBeNull();
    expect(validateBoothEvents({ events: [{ step: "map", action: "group", value: "x".repeat(201) }] })).toBeNull();
    expect(validateBoothEvents({ events: [{ step: "map", action: "group" }] })).toBeNull();
  });
});

describe("booth routes", () => {
  it("requires a session and a public issue", async () => {
    const issue = await publicIssue();
    expect((await call(`/v1/booth/${issue}/me`)).status).toBe(401);
    const token = await anonymous();
    expect((await call("/v1/booth/999999/me", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(404);
    expect((await call(`/v1/booth/${issue}/me`, { method: "POST", headers: { Authorization: `Bearer ${token}` } })).status).toBe(404);
  });

  it("stores and replaces survey answers and reports status", async () => {
    const issue = await publicIssue();
    const token = await anonymous();
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    expect(await (await call(`/v1/booth/${issue}/me`, auth)).json()).toEqual({ survey_at: null });

    expect((await call(`/v1/booth/${issue}/survey`, post(token, { answers: { q1: 9 } }))).status).toBe(400);
    const survey = await call(`/v1/booth/${issue}/survey`, post(token, { answers: { q1: 4, q6: "고쳐서 썼다" } }));
    expect(survey.status).toBe(200);
    const { submitted_at } = await survey.json() as { submitted_at: number };
    const again = await (await call(`/v1/booth/${issue}/survey`, post(token, { answers: { q1: 5 } }))).json() as { submitted_at: number };
    expect(again.submitted_at).toBe(submitted_at);
    const stored = await env.DB.prepare("SELECT answers_json FROM booth_surveys WHERE issue_id=?").bind(issue).first<{ answers_json: string }>();
    expect(JSON.parse(stored!.answers_json)).toEqual({ q1: 5 });
    expect(await (await call(`/v1/booth/${issue}/me`, auth)).json()).toEqual({ survey_at: submitted_at });
    expect((await call(`/v1/booth/${issue}/gift`, post(token))).status).toBe(404);
  });

  it("stores behaviour events for the caller", async () => {
    const issue = await publicIssue();
    const token = await anonymous();
    const response = await call(`/v1/booth/${issue}/events`, post(token, {
      events: [{ step: "briefing", action: "enter", value: "" }, { step: "map", action: "group", value: "감독 강화" }],
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accepted: 2 });
    const rows = await env.DB.prepare("SELECT step,action,value FROM booth_events WHERE issue_id=? ORDER BY id").bind(issue).all();
    expect(rows.results).toEqual([
      { step: "briefing", action: "enter", value: "" },
      { step: "map", action: "group", value: "감독 강화" },
    ]);
    expect((await call(`/v1/booth/${issue}/events`, post(token, { events: "x" }))).status).toBe(400);
  });
});
