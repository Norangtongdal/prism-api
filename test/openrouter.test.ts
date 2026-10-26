import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSummary } from "../src/adapters/openrouter";
import type { Env } from "../src/types";

const config = { OPENROUTER_API_KEY: "test-key", OPENROUTER_MODEL: "test/cheap", OPENROUTER_FALLBACK_MODELS: "test/fallback", DB: {} as D1Database } as Env;
const success = () => Response.json({ model: "test/cheap", usage: { cost: 0.001 }, choices: [{ message: { content: JSON.stringify({ summary: "간결한 요약" }) } }] });

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("OpenRouter adapter", () => {
  it("sends strict JSON schema, rejects redirects, hides key from body, and validates summary", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      expect(body.response_format.json_schema).toMatchObject({ strict: true, schema: { additionalProperties: false } });
      expect(body.provider).toMatchObject({ data_collection: "deny", zdr: true, max_price: { request: 0.02, prompt: 1, completion: 1 } });
      expect(body.max_tokens).toBeLessThanOrEqual(256);
      expect(body.messages[1].content).toContain("<<<UNTRUSTED SOURCE TEXT>>>");
      expect(body.messages[1].content).not.toContain("test-key");
      return success();
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await generateSummary(config, "본문", "article")).toMatchObject({ ok: true, result: { summary: "간결한 요약", model: "test/cheap" }, costMicros: 1000 });
  });

  it("rejects invalid schema payload and HTTP 200 error bodies", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ model: "m", usage: { cost: 0.1 }, choices: [{ message: { content: '{"summary":"ok","extra":true}' } }] }))
      .mockResolvedValueOnce(Response.json({ error: { code: 402, message: "denied" }, usage: { cost: 0.02 } })));
    expect(await generateSummary(config, "body", "article")).toMatchObject({ ok: false, kind: "invalid_response" });
    expect(await generateSummary(config, "body", "issue")).toMatchObject({ ok: false, kind: "http_error", costMicros: 20_000 });
  });

  it.each([400, 401, 402, 408, 429, 502, 503])("handles HTTP %i explicitly", async status => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status })));
    expect(await generateSummary(config, "body", "article")).toMatchObject({ ok: false, kind: `http_${status}` });
  });

  it("does not retry without a short Retry-After and retries once at most when it is <=3s", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    await generateSummary(config, "body", "article");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockReset().mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "4" } }));
    await generateSummary(config, "body", "article");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockReset().mockResolvedValueOnce(new Response("", { status: 503, headers: { "Retry-After": "0" } })).mockResolvedValueOnce(success());
    await generateSummary(config, "body", "article");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("skips when the secret is absent and classifies abort timeouts", async () => {
    expect(await generateSummary({ ...config, OPENROUTER_API_KEY: undefined }, "body", "article")).toMatchObject({ ok: false, kind: "missing_key" });
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const pending = generateSummary(config, "body", "article");
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await pending).toMatchObject({ ok: false, kind: "timeout" });
  });
});
