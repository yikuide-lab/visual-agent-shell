// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  sanitizeHooks,
  matchesHookEvent,
  hookConfigured,
  type HookConfig,
} from "../src/main/hooks";
import { parseHookResult, HOOK_DECISION_SENTINEL } from "../src/main/hooks-exec";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execAsync = promisify(exec);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = path.join(ROOT, "resources", "hook-runner.mjs");

/** 事件面细化 + hooks 决策语义。 */

describe("sanitizeHooks（新事件面）", () => {
  it("接受 tool.check / tool.describe / prompt.submit / turn.step", () => {
    const out = sanitizeHooks([
      { event: "tool.check", program: "echo", args: [], enabled: true },
      { event: "tool.describe", program: "echo", args: [], enabled: true },
      { event: "prompt.submit", program: "echo", args: [], enabled: true },
      { event: "turn.step", program: "echo", args: [], enabled: true },
      { event: "tool.*", program: "echo", args: [], enabled: true }, // glob 配置项本身非法事件名，剔除
    ]);
    expect(out.map((h) => h.event)).toEqual([
      "tool.check", "tool.describe", "prompt.submit", "turn.step",
    ]);
  });
});

describe("matchesHookEvent（glob 匹配）", () => {
  it("字面量精确匹配；* 匹配单段不跨 .", () => {
    expect(matchesHookEvent("tool.started", "tool.started")).toBe(true);
    expect(matchesHookEvent("tool.*", "tool.started")).toBe(true);
    expect(matchesHookEvent("tool.*", "tool.check")).toBe(true);
    expect(matchesHookEvent("tool.*", "tool")).toBe(false); // 段数不同
    expect(matchesHookEvent("tool.*", "permission.requested")).toBe(false);
    expect(matchesHookEvent("*.started", "turn.started")).toBe(true);
    expect(matchesHookEvent("*.started", "turn.completed")).toBe(false);
    expect(matchesHookEvent("*", "turn.started")).toBe(false); // * 不跨 .
  });
});

describe("hookConfigured（含 glob 与内核过滤）", () => {
  const hooks: HookConfig[] = [
    { event: "tool.*", program: "echo", args: [], enabled: true },
    { event: "prompt.submit", program: "echo", args: [], enabled: true, kernelFilter: "llm" },
    { event: "turn.completed", program: "echo", args: [], enabled: false },
  ];
  it("glob 命中各 tool.* 子事件", () => {
    expect(hookConfigured(hooks, "tool.check", "llm")).toBe(true);
    expect(hookConfigured(hooks, "tool.describe", "claude")).toBe(true);
    expect(hookConfigured(hooks, "turn.started", "llm")).toBe(false);
  });
  it("kernelFilter 不匹配时不命中", () => {
    expect(hookConfigured(hooks, "prompt.submit", "pi")).toBe(false);
    expect(hookConfigured(hooks, "prompt.submit", "llm")).toBe(true);
  });
  it("禁用的 hooks 不计入", () => {
    expect(hookConfigured(hooks, "turn.completed", "llm")).toBe(false);
  });
});

describe("parseHookResult（哨兵决策解析）", () => {
  it("无哨兵 = allow", () => {
    expect(parseHookResult("hello\nworld")).toEqual({ decision: "allow" });
  });
  it("解析 deny / allow+patch，取最后一条哨兵", () => {
    const out =
      `prog output\n${HOOK_DECISION_SENTINEL}${JSON.stringify({ decision: "allow" })}\n` +
      `${HOOK_DECISION_SENTINEL}${JSON.stringify({ decision: "deny", reason: "policy" })}\n`;
    expect(parseHookResult(out)).toEqual({ decision: "deny", reason: "policy" });
  });
  it("allow 带 patch", () => {
    const out = `${HOOK_DECISION_SENTINEL}${JSON.stringify({ decision: "allow", patch: { title: "x" } })}`;
    expect(parseHookResult(out)).toEqual({ decision: "allow", patch: { title: "x" } });
  });
  it("哨兵行损坏保持 allow", () => {
    expect(parseHookResult(`${HOOK_DECISION_SENTINEL}not-json`)).toEqual({ decision: "allow" });
  });
});

describe("hook-runner.mjs 决策协议（端到端）", () => {
  const run = async (hooks: unknown[], context: Record<string, unknown>) =>
    execAsync(
      `echo '${JSON.stringify({ hooks, context }).replace(/'/g, "'\\''")}' | node ${RUNNER}`,
      { timeout: 15_000 },
    );

  it("非 JSON 输出 = 旁观 allow（兼容存量 hooks）", async () => {
    const { stdout } = await run(
      [{ event: "turn.completed", program: "echo", args: ["HOOK_FIRED"], enabled: true }],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain("HOOK_FIRED");
    expect(stdout).toContain(`${HOOK_DECISION_SENTINEL}{"decision":"allow"}`);
  }, 20_000);

  it("JSON deny 决策 → 聚合 deny（含理由）", async () => {
    const { stdout } = await run(
      [{
        event: "tool.check",
        program: "echo",
        args: [JSON.stringify({ decision: "deny", reason: "secret-tool" })],
        enabled: true,
      }],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain(`${HOOK_DECISION_SENTINEL}{"decision":"deny","reason":"secret-tool"}`);
  }, 20_000);

  it("JSON modify 决策 → 聚合 patch 浅合并", async () => {
    const { stdout } = await run(
      [{
        event: "tool.describe",
        program: "echo",
        args: [JSON.stringify({ decision: "modify", patch: { title: "[已脱敏]" } })],
        enabled: true,
      }],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain(
      `${HOOK_DECISION_SENTINEL}{"decision":"allow","patch":{"title":"[已脱敏]"}}`,
    );
  }, 20_000);

  it("首个 deny 短路：后续 hooks 不执行", async () => {
    const { stdout } = await run(
      [
        {
          event: "prompt.submit",
          program: "echo",
          args: [JSON.stringify({ decision: "deny", reason: "first" })],
          enabled: true,
        },
        { event: "prompt.submit", program: "echo", args: ["SHOULD_NOT_RUN"], enabled: true },
      ],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain('"decision":"deny","reason":"first"');
    expect(stdout).not.toContain("SHOULD_NOT_RUN");
  }, 20_000);

  it("非法 decision 值 = 旁观 allow", async () => {
    const { stdout } = await run(
      [{
        event: "turn.completed",
        program: "echo",
        args: [JSON.stringify({ decision: "bogus" })],
        enabled: true,
      }],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain(`${HOOK_DECISION_SENTINEL}{"decision":"allow"}`);
  }, 20_000);

  it("白名单外程序被跳过且不影响聚合决策", async () => {
    const { stdout, stderr } = await run(
      [
        { event: "turn.completed", program: "rm", args: ["-rf", "/"], enabled: true },
        { event: "turn.completed", program: "echo", args: ["ok"], enabled: true },
      ],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stderr).toContain("白名单外");
    expect(stdout).toContain("ok");
    expect(stdout).toContain(`${HOOK_DECISION_SENTINEL}{"decision":"allow"}`);
  }, 20_000);
});
