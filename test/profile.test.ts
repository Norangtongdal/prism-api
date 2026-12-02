/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env, HomeFeed } from "../src/types";
import { DEFAULT_NICKNAME } from "../src/core/validation";
import worker from "../src/index";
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

async function signup(email: string): Promise<{ token: string; id: number }> {
  const response = await call("/v1/auth/register", {
    method: "POST",
    headers: { "CF-Connecting-IP": email },
    body: JSON.stringify({ email, password: "strong-passphrase-1" }),
  });
  expect(response.status).toBe(200);
  const { token } = await response.json() as { token: string };
  const row = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first<{ id: number }>();
  return { token, id: row!.id };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function issue(): Promise<{ issueId: number; articleId: number }> {
  await env.DB.prepare("INSERT INTO articles(url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?)")
    .bind(`https://example.com/profile-${crypto.randomUUID()}`, "Public nickname issue", "test", "사회", "today", 1).run();
  const article = await env.DB.prepare("SELECT id FROM articles ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issues(cluster_key,title,category,created_at,updated_at) VALUES(?,?,?,?,?)")
    .bind(`profile-${crypto.randomUUID()}`, "Public nickname issue", "사회", 1, 1).run();
  const issueRow = await env.DB.prepare("SELECT id FROM issues ORDER BY id DESC LIMIT 1").first<{ id: number }>();
  await env.DB.prepare("INSERT INTO issue_articles(issue_id,article_id) VALUES(?,?)").bind(issueRow!.id, article!.id).run();
  return { issueId: issueRow!.id, articleId: article!.id };
}

beforeAll(() => initializeSchema(env.DB));

describe("public nickname", () => {
  it("returns a neutral default that never contains the email local part", async () => {
    const account = await signup("nickname-default@example.org");
    const profile = await call("/v1/me/profile", { headers: auth(account.token) });
    expect(profile.status).toBe(200);
    expect(await profile.json()).toEqual({ nickname: DEFAULT_NICKNAME });
    expect(DEFAULT_NICKNAME).not.toContain("nickname-default");
  });

  it("updates the nickname through PUT and reflects it on the next read", async () => {
    const account = await signup("nickname-update@example.org");
    const updated = await call("/v1/me/profile", {
      method: "PUT", headers: auth(account.token), body: JSON.stringify({ nickname: "  별빛  " }),
    });
    expect(updated.status).toBe(200);
    // The stored value is trimmed.
    expect(await updated.json()).toEqual({ nickname: "별빛" });
    expect(await (await call("/v1/me/profile", { headers: auth(account.token) })).json()).toEqual({ nickname: "별빛" });
  });

  it("rejects duplicate normalized nicknames but permits the owner to resubmit", async () => {
    const first = await signup("dup-one@example.org");
    const second = await signup("dup-two@example.org");
    const nickname = `가${crypto.randomUUID().slice(0, 4)}`;
    const response = await call("/v1/me/profile", {
      method: "PUT", headers: auth(first.token), body: JSON.stringify({ nickname: `\u1100\u1161${nickname.slice(1)}` }),
    });
    expect(response.status).toBe(200);
    const duplicate = await call("/v1/me/profile", {
      method: "PUT", headers: auth(second.token), body: JSON.stringify({ nickname }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "nickname_taken" });
    expect(await (await call("/v1/me/profile", {
      method: "PUT", headers: auth(first.token), body: JSON.stringify({ nickname }),
    })).json()).toEqual({ nickname });
    expect(await (await call("/v1/me/profile", { headers: auth(first.token) })).json()).toEqual({ nickname });
  });

  it("grandfathers existing duplicate rows and allows both owners to keep their nickname", async () => {
    const first = await signup("legacy-dup-one@example.org");
    const second = await signup("legacy-dup-two@example.org");
    await env.DB.prepare("UPDATE users SET nickname='예전중복' WHERE id IN (?,?)").bind(first.id, second.id).run();
    for (const account of [first, second]) {
      const response = await call("/v1/me/profile", {
        method: "PUT", headers: auth(account.token), body: JSON.stringify({ nickname: "예전중복" }),
      });
      expect(response.status).toBe(200);
    }
  });

  it("atomically grants a concurrently requested nickname to only one account", async () => {
    const first = await signup("claim-race-one@example.org");
    const second = await signup("claim-race-two@example.org");
    const nickname = `경합${crypto.randomUUID().slice(0, 5)}`;
    const responses = await Promise.all([first, second].map(account => call("/v1/me/profile", {
      method: "PUT", headers: auth(account.token), body: JSON.stringify({ nickname }),
    })));
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    const claims = await env.DB.prepare("SELECT COUNT(*) count FROM nickname_claims WHERE normalized_nickname=?")
      .bind(nickname).first<{ count: number }>();
    expect(claims?.count).toBe(1);
  });

  it("rejects empty, over-long, control and invisible-format nicknames", async () => {
    const account = await signup("nickname-invalid@example.org");
    for (const nickname of ["", "   ", "x".repeat(21), "줄\n바꿈", "탭\t문자", "nul\u0000",
      "bidi\u202Ename", "zero\u200Bwidth", "bom\uFEFFx", "c1\u0085x", "del\u007Fx", "soft\u00ADhyphen"]) {
      const response = await call("/v1/me/profile", {
        method: "PUT", headers: auth(account.token), body: JSON.stringify({ nickname }),
      });
      expect(response.status, JSON.stringify(nickname)).toBe(400);
    }
    // The rejected writes never replaced the default.
    expect(await (await call("/v1/me/profile", { headers: auth(account.token) })).json()).toEqual({ nickname: DEFAULT_NICKNAME });
  });

  it("keeps international letters and joined emoji valid", async () => {
    const account = await signup("nickname-unicode@example.org");
    // Latin (with accents), Korean, Arabic, Hebrew and a ZWJ emoji sequence are
    // all legitimate display names and must not be rejected.
    const suffix = crypto.randomUUID().slice(0, 4);
    for (const nickname of [`café${suffix}`, `김철수${suffix}`, `محمد${suffix}`, `עברית${suffix}`, `👨‍👩‍👧 ${suffix}`, `가족👨‍👩‍👧${suffix[0]}`]) {
      const response = await call("/v1/me/profile", {
        method: "PUT", headers: auth(account.token), body: JSON.stringify({ nickname }),
      });
      expect(response.status, JSON.stringify(nickname)).toBe(200);
      expect(await (await call("/v1/me/profile", { headers: auth(account.token) })).json()).toEqual({ nickname });
    }
  });

  it("requires authentication for read and update", async () => {
    expect((await call("/v1/me/profile")).status).toBe(401);
    expect((await call("/v1/me/profile", { method: "PUT", body: JSON.stringify({ nickname: "익명" }) })).status).toBe(401);
  });

  it("never exposes the email local part from comment, reply or profile responses", async () => {
    const author = await signup("comment-identity@example.org");
    const viewer = await signup("identity-viewer@example.org");
    const { issueId, articleId } = await issue();
    await call("/v1/me/profile", {
      method: "PUT", headers: auth(author.token), body: JSON.stringify({ nickname: "공개이름" }),
    });
    const post = await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "root comment" }),
    });
    const root = await post.json() as { id: number };
    await call(`/v1/issues/${issueId}/comments`, {
      method: "POST", headers: auth(author.token), body: JSON.stringify({ body: "reply comment", parent_id: root.id }),
    });
    await call("/v1/me/profile", {
      method: "PUT", headers: auth(author.token), body: JSON.stringify({ nickname: `새공개${crypto.randomUUID().slice(0, 4)}` }),
    });

    const listing = await call(`/v1/issues/${issueId}/comments`, { headers: auth(viewer.token) });
    const listingText = JSON.stringify(await listing.json());
    expect(listingText).not.toContain("comment-identity");
    expect(listingText).not.toContain("comment-identity@example.org");
    const rootItem = (await (await call(`/v1/issues/${issueId}/comments`, { headers: auth(viewer.token) })).json() as {
      items: Array<{ nickname: string; replies: Array<{ nickname: string }> }>;
    }).items[0];
    expect(rootItem.nickname).toBe("공개이름");
    expect(rootItem.replies[0].nickname).toBe("공개이름");

    const replies = await call(`/v1/comments/${root.id}/replies`, { headers: auth(viewer.token) });
    const repliesBody = await replies.json() as { items: Array<{ nickname: string }> };
    expect(JSON.stringify(repliesBody)).not.toContain("comment-identity");
    expect(repliesBody.items[0].nickname).toBe("공개이름");

    const stats = await call(`/v1/users/${author.id}/profile-stats?article_id=${articleId}`, { headers: auth(viewer.token) });
    const statsBody = await stats.json() as { nickname: string };
    expect(JSON.stringify(statsBody)).not.toContain("comment-identity");
    expect(statsBody.nickname).not.toBe("공개이름");
  });

  it("gives a pre-nickname account the neutral default on every public path", async () => {
    // Simulate an account created before the nickname column existed: the row has
    // a NULL nickname, so no public path may fall back to the email local part.
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare("INSERT INTO users(email,password_hash,created_at) VALUES(?,?,?)")
      .bind("legacy-null-nick@example.org", "unused", now).run();
    const legacy = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind("legacy-null-nick@example.org").first<{ id: number }>();
    const { issueId, articleId } = await issue();
    await env.DB.prepare("INSERT INTO comments(user_id,article_id,issue_id,body,created_at) VALUES(?,?,?,?,?)")
      .bind(legacy!.id, articleId, issueId, "legacy comment", now).run();

    const listing = await call(`/v1/issues/${issueId}/comments`);
    const body = await listing.json() as { items: Array<{ nickname: string }> };
    expect(body.items[0].nickname).toBe(DEFAULT_NICKNAME);
    expect(JSON.stringify(body)).not.toContain("legacy-null-nick");

    const viewer = await signup("legacy-viewer@example.org");
    const stats = await call(`/v1/users/${legacy!.id}/profile-stats?article_id=${articleId}`, { headers: auth(viewer.token) });
    expect((await stats.json() as { nickname: string }).nickname).toBe(DEFAULT_NICKNAME);
  });
});

