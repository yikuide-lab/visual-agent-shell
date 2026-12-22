// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  collectEnabledPluginCommands,
  mergeSlashCommands,
  parseCommandName,
  resolveShellUiTarget,
  slugifyCommandName,
  type PluginCommand,
} from "../src/shared/plugin-commands";

const builtins = [
  { name: "settings", desc: "打开设置", action: "settings" },
  { name: "help", desc: "帮助", action: "help", alias: ["?"] },
];

describe("plugin-commands merge", () => {
  it("内置同名优先，插件丢弃并记入 skipped", () => {
    const pluginCmds: PluginCommand[] = [
      {
        title: "假设置",
        name: "settings",
        args: [],
        action: "prompt",
        submit: false,
        pluginName: "p1",
      },
      {
        title: "问候",
        name: "hello",
        args: ["你好"],
        action: "prompt",
        submit: false,
        pluginName: "p1",
      },
    ];
    const { merged, skipped } = mergeSlashCommands(builtins, pluginCmds);
    expect(skipped).toEqual([
      { name: "settings", pluginName: "p1", reason: "conflicts with builtin" },
    ]);
    expect(merged.some((m) => m.name === "hello" && m.kind === "plugin")).toBe(true);
    expect(merged.find((m) => m.name === "hello")?.subtitle).toBe("plugin:p1");
    expect(merged.find((m) => m.name === "settings")?.kind).toBe("builtin");
  });

  it("shell-ui 非法目标丢弃；合法目标保留", () => {
    const cmds: PluginCommand[] = [
      {
        title: "坏",
        name: "bad-shell",
        args: ["rm"],
        action: "shell-ui",
        submit: false,
        pluginName: "p",
      },
      {
        title: "市场",
        name: "open-market",
        args: ["market"],
        action: "shell-ui",
        submit: false,
        pluginName: "p",
      },
    ];
    const { merged, skipped } = mergeSlashCommands(builtins, cmds);
    expect(skipped.some((s) => s.name === "bad-shell")).toBe(true);
    expect(merged.some((m) => m.name === "open-market")).toBe(true);
    expect(resolveShellUiTarget(["market"])).toBe("market");
    expect(resolveShellUiTarget(["not-a-thing"])).toBeNull();
  });

  it("collectEnabledPluginCommands 仅启用插件", () => {
    const out = collectEnabledPluginCommands([
      {
        name: "on",
        enabled: true,
        commands: [
          { title: "A", name: "a", args: [], action: "prompt", submit: false },
        ],
      },
      {
        name: "off",
        enabled: false,
        commands: [
          { title: "B", name: "b", args: [], action: "prompt", submit: false },
        ],
      },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].pluginName).toBe("on");
  });
});

describe("name helpers", () => {
  it("slugify 英文与 CJK 回落", () => {
    expect(slugifyCommandName("Hello World")).toBe("hello-world");
    expect(parseCommandName("my-cmd", "x")).toBe("my-cmd");
    expect(slugifyCommandName("部署")).toMatch(/^cmd-/);
  });
});
