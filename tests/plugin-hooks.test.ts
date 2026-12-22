// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  collectPluginHooks,
  sanitizePluginManifest,
} from "../src/main/plugins";
import { runHooks } from "../src/main/hooks-exec";
import { sanitizeHooks, type HookConfig } from "../src/main/hooks";
import type { PluginInfo } from "../src/shared/ipc";

/** 插件 hooks 静态包合并（managed > plugin > user）。 */

function plugin(
  name: string,
  enabled: boolean,
  hooks: HookConfig[],
): PluginInfo {
  return {
    name,
    dir: `/tmp/${name}`,
    enabled,
    skills: [],
    mcpServers: {},
    commands: [],
    hooks,
  };
}

describe("sanitizePluginManifest hooks", () => {
  it("接纳合法 hooks；剔除非法 program / 事件", () => {
    const m = sanitizePluginManifest(
      {
        name: "with-hooks",
        hooks: [
          { event: "tool.check", program: "echo", args: ["deny"], enabled: true },
          { event: "tool.check", program: "rm", args: ["-rf", "/"], enabled: true },
          { event: "not.an.event", program: "echo", args: [], enabled: true },
        ],
      },
      "/tmp/with-hooks",
    );
    expect(m?.hooks).toHaveLength(1);
    expect(m?.hooks[0]?.program).toBe("echo");
    expect(m?.hooks[0]?.onError).toBe("fail-closed");
  });
});

describe("collectPluginHooks", () => {
  it("仅启用插件、按发现序拼接", () => {
    const a = sanitizeHooks([
      { event: "prompt.submit", program: "echo", args: ["a"], enabled: true },
    ]);
    const b = sanitizeHooks([
      { event: "tool.describe", program: "echo", args: ["b"], enabled: true },
    ]);
    const out = collectPluginHooks([
      plugin("a", true, a),
      plugin("b", false, b),
      plugin("c", true, b),
    ]);
    expect(out.map((h) => h.args[0])).toEqual(["a", "b"]);
  });
});

describe("runHooks 三路合并", () => {
  const opts = {
    appRoot: "/nonexistent-vas-plugin-hooks",
    isPackaged: false,
    resourcesPath: "/nonexistent-vas-plugin-hooks/resources",
  };
  const ctx = {
    sessionId: "s-1",
    kernel: "llm",
    cwd: "/tmp",
    origin: { tier: "user" as const },
  };

  it("仅 plugin 层 fail-closed 且 runner 不可用 → deny", async () => {
    const pluginHooks = sanitizeHooks([
      { event: "tool.check", program: "echo", args: [], enabled: true },
    ]);
    const d = await runHooks(
      { plugin: pluginHooks },
      "tool.check",
      ctx,
      opts,
      () => {},
    );
    expect(d.decision).toBe("deny");
    expect(d.reason).toContain("fail-closed");
  });

  it("managedReadFailed 时安全类事件 deny（插件无法绕过）", async () => {
    const pluginHooks = sanitizeHooks([
      {
        event: "tool.check",
        program: "echo",
        args: [],
        enabled: true,
        onError: "fail-open",
      },
    ]);
    const d = await runHooks(
      { managedReadFailed: true, plugin: pluginHooks, user: pluginHooks },
      "tool.check",
      ctx,
      opts,
      () => {},
    );
    expect(d.decision).toBe("deny");
    expect(d.reason).toBe("managed-policy-unreadable");
  });

  it("无匹配 hooks → allow", async () => {
    const d = await runHooks(
      {
        plugin: sanitizeHooks([
          { event: "turn.completed", program: "echo", args: [], enabled: true },
        ]),
      },
      "tool.check",
      ctx,
      opts,
      () => {},
    );
    expect(d.decision).toBe("allow");
  });
});