describe("block list public nickname", () => {
  it("shows each blocked account's public nickname and never the email", async () => {
    const viewer = await signup("blocklist-viewer@example.org");
    const named = await signup("blocklist-named@example.org");
    const unnamed = await signup("blocklist-unnamed@example.org");
    await call("/v1/me/profile", {
      method: "PUT", headers: auth(named.token), body: JSON.stringify({ nickname: "별명A" }),
    });
    expect((await call(`/v1/users/${named.id}/block`, { method: "POST", headers: auth(viewer.token) })).status).toBe(200);
    expect((await call(`/v1/users/${unnamed.id}/block`, { method: "POST", headers: auth(viewer.token) })).status).toBe(200);

    const listed = await call("/v1/me/blocks", { headers: auth(viewer.token) });
    const body = await listed.json() as { count: number; items: Array<{ user_id: number; nickname: string; created_at: number }> };
    expect(body.count).toBe(2);
    const byId = new Map(body.items.map(item => [item.user_id, item.nickname]));
    expect(byId.get(named.id)).toBe("별명A");
    // An account that never chose one shows the neutral default.
    expect(byId.get(unnamed.id)).toBe(DEFAULT_NICKNAME);
    // No blocked row leaks any account's email local part.
    const text = JSON.stringify(body);
    for (const local of ["blocklist-viewer", "blocklist-named", "blocklist-unnamed"]) {
      expect(text).not.toContain(local);
    }
  });

  it("lists duplicate nicknames independently by user id", async () => {
    const viewer = await signup("dupblock-viewer@example.org");
    const first = await signup("dupblock-a@example.org");
    const second = await signup("dupblock-b@example.org");
    await env.DB.prepare("UPDATE users SET nickname='같은이름' WHERE id IN (?,?)").bind(first.id, second.id).run();
    for (const who of [first, second]) {
      expect((await call(`/v1/users/${who.id}/block`, { method: "POST", headers: auth(viewer.token) })).status).toBe(200);
    }
    const body = await (await call("/v1/me/blocks", { headers: auth(viewer.token) })).json() as { items: Array<{ user_id: number; nickname: string }> };
    const mine = body.items.filter(item => item.user_id === first.id || item.user_id === second.id);
    expect(mine).toHaveLength(2);
    expect(mine.every(item => item.nickname === "같은이름")).toBe(true);
    expect(new Set(mine.map(item => item.user_id)).size).toBe(2);
  });

  it("scopes the block list to the requesting account", async () => {
    const viewer = await signup("scope-viewer@example.org");
    const other = await signup("scope-other@example.org");
    const target = await signup("scope-target@example.org");
    expect((await call(`/v1/users/${target.id}/block`, { method: "POST", headers: auth(other.token) })).status).toBe(200);
    const body = await (await call("/v1/me/blocks", { headers: auth(viewer.token) })).json() as { count: number; items: unknown[] };
    expect(body.count).toBe(0);
    expect(body.items).toEqual([]);
    expect((await call("/v1/me/blocks")).status).toBe(401);
  });
});

