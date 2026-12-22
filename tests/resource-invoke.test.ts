// @vitest-environment node
/**
 * 统一调用器测试 —— 三条接口（inproc / mcp / run）× 授权 × 限额。
 *
 * 重点覆盖**不该做的事**：
 * - 未授权时**绝不**发起任何网络/进程动作（用一个会自曝的 inproc 实现来验证）；
 * - 远程 MCP 接口非 https 时拒绝（不因调用器成为绕过点）；
 * - 不重试：失败的调用只发生一次（用计数实现验证）。
 */
import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  invokeResource,
  operationRisk,
  type ResourceInvokeContext,
} from "../src/main/resource-invoke";
import type { ResourceDescriptor } from "../src/shared/resource-registry";
import type { ResourceGrantLayer } from "../src/shared/resource-grants";
import { TOOL_OUTPUT_MAX_CHARS } from "../src/shared/shell";
import type { McpServer } from "../src/shared/settings";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-mcp-server.mjs");

const layer = (tier: ResourceGrantLayer["tier"], rules: ResourceGrantLayer["rules"]): ResourceGrantLayer => ({ tier, rules });

// 注意：故意用 authority 前缀而非 `mcp://*` —— 裸通配是被刻意堵死的后门。
const ALLOW_ALL = [
  layer("global", {
    tool: { allow: ["tool://local/*"] },
    mcp: { allow: ["mcp://local/*", "mcp://peer-a/*"] },
    agent: { allow: ["agent://local/*"] },
    workflow: { allow: ["workflow://peer-b/*"] },
  }),
];

function desc(uri: string, over: Partial<ResourceDescriptor> = {}): ResourceDescriptor {
  const parsed = { kind: uri.split("://")[0] as ResourceDescriptor["kind"], authority: "local", path: uri.split("/").slice(3).join("/") };
  return {
    uri,
    kind: parsed.kind,
    distance: uri.includes("//local/") || uri.includes("//local/") ? "local" : "remote",
    authority: uri.split("://")[1].split("/")[0],
    path: uri.split("/").slice(3).join("/"),
    ...over,
  };
}

let calls = 0;
const openServers: http.Server[] = [];
const openSockets = new Set<import("node:net").Socket>();

afterEach(async () => {
  calls = 0;
  for (const sock of openSockets) sock.destroy();
  openSockets.clear();
  await Promise.all(openServers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
});

function baseCtx(over: Partial<ResourceInvokeContext> = {}): ResourceInvokeContext {
  return {
    layers: ALLOW_ALL,
    ...over,
    inprocTools: {
      "kb.search": (a) => {
        calls += 1;
        return { hits: (a as { q?: string }).q ?? "none" };
      },
      "slow.tool": async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 500));
        return "late";
      },
      "boom.tool": () => {
        calls += 1;
        throw new Error("tool exploded");
      },
      "huge.tool": () => {
        calls += 1;
        return "x".repeat(TOOL_OUTPUT_MAX_CHARS + 1000);
      },
    },
  };
}

describe("授权：唯一拦截点", () => {
  it("未授权 → denied，且不发起任何动作（inproc 计数为 0）", async () => {
    const ctx = baseCtx({ layers: [], discovered: [desc("tool://local/kb.search")] });
    const r = await invokeResource({ uri: "tool://local/kb.search", operation: "search" }, ctx);
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe("denied");
    expect(r.text).toBe("");
    expect(calls).toBe(0);
  });

  it("被 deny 的资源同样拦下（跨层不可上抬）", async () => {
    const ctx = baseCtx({
      layers: [...ALLOW_ALL, layer("project", { tool: { deny: ["tool://local/kb.search"] } })],
      discovered: [desc("tool://local/kb.search")],
    });
    const r = await invokeResource({ uri: "tool://local/kb.search", operation: "search" }, ctx);
    expect(r.errorCode).toBe("denied");
    expect(calls).toBe(0);
  });

  it("managed 天花板压过一切", async () => {
    const ctx = baseCtx({
      managed: { rules: { tool: { allow: ["tool://local/other"] } } },
      discovered: [desc("tool://local/kb.search")],
    });
    expect((await invokeResource({ uri: "tool://local/kb.search", operation: "search" }, ctx)).errorCode).toBe("denied");
  });

  it("授权通过才放行", async () => {
    const ctx = baseCtx({ discovered: [desc("tool://local/kb.search")] });
    const r = await invokeResource({ uri: "tool://local/kb.search", operation: "search", args: { q: "hi" } }, ctx);
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.text)).toEqual({ hits: "hi" });
    expect(calls).toBe(1);
  });
});

