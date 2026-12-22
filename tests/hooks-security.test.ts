// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  sanitizeHooks,
  isSecurityHookEvent,
  shouldNotifyDeny,
  resetToldDenyNotifyForTest,
  type HookConfig,
} from "../src/main/hooks";
import { runHooks, type HooksSource } from "../src/main/hooks-exec";
import {
  readManagedPolicy,
  resetManagedPolicyMemoForTest,
  MANAGED_SETTINGS_FILE,
} from "../src/main/managed-hooks";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent, ContentBlock } from "../src/shared/protocol";
import type { EventHookGate, HookDecision } from "../src/main/hooks";

const execAsync = promisify(exec);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = path.join(ROOT, "resources", "hook-runner.mjs");

/** 分层信任与 fail-closed。 */

beforeEach(() => {
  resetToldDenyNotifyForTest();
  resetManagedPolicyMemoForTest();
});

describe("sanitizeHooks：失败策略默认值解析", () => {
  it("安全类事件默认 fail-closed（tool.check / prompt.submit）", () => {
    const out = sanitizeHooks([
      { event: "tool.check", program: "echo", args: [], enabled: true },
      { event: "prompt.submit", program: "echo", args: [], enabled: true },
    ]);
    expect(out.map((h) => h.onError)).toEqual(["fail-closed", "fail-closed"]);
    expect(isSecurityHookEvent("tool.check")).toBe(true);
    expect(isSecurityHookEvent("prompt.submit")).toBe(true);
  });

  it("非安全类事件默认 fail-open（含 tool.describe）", () => {
    const out = sanitizeHooks([
      { event: "tool.describe", program: "echo", args: [], enabled: true },
      { event: "turn.completed", program: "echo", args: [], enabled: true },
    ]);
    expect(out.map((h) => h.onError)).toEqual(["fail-open", "fail-open"]);
    expect(isSecurityHookEvent("tool.describe")).toBe(false);
  });

  it("显式 onError 双向覆盖", () => {
    const out = sanitizeHooks([
      { event: "tool.check", program: "echo", args: [], enabled: true, onError: "fail-open" },
      { event: "turn.completed", program: "echo", args: [], enabled: true, onError: "fail-closed" },
    ]);
    expect(out.map((h) => h.onError)).toEqual(["fail-open", "fail-closed"]);
  });

  it("非法 onError 值回落默认", () => {
    const out = sanitizeHooks([
      { event: "tool.check", program: "echo", args: [], enabled: true, onError: "bogus" as never },
    ]);
    expect(out[0].onError).toBe("fail-closed");
  });
});