describe("recommendation personalization preference", () => {
  it("defaults to on and persists an explicit opt-out", async () => {
    const account = await signup("recommendation-default@example.org");
    const initial = await call("/v1/me/recommendation", { headers: auth(account.token) });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({ personalization: true });

    const off = await call("/v1/me/recommendation", {
      method: "PUT", headers: auth(account.token), body: JSON.stringify({ personalization: false }),
    });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ personalization: false });
    expect(await (await call("/v1/me/recommendation", { headers: auth(account.token) })).json()).toEqual({ personalization: false });

    const on = await call("/v1/me/recommendation", {
      method: "PUT", headers: auth(account.token), body: JSON.stringify({ personalization: true }),
    });
    expect(await on.json()).toEqual({ personalization: true });
  });

  it("settles on the last of two sequential writes", async () => {
    const account = await signup("recommendation-last-write@example.org");
    const put = (personalization: boolean) => call("/v1/me/recommendation", {
      method: "PUT", headers: auth(account.token), body: JSON.stringify({ personalization }),
    });
    const read = async () => (await call("/v1/me/recommendation", { headers: auth(account.token) })).json();
    // The client serializes writes; when they do reach the server in order the
    // stored value is exactly the user's last choice, in either direction.
    await put(false);
    await put(true);
    expect(await read()).toEqual({ personalization: true });
    await put(false);
    expect(await read()).toEqual({ personalization: false });
  });

  it("rejects a non-boolean personalization value and requires authentication", async () => {
    const account = await signup("recommendation-invalid@example.org");
    for (const body of [{ personalization: "off" }, { personalization: 0 }, { personalization: null }, {}]) {
      const response = await call("/v1/me/recommendation", {
        method: "PUT", headers: auth(account.token), body: JSON.stringify(body),
      });
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect((await call("/v1/me/recommendation")).status).toBe(401);
    expect((await call("/v1/me/recommendation", { method: "PUT", body: JSON.stringify({ personalization: false }) })).status).toBe(401);
  });

  async function insertIssues(startId: number, categories: string[], updatedAt: number): Promise<number[]> {
    const ids = categories.map((_, index) => startId + index);
    const articles = ids.map((id, index) => env.DB.prepare(`INSERT INTO articles
      (id,url,title,provider,category,published_at,fetched_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(id, `https://example.com/reco-test/${id}`, `Reco issue ${id}`, "Test", categories[index], "2026-10-27T10:00:00Z", updatedAt));
    for (let offset = 0; offset < articles.length; offset += 80) await env.DB.batch(articles.slice(offset, offset + 80));
    const issues = ids.map((id, index) => env.DB.prepare(`INSERT INTO issue_generation_issues
      (generation_id,issue_id,cluster_key,title,category,created_at,updated_at,summary,summary_model)
      VALUES('legacy',?,?,?,?,?,?,NULL,NULL)`).bind(id, `reco-test-${id}`, `Reco issue ${id}`, categories[index], updatedAt, updatedAt));
    for (let offset = 0; offset < issues.length; offset += 80) await env.DB.batch(issues.slice(offset, offset + 80));
    const links = ids.map(id => env.DB.prepare(`INSERT INTO issue_generation_articles
      (generation_id,cluster_key,article_id) VALUES('legacy',?,?)`).bind(`reco-test-${id}`, id));
    for (let offset = 0; offset < links.length; offset += 80) await env.DB.batch(links.slice(offset, offset + 80));
    return ids;
  }

  async function cleanupIssues(ids: number[]): Promise<void> {
    const first = Math.min(...ids);
    const last = Math.max(...ids);
    await env.DB.prepare("DELETE FROM comments WHERE article_id BETWEEN ? AND ?").bind(first, last).run();
    await env.DB.prepare("DELETE FROM issue_generation_issues WHERE generation_id='legacy' AND issue_id BETWEEN ? AND ?").bind(first, last).run();
    await env.DB.prepare("DELETE FROM articles WHERE id BETWEEN ? AND ?").bind(first, last).run();
  }

  it("stops interest-first sorting and drops the reason when personalization is off", async () => {
    const account = await signup("recommendation-off@example.org");
    await call("/v1/me/interests", {
      method: "PUT", headers: auth(account.token), body: JSON.stringify({ items: ["사회"] }),
    });
    const now = Math.floor(Date.now() / 1000);
    // 과학·기술 is newest; 사회 matches the interest but is older.
    const ids = await insertIssues(70_000, ["과학·기술", "사회"], now - 10);
    try {
      await env.DB.prepare("UPDATE issue_generation_issues SET updated_at=? WHERE generation_id='legacy' AND issue_id=?")
        .bind(now - 1, ids[0]).run();

      const on = await (await call("/v1/home?sort=recommended", { headers: auth(account.token) })).json() as HomeFeed;
      expect(on.items.map(issue => issue.category)).toEqual(["사회", "과학·기술"]);
      expect(on.items[0].recommendation_interest).toBe("사회");

      await call("/v1/me/recommendation", {
        method: "PUT", headers: auth(account.token), body: JSON.stringify({ personalization: false }),
      });
      expect((await call("/v1/me/recommendation", { headers: auth(account.token) })).status).toBe(200);
      expect(await (await call("/v1/me/recommendation", { headers: auth(account.token) })).json()).toEqual({ personalization: false });

      const off = await (await call("/v1/home?sort=recommended", { headers: auth(account.token) })).json() as HomeFeed;
      // Interest-first ordering is disabled: the newer 과학·기술 issue now leads.
      expect(off.items.map(issue => issue.category)).toEqual(["과학·기술", "사회"]);
      expect(off.items.every(issue => issue.recommendation_interest === null)).toBe(true);
      // The declared interest is still reported so the category sheet keeps working.
      expect(off.interests).toEqual(["사회"]);

      // 추천순/최신순 stay distinct: newest is a recency order regardless of the setting.
      const newest = await (await call("/v1/home?sort=newest", { headers: auth(account.token) })).json() as HomeFeed;
      expect(newest.items[0].category).toBe("과학·기술");
      expect(newest.items.every(issue => issue.recommendation_interest === null)).toBe(true);
    } finally {
      await cleanupIssues(ids);
    }
  });
});