describe("句柄与可达性", () => {
  it("句柄非法 → not-found，不做任何事", async () => {
    const ctx = baseCtx();
    const r = await invokeResource({ uri: "garbage", operation: "x" }, ctx);
    expect(r.errorCode).toBe("not-found");
    expect(calls).toBe(0);
  });

  it("已授权但清单里没有 → not-found", async () => {
    const ctx = baseCtx({ discovered: [desc("tool://local/other")] });
    expect((await invokeResource({ uri: "tool://local/kb.search", operation: "x" }, ctx)).errorCode).toBe("not-found");
  });

  it("未提供清单 → not-found（不猜）", async () => {
    const ctx = baseCtx();
    expect((await invokeResource({ uri: "tool://local/kb.search", operation: "x" }, ctx)).errorCode).toBe("not-found");
  });
});

describe("inproc 接口", () => {
  const ctx = (over: Partial<ResourceInvokeContext> = {}) =>
    baseCtx({ discovered: [desc("tool://local/kb.search"), desc("tool://local/slow.tool"), desc("tool://local/boom.tool"), desc("tool://local/huge.tool")], ...over });

  it("对象结果 → JSON 文本 + shared", async () => {
    const r = await invokeResource({ uri: "tool://local/kb.search", operation: "search", args: { q: "x" } }, ctx());
    expect(r.ok).toBe(true);
    expect(r.shared).toEqual({ hits: "x" });
    expect(r.truncated).toBeUndefined();
  });

  it("字符串结果直出", async () => {
    const r = await invokeResource({ uri: "tool://local/kb.search", operation: "search", args: { q: "plain" } }, ctx());
    expect(JSON.parse(r.text)).toEqual({ hits: "plain" });
  });

  it("未注册工具 → not-found", async () => {
    const c = baseCtx({ discovered: [desc("tool://local/unknown")] });
    expect((await invokeResource({ uri: "tool://local/unknown", operation: "x" }, c)).errorCode).toBe("not-found");
  });

  it("工具抛错 → transport 归一", async () => {
    const r = await invokeResource({ uri: "tool://local/boom.tool", operation: "x" }, ctx());
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe("transport");
    expect(r.error).toContain("tool exploded");
  });

  it("超时 → timeout", async () => {
    const r = await invokeResource({ uri: "tool://local/slow.tool", operation: "x", timeoutOverrideMs: 50 }, ctx());
    expect(r.errorCode).toBe("timeout");
  });

  it("超时上限受 descriptor.limits 约束（不能靠请求参数突破）", async () => {
    const c = baseCtx({
      discovered: [desc("tool://local/slow.tool", { limits: { timeoutMs: 60 } })],
    });
    // 请求 5000ms，但 limits 压到 60ms → 仍应超时
    const r = await invokeResource({ uri: "tool://local/slow.tool", operation: "x", timeoutOverrideMs: 5000 }, c);
    expect(r.errorCode).toBe("timeout");
  });

  it("体积超限截断并打标记", async () => {
    const r = await invokeResource({ uri: "tool://local/huge.tool", operation: "x" }, ctx());
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(TOOL_OUTPUT_MAX_CHARS);
  });

  it("不重试：失败只发生一次", async () => {
    await invokeResource({ uri: "tool://local/boom.tool", operation: "x" }, ctx());
    expect(calls).toBe(1);
  });

  it("onUsage 回调被调用", async () => {
    const seen: [string, boolean][] = [];
    const c = baseCtx({
      discovered: [desc("tool://local/kb.search")],
      onUsage: (uri, ok) => seen.push([uri, ok]),
    });
    await invokeResource({ uri: "tool://local/kb.search", operation: "search" }, c);
    expect(seen).toEqual([["tool://local/kb.search", true]]);
  });
});