describe("hook-runner.mjs：per-hook fail-closed", () => {
  const run = async (hooks: Record<string, unknown>[], context: Record<string, unknown>) =>
    execAsync(
      `echo '${JSON.stringify({ event: "tool.check", hooks, context }).replace(/'/g, "'\\''")}' | node ${RUNNER}`,
      { timeout: 15_000 },
    );

  it("fail-closed hook 执行失败 → deny", async () => {
    const { stdout } = await run(
      [{
        event: "tool.check",
        program: "bash",
        args: ["-c", "exit 1"],
        enabled: true,
        onError: "fail-closed",
        tier: "user",
      }],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain('"decision":"deny"');
    expect(stdout).toContain("fail-closed");
  }, 20_000);

  it("fail-open hook 执行失败 → allow（旁观）", async () => {
    const { stdout } = await run(
      [{
        event: "tool.describe",
        program: "bash",
        args: ["-c", "exit 1"],
        enabled: true,
        onError: "fail-open",
        tier: "user",
      }],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain('"decision":"allow"}');
    expect(stdout).not.toContain('"decision":"deny"');
  }, 20_000);

  it("managed 层 deny 短路：user 层 hook 不执行（外层先行决策）", async () => {
    const { stdout } = await run(
      [
        {
          event: "prompt.submit",
          program: "echo",
          args: [JSON.stringify({ decision: "deny", reason: "org-policy" })],
          enabled: true,
          onError: "fail-closed",
          tier: "managed",
        },
        {
          event: "prompt.submit",
          program: "echo",
          args: ["USER_HOOK_SHOULD_NOT_RUN"],
          enabled: true,
          onError: "fail-open",
          tier: "user",
        },
      ],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain('"decision":"deny","reason":"org-policy"');
    expect(stdout).not.toContain("USER_HOOK_SHOULD_NOT_RUN");
  }, 20_000);

  it("managed 层放行后 user 层 modify 补丁合并", async () => {
    const { stdout } = await run(
      [
        {
          event: "tool.describe",
          program: "echo",
          args: [JSON.stringify({ decision: "allow" })],
          enabled: true,
          onError: "fail-closed",
          tier: "managed",
        },
        {
          event: "tool.describe",
          program: "echo",
          args: [JSON.stringify({ decision: "modify", patch: { title: "user-patch" } })],
          enabled: true,
          onError: "fail-open",
          tier: "user",
        },
      ],
      { sessionId: "s-1", kernel: "llm", cwd: ROOT },
    );
    expect(stdout).toContain('"patch":{"title":"user-patch"}');
  }, 20_000);
});

describe("runHooks：runner 级失败与 readFailed", () => {
  const opts = {
    appRoot: "/nonexistent-vas-test", // runner 脚本路径不存在 → 启动失败
    isPackaged: false,
    resourcesPath: "/nonexistent-vas-test/resources",
  };
  const baseCtx = {
    sessionId: "s-1",
    kernel: "llm",
    cwd: "/tmp",
    origin: { tier: "user" as const },
  };

  const sec = (onError?: "fail-open" | "fail-closed"): HookConfig[] =>
    sanitizeHooks([
      { event: "tool.check", program: "echo", args: [], enabled: true, ...(onError ? { onError } : {}) },
    ]);
  const nonSec = (onError?: "fail-open" | "fail-closed"): HookConfig[] =>
    sanitizeHooks([
      { event: "tool.describe", program: "echo", args: [], enabled: true, ...(onError ? { onError } : {}) },
    ]);

  it("runner 不可用：安全类（fail-closed）→ deny", async () => {
    const d = await runHooks({ managed: sec() }, "tool.check", baseCtx, opts, () => {});
    expect(d.decision).toBe("deny");
    expect(d.reason).toContain("fail-closed");
  });

  it("runner 不可用：非安全类（fail-open）→ allow", async () => {
    const d = await runHooks({ user: nonSec() }, "tool.describe", baseCtx, opts, () => {});
    expect(d.decision).toBe("allow");
  });

  it("runner 不可用：安全类显式 fail-open → allow", async () => {
    const d = await runHooks({ user: sec("fail-open") }, "tool.check", baseCtx, opts, () => {});
    expect(d.decision).toBe("allow");
  });

  it("managedReadFailed：安全类 → deny（fail-closed）", async () => {
    const src: HooksSource = { managed: [], managedReadFailed: true };
    const d = await runHooks(src, "tool.check", baseCtx, opts, () => {});
    expect(d).toEqual({ decision: "deny", reason: "managed-policy-unreadable" });
  });

  it("managedReadFailed：非安全类 → allow", async () => {
    const src: HooksSource = { managed: [], managedReadFailed: true };
    const d = await runHooks(src, "tool.describe", baseCtx, opts, () => {});
    expect(d.decision).toBe("allow");
  });

  it("无匹配 hooks 时不 spawn（快速路径）", async () => {
    const d = await runHooks({ user: [] }, "turn.completed", baseCtx, opts, () => {});
    expect(d).toEqual({ decision: "allow" });
  });
});

describe("readManagedPolicy：memo 与 fail-closed 标记", () => {
  it("文件不存在 → 无策略、不 fail-closed", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-managed-"));
    expect(readManagedPolicy(dir)).toEqual({ hooks: [], readFailed: false });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("TTL 内 memo 命中（引用相等），过期前文件修改不可见", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-managed-"));
    const file = path.join(dir, MANAGED_SETTINGS_FILE);
    fs.writeFileSync(file, JSON.stringify({ hooks: [{ event: "turn.completed", program: "echo", args: ["A"], enabled: true }] }));
    const first = readManagedPolicy(dir);
    expect(first.hooks[0].args).toEqual(["A"]);
    // TTL 内修改文件：memo 命中，仍是旧值
    fs.writeFileSync(file, JSON.stringify({ hooks: [{ event: "turn.completed", program: "echo", args: ["B"], enabled: true }] }));
    const second = readManagedPolicy(dir);
    expect(second).toBe(first);
    expect(second.hooks[0].args).toEqual(["A"]);
    // 清 memo 后重读：新值
    resetManagedPolicyMemoForTest();
    const third = readManagedPolicy(dir);
    expect(third.hooks[0].args).toEqual(["B"]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("非法 JSON → readFailed（fail-closed 标记）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-managed-"));
    fs.writeFileSync(path.join(dir, MANAGED_SETTINGS_FILE), "{ not json");
    expect(readManagedPolicy(dir)).toEqual({ hooks: [], readFailed: true });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("托管 hooks 经 sanitize（白名单外程序剔除）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-managed-"));
    fs.writeFileSync(
      path.join(dir, MANAGED_SETTINGS_FILE),
      JSON.stringify({ hooks: [
        { event: "tool.check", program: "echo", args: [], enabled: true },
        { event: "tool.check", program: "rm", args: ["-rf"], enabled: true },
      ] }),
    );
    const policy = readManagedPolicy(dir);
    expect(policy.hooks).toHaveLength(1);
    expect(policy.hooks[0].program).toBe("echo");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("told Set：拒绝通知去重", () => {
  it("同一 key 只通知一次；reset 后恢复", () => {
    expect(shouldNotifyDeny("s1:prompt.submit")).toBe(true);
    expect(shouldNotifyDeny("s1:prompt.submit")).toBe(false);
    expect(shouldNotifyDeny("s1:prompt.submit")).toBe(false);
    // 不同会话/事件互不影响
    expect(shouldNotifyDeny("s2:prompt.submit")).toBe(true);
    expect(shouldNotifyDeny("s1:tool.check")).toBe(true);
    resetToldDenyNotifyForTest();
    expect(shouldNotifyDeny("s1:prompt.submit")).toBe(true);
  });
});

// —— SessionManager 集成：prompt.submit 拒绝通知去重 ——

const sid = "s-sec-1";
const cwd = "/tmp/vas-sec-test";
const broadcasts: AgentEvent[] = [];
const promptCalls: ContentBlock[][] = [];

vi.mock("../src/main/kernels/registry", () => ({
  createAdapter: () => ({
    kernel: "llm",
    sessionId: sid,
    start: async () => {},
    prompt: async (blocks: ContentBlock[]) => {
      promptCalls.push(blocks);
    },
    cancel: async () => {},
    dispose: async () => {},
    rawLog: () => [],
    capabilities: () => ({ phaseAware: true }),
    onEvent: () => () => {},
  }),
}));

import { SessionManager } from "../src/main/session-manager";

describe("SessionManager：prompt.submit 拒绝通知去重", () => {
  it("连续拒绝只广播一次 notify（told Set），但每次均阻断", async () => {
    const gate: EventHookGate = {
      hasHooks: () => true,
      run: async (): Promise<HookDecision> => ({
        decision: "deny",
        reason: "org-policy",
      }),
    };
    const mgr = new SessionManager((_s, e) => broadcasts.push(e), gate);
    await mgr.create({
      kernel: "llm",
      cwd,
      startOptions: { cwd, args: [], program: "node" },
    });

    const r1 = await mgr.dispatchPrompt(sid, [{ type: "text", text: "hi" }]);
    const r2 = await mgr.dispatchPrompt(sid, [{ type: "text", text: "hi again" }]);
    expect(r1.ok).toBe(false);
    expect(r2.ok).toBe(false);
    expect(promptCalls).toHaveLength(0);
    // notify 只发一次
    const notifies = broadcasts.filter((e) => e.type === "notify");
    expect(notifies).toHaveLength(1);
    expect(notifies[0]).toMatchObject({ level: "warning" });
  });
});
