// @vitest-environment node
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  awfRequest,
  awfRefreshTokens,
  createAwfAuthedRequester,
  importTemplateToProject,
  importPublicToProject,
  isAwfAuthFailure,
  validateAwfPath,
  tokenFromAuthPayload,
  userIdFromAuthPayload,
  awfFetchMe,
  awfProbeCapabilityEndpoint,
  normalizeAwfEmail,
} from "../src/main/awf";
import type { AwfSettings } from "../src/shared/settings";

const CFG: AwfSettings = { baseUrl: "http://127.0.0.1:9" }; // 端口 9 = 不可达

describe("validateAwfPath", () => {
  it("仅允许 /api/ 前缀", () => {
    expect(validateAwfPath("/api/templates")).toBe("/api/templates");
    expect(validateAwfPath("/api/catalog?q=x")).toBe("/api/catalog?q=x");
    expect(validateAwfPath("/v1/chat")).toBeNull();
    expect(validateAwfPath("http://evil/api/x")).toBeNull();
    expect(validateAwfPath("")).toBeNull();
    expect(validateAwfPath(123)).toBeNull();
  });

  it("拒绝路径逃逸 / 注入", () => {
    expect(validateAwfPath("/api/../etc/passwd")).toBeNull();
    expect(validateAwfPath("/api\\x")).toBeNull();
    expect(validateAwfPath("/api//evil.com/x")).toBeNull();
    expect(validateAwfPath("/api/foo:bar")).toBeNull();
    expect(validateAwfPath("/api/a#b")).toBeNull();
    expect(validateAwfPath("/api/" + "a".repeat(2000))).toBeNull();
  });
});

describe("awfRequest", () => {
  it("非法路径直接拒绝（不发网络请求）", async () => {
    const r = await awfRequest(CFG, "/admin/secret");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("非法");
  });

  it("拒绝非白名单方法", async () => {
    const r = await awfRequest(CFG, "/api/templates", { method: "TRACE" });
    expect(r.ok).toBe(false);
    expect(r.error).toContain("方法");
  });

  it("连接失败返回错误（不抛异常）", async () => {
    const r = await awfRequest(CFG, "/api/templates");
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  }, 20000);

  it("拒绝非 http baseUrl", async () => {
    const r = await awfRequest({ baseUrl: "ftp://x" }, "/api/templates");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("http");
  });
});