describe("mcp 接口（真起 server）", () => {
  const stdioServer: McpServer = { type: "stdio", enabled: true, command: process.execPath, args: [FIXTURE], timeoutMs: 8000 };

  it("stdio tools/call 走通", async () => {
    const d = desc("mcp://local/fs", { interfaces: [{ protocol: "mcp", transport: "stdio" }] });
    const ctx = baseCtx({ discovered: [d], resolveMcpServer: () => stdioServer });
    const r = await invokeResource({ uri: "mcp://local/fs", operation: "echo", args: { a: 1 } }, ctx);
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.text)).toEqual({ a: 1 });
  });

  it("未声明 mcp 接口 → unsupported", async () => {
    const d = desc("mcp://local/fs", { interfaces: [{ protocol: "run" }] });
    const ctx = baseCtx({ discovered: [d], resolveMcpServer: () => stdioServer });
    expect((await invokeResource({ uri: "mcp://local/fs", operation: "echo" }, ctx)).errorCode).toBe("unsupported");
  });

  it("解析不出 McpServer → not-found", async () => {
    const d = desc("mcp://local/fs", { interfaces: [{ protocol: "mcp" }] });
    const ctx = baseCtx({ discovered: [d], resolveMcpServer: () => null });
    expect((await invokeResource({ uri: "mcp://local/fs", operation: "echo" }, ctx)).errorCode).toBe("not-found");
  });

  it("远程接口非 https → 拒绝（调用器不成为绕过点）", async () => {
    const d = desc("mcp://peer-a/pg", {
      distance: "remote",
      authority: "peer-a",
      interfaces: [{ protocol: "mcp", transport: "v2", endpoint: "http://peer-a/mcp" }],
    });
    const ctx = baseCtx({ discovered: [d], resolveMcpServer: () => stdioServer });
    const r = await invokeResource({ uri: "mcp://peer-a/pg", operation: "query" }, ctx);
    expect(r.errorCode).toBe("protocol");
  });

  it("工具业务失败 → tool-error 且 ok=false，但内容保留", async () => {
    const d = desc("mcp://local/fs", { interfaces: [{ protocol: "mcp", transport: "stdio" }] });
    const ctx = baseCtx({ discovered: [d], resolveMcpServer: () => stdioServer });
    const r = await invokeResource({ uri: "mcp://local/fs", operation: "tool-error" }, ctx);
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe("tool-error");
    expect(r.isError).toBe(true);
    expect(r.text).toBe("业务失败");
  });

  it("MCP 协议错 → protocol", async () => {
    const d = desc("mcp://local/fs", { interfaces: [{ protocol: "mcp", transport: "stdio" }] });
    const ctx = baseCtx({ discovered: [d], resolveMcpServer: () => stdioServer });
    expect((await invokeResource({ uri: "mcp://local/fs", operation: "malformed" }, ctx)).errorCode).toBe("protocol");
  });

  it("体积超限 → truncated", async () => {
    const d = desc("mcp://local/fs", { interfaces: [{ protocol: "mcp", transport: "stdio" }] });
    const ctx = baseCtx({ discovered: [d], resolveMcpServer: () => stdioServer });
    const r = await invokeResource({ uri: "mcp://local/fs", operation: "huge" }, ctx);
    expect(r.truncated).toBe(true);
  });

  it("远程 v2 over http 真跑一次（server 起了 http）", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "remote-ok" }] } }));
    });
    server.on("connection", (s) => {
      openSockets.add(s);
      s.on("close", () => openSockets.delete(s));
    });
    openServers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;

    const d = desc("mcp://peer-a/pg", {
      distance: "remote",
      authority: "peer-a",
      interfaces: [{ protocol: "mcp", transport: "v2", endpoint: `https://peer-a.example/mcp` }],
    });
    // endpoint 是 https 才放行；resolveMcpServer 返回本地 http server 只作传输层
    const ctx = baseCtx({
      discovered: [d],
      resolveMcpServer: () => ({ type: "remote", enabled: true, url: `http://127.0.0.1:${port}/mcp`, transport: "v2", timeoutMs: 3000 }),
    });
    const r = await invokeResource({ uri: "mcp://peer-a/pg", operation: "query" }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toBe("remote-ok");
  });
});

