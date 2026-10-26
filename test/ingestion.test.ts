/// <reference types="@cloudflare/vitest-plugin/types" />
import { createExecutionContext, env } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { plain, search } from "../src/adapters/ingestion";
import { safeLink } from "../src/core/validation";
import worker from "../src/index";
import { initializeSchema } from "./setup-db";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {}
}

beforeAll(() => initializeSchema(env.DB));

describe("Provider ingestion security and parity", () => {
  it("matches Python HTML5 named and numeric unescaping", () => {
    expect(plain("&copy; &#169; &#xA9;")).toBe("© © ©");
    expect(plain("&notit;")).toBe("¬it;");
    expect(plain("&#x110000; &#xD800; &#0; &#128;")).toBe("� � � €");
    expect(plain("&amp &apos; &NewLine;")).toBe("& '");
  });

  it("accepts each and only the configured HTTPS provider hosts", () => {
    expect(safeLink("https://news.naver.com/a", "naver")).toBe(true);
    expect(safeLink("https://n.news.naver.com/a", "naver")).toBe(true);
    expect(safeLink("https://v.daum.net/a", "daum")).toBe(true);
    expect(safeLink("https://news.daum.net/a", "daum")).toBe(true);
    expect(safeLink("https://news.naver.com.evil.example/a", "naver")).toBe(false);
    expect(safeLink("http://v.daum.net/a", "daum")).toBe(false);
  });

  it("returns an empty provider result when keys are absent", async () => {
    expect(await search(env, "naver", "IT과학")).toEqual([]);
    expect(await search(env, "daum", "IT과학")).toEqual([]);
  });

  it("aborts provider fetch at eight seconds", async () => {
    let signal: AbortSignal | undefined;
    const fetchMock = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    try {
      const pending = search({ ...env, KAKAO_REST_KEY: "test-key" }, "daum", "IT과학")
        .then(() => null, error => error);
      await vi.advanceTimersByTimeAsync(7999);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const error = await pending;
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("aborted");
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("rejects redirects and provider bodies above 256 KiB", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 302 })));
    try {
      await expect(search({ ...env, KAKAO_REST_KEY: "test-key" }, "daum", "IT과학")).rejects.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Uint8Array(262145))));
    try {
      await expect(search({ ...env, KAKAO_REST_KEY: "test-key" }, "daum", "IT과학")).rejects.toThrow("body_too_large");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("runs scheduled ingestion without provider secrets", async () => {
    const work: Promise<unknown>[] = [];
    await worker.scheduled!({} as ScheduledController, env, {
      waitUntil(promise: Promise<unknown>) {
        work.push(promise);
      },
    } as unknown as ExecutionContext);
    await Promise.all(work);
  });
});
