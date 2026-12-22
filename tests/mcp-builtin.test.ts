import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { builtinMcpServers, BUILTIN_MCP_NAMES } from "../src/main/builtin-mcp";

/** 内置 MCP 能力（browser/Playwright/computer/computer-linux）：路径解析 + NDJSON 协议冒烟。 */

const ROOT = path.resolve(__dirname, "..");

interface RpcMsg {
  id?: number;
  result?: unknown;
  error?: unknown;
  method?: string;
}

function rpc(
  script: string,
  messages: RpcMsg[],
  expectIds: number[],
  env?: NodeJS.ProcessEnv,
): Promise<RpcMsg[]> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [path.join(ROOT, "resources", script)], {
      stdio: ["pipe", "pipe", "pipe"],
      env: env ? { ...process.env, ...env } : process.env,
    });
    const out: RpcMsg[] = [];
    let buf = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${script} 响应超时，已收到: ${JSON.stringify(out)}`));
    }, 10_000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith("{")) continue;
        out.push(JSON.parse(t) as RpcMsg);
      }
      if (expectIds.every((id) => out.some((m) => m.id === id))) {
        clearTimeout(timer);
        child.kill("SIGKILL");
        resolve(out);
      }
    });
    for (const m of messages) child.stdin.write(JSON.stringify(m) + "\n");
    child.stdin.end();
  });
}

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: 1, clientCapabilities: {} },
};
const LIST = { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} };

describe("builtin-mcp 路径解析", () => {
  it("含轻量 browser、Playwright、computer、computer-linux；后两者增强默认关闭", () => {
    const dev = builtinMcpServers("/app", false, "/ignored");
    expect(dev.map((e) => e.name)).toEqual([
      BUILTIN_MCP_NAMES.browser,
      BUILTIN_MCP_NAMES["browser-playwright"],
      BUILTIN_MCP_NAMES.computer,
      BUILTIN_MCP_NAMES["computer-linux"],
      BUILTIN_MCP_NAMES.shell,
    ]);
    expect(dev[0].server).toMatchObject({
      type: "stdio",
      enabled: true,
      command: "node",
      source: "builtin",
      args: ["/app/resources/mcp-browser.mjs"],
    });
    expect(dev[1].defaultEnabled).toBe(false);
    expect(dev[1].server.enabled).toBe(false);
    expect(dev[1].server.args).toEqual(["/app/resources/mcp-playwright.mjs"]);
    expect(dev[3].defaultEnabled).toBe(false);
    expect(dev[3].server.args).toEqual(["/app/resources/mcp-computer-linux.mjs"]);
    const packed = builtinMcpServers("/app", true, "/res");
    expect(packed[2].server.args).toEqual(["/res/mcp-computer.mjs"]);
    expect(packed[3].server.args).toEqual(["/res/mcp-computer-linux.mjs"]);
  });
});

describe("mcp-browser.mjs 协议冒烟", () => {
  it("initialize + tools/list（含 browser_snapshot / browser_connect）", async () => {
    const res = await rpc("mcp-browser.mjs", [INIT, LIST], [1, 2]);
    const init = res.find((m) => m.id === 1);
    expect(init?.error).toBeUndefined();
    const tools = (res.find((m) => m.id === 2)?.result as { tools: { name: string }[] }).tools;
    const names = tools.map((t) => t.name);
    for (const n of [
      "browser_launch",
      "browser_connect",
      "browser_navigate",
      "browser_snapshot",
      "browser_eval",
      "browser_click",
      "browser_type",
      "browser_text",
      "browser_screenshot",
      "browser_tabs",
      "browser_close",
    ]) {
      expect(names).toContain(n);
    }
  }, 15_000);
});

describe("mcp-computer.mjs 协议冒烟", () => {
  it("initialize + tools/list 含 Anthropic 别名 + snapshot/confirm + computer_info", async () => {
    const res = await rpc(
      "mcp-computer.mjs",
      [INIT, LIST, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "computer_info", arguments: {} } }],
      [1, 2, 3],
    );
    const tools = (res.find((m) => m.id === 2)?.result as { tools: { name: string }[] }).tools;
    const names = tools.map((t) => t.name);
    for (const n of [
      "computer_info",
      "computer_screenshot",
      "screenshot",
      "computer_click",
      "left_click",
      "computer_type",
      "type",
      "key",
      "computer_windows",
      "computer_snapshot",
      "computer_confirm",
    ]) {
      expect(names).toContain(n);
    }
    const call = res.find((m) => m.id === 3);
    expect(call?.error).toBeUndefined();
    const content = (call?.result as { content: { type: string; text: string }[] }).content;
    expect(content[0].type).toBe("text");
    expect(content[0].text.length).toBeGreaterThan(0);
    expect(content[0].text).toMatch(/requireConfirm|security/i);
  }, 15_000);

  it("VAS_COMPUTER_REQUIRE_CONFIRM 拦截可变操作，confirm 后放行语义", async () => {
    const res = await rpc(
      "mcp-computer.mjs",
      [
        INIT,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "computer_click", arguments: { x: 1, y: 1 } },
        },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "computer_confirm", arguments: { durationSec: 60 } },
        },
      ],
      [1, 2, 3],
      { VAS_COMPUTER_REQUIRE_CONFIRM: "1" },
    );
    const blocked = res.find((m) => m.id === 2)?.result as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(blocked?.isError).toBe(true);
    expect(blocked?.content?.[0]?.text).toMatch(/安全门禁|REQUIRE_CONFIRM|computer_confirm/);
    const confirmed = res.find((m) => m.id === 3)?.result as { content: { text: string }[] };
    expect(confirmed?.content?.[0]?.text).toMatch(/已放行/);
  }, 15_000);

  it("VAS_COMPUTER_DENY_TOOLS 拒绝指定工具", async () => {
    const res = await rpc(
      "mcp-computer.mjs",
      [
        INIT,
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "computer_type", arguments: { text: "x" } },
        },
      ],
      [1, 2],
      { VAS_COMPUTER_DENY_TOOLS: "computer_type,type" },
    );
    const denied = res.find((m) => m.id === 2)?.result as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(denied?.isError).toBe(true);
    expect(denied?.content?.[0]?.text).toMatch(/DENY_TOOLS|拒绝/);
  }, 15_000);
});

describe("mcp-computer-linux.mjs 包装入口", () => {
  it("脚本存在", () => {
    expect(fs.existsSync(path.join(ROOT, "resources", "mcp-computer-linux.mjs"))).toBe(true);
  });
});