describe("run 接口（agent / workflow）", () => {
  const dAgent = desc("agent://local/reviewer");
  const dWfRemote = desc("workflow://peer-b/etl/nightly", { distance: "remote", authority: "peer-b" });

  it("近程 agent 走 runLocal", async () => {
    const seen: string[] = [];
    const ctx = baseCtx({
      discovered: [dAgent],
      runLocal: async (_d, prompt) => {
        seen.push(prompt);
        return { ok: true, text: "reviewed", shared: { score: 1 } };
      },
      runRemote: async () => ({ ok: true, text: "SHOULD NOT HAPPEN" }),
    });
    const r = await invokeResource({ uri: "agent://local/reviewer", operation: "review", prompt: "看这段" }, ctx);
    expect(r.ok).toBe(true);
    expect(r.text).toBe("reviewed");
    expect(r.shared).toEqual({ score: 1 });
    expect(seen).toEqual(["看这段"]);
  });

  it("远程 workflow 走 runRemote（不误用近程）", async () => {
    const ctx = baseCtx({
      discovered: [dWfRemote],
      runLocal: async () => ({ ok: true, text: "SHOULD NOT HAPPEN" }),
      runRemote: async (_d, prompt) => ({ ok: true, text: `remote:${prompt}` }),
    });
    const r = await invokeResource({ uri: "workflow://peer-b/etl/nightly", operation: "run", args: { x: 1 } }, ctx);
    expect(r.text).toBe('remote:{"x":1}');
  });

  it("未注册执行器 → unsupported", async () => {
    const ctx = baseCtx({ discovered: [dAgent] });
    expect((await invokeResource({ uri: "agent://local/reviewer", operation: "x" }, ctx)).errorCode).toBe("unsupported");
  });

  it("执行器抛错 → transport", async () => {
    const ctx = baseCtx({
      discovered: [dAgent],
      runLocal: async () => {
        throw new Error("kernel died");
      },
    });
    const r = await invokeResource({ uri: "agent://local/reviewer", operation: "x" }, ctx);
    expect(r.errorCode).toBe("transport");
    expect(r.error).toContain("kernel died");
  });

  it("无 prompt 时用 args 兜底", async () => {
    let got = "";
    const ctx = baseCtx({
      discovered: [dAgent],
      runLocal: async (_d, p) => {
        got = p;
        return { ok: true, text: "x" };
      },
    });
    await invokeResource({ uri: "agent://local/reviewer", operation: "x", args: { a: 1 } }, ctx);
    expect(got).toBe('{"a":1}');
  });
});

describe("limits", () => {
  it("dailyCalls 为 0 → limit-exceeded（不发动作）", async () => {
    const d = desc("tool://local/kb.search", { limits: { dailyCalls: 0 } });
    const ctx = baseCtx({ discovered: [d] });
    const r = await invokeResource({ uri: "tool://local/kb.search", operation: "search" }, ctx);
    expect(r.errorCode).toBe("limit-exceeded");
    expect(calls).toBe(0);
  });

  it("limits 正常值不拦截", async () => {
    const d = desc("tool://local/kb.search", { limits: { dailyCalls: 100, maxConcurrency: 2 } });
    const ctx = baseCtx({ discovered: [d] });
    expect((await invokeResource({ uri: "tool://local/kb.search", operation: "search" }, ctx)).ok).toBe(true);
  });
});

describe("operationRisk", () => {
  const d = desc("tool://local/db", { operations: [{ name: "read", risk: "read" }, { name: "write", risk: "write" }] });

  it("按 operations 判定", () => {
    expect(operationRisk(d, "read")).toBe("read");
    expect(operationRisk(d, "write")).toBe("write");
  });

  it("未知操作按 write 从严", () => {
    expect(operationRisk(d, "unknown")).toBe("write");
  });

  it("无 operations 列表按 write 从严", () => {
    expect(operationRisk(desc("tool://local/x"), "any")).toBe("write");
  });
});