describe("importTemplateToProject", () => {
  let tmp = "";
  let project = "";

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-awf-"));
    project = path.join(tmp, "proj");
    fs.mkdirSync(project, { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("非法 templateId / 不存在目录被拒绝", async () => {
    const r1 = await importTemplateToProject(CFG, "../evil", project);
    expect(r1.ok).toBe(false);
    const r2 = await importTemplateToProject(CFG, "t1", path.join(tmp, "nope"));
    expect(r2.ok).toBe(false);
  });

  it("公开目录 / 分享 id 非法时不发请求", async () => {
    const bad = await importPublicToProject(CFG, { kind: "catalog", id: "../x", projectCwd: project });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("非法");
    const share = await importPublicToProject(CFG, { kind: "share", id: "abc", projectCwd: project });
    expect(share.ok).toBe(false);
  });

  it("拉取失败（平台未启动）返回错误", async () => {
    const r = await importTemplateToProject(CFG, "tmpl-1", project);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("拉取模板失败");
  }, 20000);
});

describe("AWF 登录 payload", () => {
  it("tokenFromAuthPayload 识别 access_token / token", () => {
    expect(tokenFromAuthPayload({ access_token: "aaa", refresh_token: "rrr" })).toEqual({
      access: "aaa",
      refresh: "rrr",
    });
    expect(tokenFromAuthPayload({ token: "only" })).toEqual({ access: "only" });
    expect(tokenFromAuthPayload({ detail: "nope" })).toBeNull();
    expect(tokenFromAuthPayload(null)).toBeNull();
  });

  it("userIdFromAuthPayload 提取数字 userId", () => {
    expect(userIdFromAuthPayload({ user: { id: 42 } })).toBe(42);
    expect(userIdFromAuthPayload({ user_id: 7 })).toBe(7);
    expect(userIdFromAuthPayload({ userId: 9 })).toBe(9);
    expect(userIdFromAuthPayload({ id: 12 })).toBe(12);
    expect(userIdFromAuthPayload({ id: 0 })).toBeUndefined();
    expect(userIdFromAuthPayload({ id: "12" })).toBeUndefined();
    expect(userIdFromAuthPayload(null)).toBeUndefined();
  });

  it("normalizeAwfEmail 校验", () => {
    expect(normalizeAwfEmail("  A@B.com ")).toBe("a@b.com");
    expect(normalizeAwfEmail("no-at")).toBeNull();
    expect(normalizeAwfEmail("")).toBeNull();
  });

  it("isAwfAuthFailure 识别 HTTP 401/无效令牌文案", () => {
    expect(isAwfAuthFailure(401)).toBe(true);
    expect(isAwfAuthFailure(400, "无效令牌")).toBe(true);
    // 无 Bearer 时平台也回 401「未登录」——authed requester 靠「无 access 则不 refresh」区分
    expect(isAwfAuthFailure(401, "未登录")).toBe(true);
    expect(isAwfAuthFailure(undefined, "未登录")).toBe(false);
    expect(isAwfAuthFailure(200)).toBe(false);
    expect(isAwfAuthFailure(undefined, "请求超时")).toBe(false);
  });
});

describe("AWF token refresh / authed proxy", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("awfRefreshTokens 用 refresh_token 换 access，且不带旧 Bearer", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBeNull();
      expect(JSON.parse(String(init?.body))).toEqual({ refresh_token: "rr" });
      return new Response(JSON.stringify({ access_token: "new-a", refresh_token: "new-r" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const r = await awfRefreshTokens(
      { baseUrl: "https://awf.example", token: "expired" },
      "rr",
    );
    expect(r).toEqual({ ok: true, access: "new-a", refresh: "new-r" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe("https://awf.example/api/auth/refresh");
  });

  it("createAwfAuthedRequester：无效令牌时 refresh 后重试成功", async () => {
    let access = "old";
    let refresh: string | undefined = "rr";
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const headers = new Headers(init?.headers);
      calls.push(u.replace("https://awf.example", ""));
      if (u.endsWith("/api/community/feed?sort=new")) {
        if (headers.get("authorization") === "Bearer old") {
          return new Response(JSON.stringify({ detail: "无效令牌" }), { status: 401 });
        }
        if (headers.get("authorization") === "Bearer new-a") {
          return new Response(JSON.stringify({ items: [{ id: 1, title: "ok" }] }), { status: 200 });
        }
      }
      if (u.endsWith("/api/auth/refresh")) {
        return new Response(JSON.stringify({ access_token: "new-a", refresh_token: "new-r" }), {
          status: 200,
        });
      }
      return new Response("nope", { status: 500 });
    }) as unknown as typeof fetch;

    const request = createAwfAuthedRequester({
      getSettings: () => ({ baseUrl: "https://awf.example", token: access }),
      setAccessToken: (t) => {
        access = t;
      },
      getRefreshToken: () => refresh,
      setRefreshToken: (t) => {
        refresh = t;
      },
      clearAccessToken: () => {
        access = "";
      },
    });

    const r = await request({ baseUrl: "https://awf.example", token: "old" }, "/api/community/feed?sort=new");
    expect(r.ok).toBe(true);
    expect(access).toBe("new-a");
    expect(refresh).toBe("new-r");
    expect(calls).toEqual(["/api/community/feed?sort=new", "/api/auth/refresh", "/api/community/feed?sort=new"]);
  });

  it("createAwfAuthedRequester：refresh 失败则清空 access", async () => {
    let access: string | undefined = "old";
    let refresh: string | undefined = "rr";
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/api/community/feed")) {
        return new Response(JSON.stringify({ detail: "无效令牌" }), { status: 401 });
      }
      return new Response(JSON.stringify({ detail: "refresh token 无效" }), { status: 401 });
    }) as unknown as typeof fetch;

    const request = createAwfAuthedRequester({
      getSettings: () => ({ baseUrl: "https://awf.example", token: access }),
      setAccessToken: (t) => {
        access = t;
      },
      getRefreshToken: () => refresh,
      setRefreshToken: (t) => {
        refresh = t;
      },
      clearAccessToken: () => {
        access = undefined;
      },
    });

    const r = await request({ baseUrl: "https://awf.example", token: "old" }, "/api/community/feed?sort=new");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/无效令牌/);
    expect(access).toBeUndefined();
    expect(refresh).toBeUndefined();
  });

  it("awfFetchMe extracts userId/email/displayName and handles missing token or failure", async () => {
    expect(await awfFetchMe({ baseUrl: "https://awf.example" })).toBeNull();
    const okReq = vi.fn(async () => ({
      ok: true,
      json: { user: { id: 88, email: "me@awf.test", display_name: "Me" } },
    })) as unknown as typeof awfRequest;
    expect(await awfFetchMe({ baseUrl: "https://awf.example", token: "tok" }, okReq)).toEqual({
      userId: 88,
      email: "me@awf.test",
      displayName: "Me",
    });
    const failReq = vi.fn(async () => ({ ok: false, status: 401, error: "unauthorized" })) as unknown as typeof awfRequest;
    expect(await awfFetchMe({ baseUrl: "https://awf.example", token: "tok" }, failReq)).toBeNull();
  });

  it("awfProbeCapabilityEndpoint validates URL/method and probes reachable/failing endpoints", async () => {
    expect(await awfProbeCapabilityEndpoint({}, { url: "not a url" })).toEqual({
      ok: false,
      error: "无效的 URL",
    });
    expect(await awfProbeCapabilityEndpoint({}, { url: "file:///etc/passwd" })).toEqual({
      ok: false,
      error: "不允许的协议",
    });
    expect(await awfProbeCapabilityEndpoint({}, { url: "https://cap.example/run", method: "DELETE" })).toEqual({
      ok: false,
      error: "不支持的方法: DELETE",
    });

    const okFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)?.authorization).toBe("Bearer cap-tok");
      expect(init?.method).toBe("POST");
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const okRes = await awfProbeCapabilityEndpoint(
      {},
      { url: "https://cap.example/run", method: "POST", authToken: "cap-tok", body: { x: 1 } },
      { fetchImpl: okFetch },
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.status).toBe(200);
    expect(typeof okRes.latencyMs).toBe("number");

    const errFetch = vi.fn(async () => new Response("bad gateway", { status: 502 })) as unknown as typeof fetch;
    const errRes = await awfProbeCapabilityEndpoint(
      {},
      { url: "https://cap.example/run", method: "GET" },
      { fetchImpl: errFetch },
    );
    expect(errRes).toMatchObject({ ok: false, status: 502, error: "HTTP 502" });

    const nullBodyFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.body).toBe(JSON.stringify({ probe: true }));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const nullBodyRes = await awfProbeCapabilityEndpoint(
      {},
      { url: "https://cap.example/run", method: "POST", body: null },
      { fetchImpl: nullBodyFetch },
    );
    expect(nullBodyRes.ok).toBe(true);
  });
});
