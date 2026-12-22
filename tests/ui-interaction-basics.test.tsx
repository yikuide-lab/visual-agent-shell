// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { formatShortcut, formatShortcutsInText, isMacPlatform } from "../src/renderer/shortcuts";
import { permissionOptionButtonClass, permissionOptionLabel } from "../src/renderer/permission-labels";
import { kernelDisplayName } from "../src/shared/kernels";
import { applyEvent, useStore, type SessionState } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST as DEFAULT_SETTINGS } from "./helpers";
import { createDefaultMorph } from "../src/shared/shell-morph";
import { Composer } from "../src/renderer/components/Composer";
import { ChatView } from "../src/renderer/components/ChatView";
import { StatusBar } from "../src/renderer/components/StatusBar";
import { NavRail } from "../src/renderer/components/NavRail";
import { CommandPalette } from "../src/renderer/components/CommandPalette";

function makeSession(overrides: Partial<SessionState> = {}): SessionState {
  return {
    meta: {
      sessionId: "s-v2",
      kernel: "llm",
      cwd: "/tmp/demo-project",
      title: "Demo task",
      createdAt: 1,
      lastActiveAt: 1,
      running: true,
    },
    items: [],
    tools: {},
    toolOrder: [],
    plan: [],
    models: [],
    modes: [],
    busy: false,
    turnActive: false,
    permissions: [],
    autoAllowed: [],
    notices: [],
    closed: false,
    workflow: { runs: {}, runOrder: [], gates: [] },
    checkpoints: [],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe("跨平台快捷键格式化", () => {
  it("按 darwin / linux / win32 格式化修饰键", () => {
    expect(isMacPlatform("MacIntel")).toBe(true);
    expect(isMacPlatform("Linux x86_64")).toBe(false);
    expect(isMacPlatform("Win32")).toBe(false);

    expect(formatShortcut("mod+N", "MacIntel")).toBe("⌘N");
    expect(formatShortcut("mod+,", "MacIntel")).toBe("⌘,");
    expect(formatShortcut("mod+Enter", "MacIntel")).toBe("⌘↩");

    expect(formatShortcut("mod+N", "Linux x86_64")).toBe("Ctrl+N");
    expect(formatShortcut("mod+,", "Win32")).toBe("Ctrl+,");
    expect(formatShortcut("mod+Enter", "Linux x86_64")).toBe("Ctrl+Enter");
    expect(formatShortcut("mod+Shift+P", "Win32")).toBe("Ctrl+Shift+P");
  });

  it("formatShortcutsInText 仅在非 macOS 替换 ⌘", () => {
    expect(formatShortcutsInText("保存（⌘S）", "MacIntel")).toBe("保存（⌘S）");
    expect(formatShortcutsInText("保存（⌘S）", "Linux x86_64")).toBe("保存（Ctrl+S）");
    expect(formatShortcutsInText("新建会话 (⌘N)", "Win32")).toBe("新建会话 (Ctrl+N)");
  });
});

describe("内核友好显示名", () => {
  it("不暴露 llm / custom: 前缀，优先使用注册 label", () => {
    expect(kernelDisplayName("llm")).toBe("直连模型");
    expect(kernelDisplayName("custom:shot-mock")).toBe("shot-mock");
    expect(kernelDisplayName("custom:shot-mock", [{ kernel: "custom:shot-mock", label: "Shot Mock" }])).toBe(
      "Shot Mock",
    );
    expect(kernelDisplayName("workflow")).toBe("Workflow（VAS 引擎）");
  });
});

describe("权限选项按 kind 映射 i18n 且拒绝为次要样式", () => {
  it("映射四类标准 kind 并保留未知回退", () => {
    const t = (s: string) => s;
    expect(permissionOptionLabel({ kind: "allow_once", name: "允许本次修改" }, t)).toBe("允许本次");
    expect(permissionOptionLabel({ kind: "allow_always", name: "本次会话内允许" }, t)).toBe("本会话允许");
    expect(permissionOptionLabel({ kind: "reject_once", name: "拒绝" }, t)).toBe("拒绝");
    expect(permissionOptionLabel({ kind: "reject_always", name: "总是拒绝" }, t)).toBe("总是拒绝");

    expect(permissionOptionButtonClass("allow_once", "btn-sm")).toContain("btn-primary");
    expect(permissionOptionButtonClass("reject_once", "btn-sm")).toContain("btn-ghost");
    expect(permissionOptionButtonClass("reject_once", "btn-sm")).not.toContain("btn-danger");
  });
});

describe("结构化 no_route 错误码与可操作错误卡", () => {
  it("applyEvent 保留 code 并按 code 去重；ChatView 渲染可操作按钮", () => {
    let s = makeSession({
      items: [{ kind: "user", text: "hello", ts: 1 }],
    });
    s = applyEvent(s, {
      type: "notify",
      level: "warning",
      code: "no_route",
      message: "直连模型：未找到可用套餐路由。",
    });
    s = applyEvent(s, {
      type: "notify",
      level: "error",
      code: "no_route",
      message: "无可用 LLM 路由：请配置「模型与套餐」后重试，或切换到其它内核。",
    });
    expect(s.notices).toHaveLength(1);
    expect(s.notices[0].code).toBe("no_route");

    const openSettingsSection = vi.fn();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, ui: { ...DEFAULT_SETTINGS.ui, language: "en" } },
      sessions: { [s.meta.sessionId]: s },
      sessionOrder: [s.meta.sessionId],
      activeSessionId: s.meta.sessionId,
      openSettingsSection,
    });

    render(<ChatView session={s} />);
    expect(screen.getByTestId("notice-no-route")).toBeTruthy();
    expect(screen.getByTestId("notice-action-models").textContent).toBe("Configure models");
    expect(screen.getByTestId("notice-action-switch-kernel").textContent).toBe("Switch agent");
    expect(screen.getByTestId("notice-action-retry").textContent).toBe("Retry");

    fireEvent.click(screen.getByTestId("notice-action-models"));
    expect(openSettingsSection).toHaveBeenCalledWith("providers");
  });
});

describe("英文界面无中文泄漏门禁", () => {
  it("StatusBar 不渲染返回聊天导航按钮，且工作流模式不重复显示", () => {
    const s = makeSession({
      meta: {
        sessionId: "s-wf",
        kernel: "workflow",
        cwd: "/tmp/demo",
        title: "WF",
        createdAt: 1,
        lastActiveAt: 1,
        running: true,
      },
      modes: [{ id: "workflow", name: "工作流" }],
      currentMode: "workflow",
    });
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, ui: { ...DEFAULT_SETTINGS.ui, language: "en" } },
      kernels: [{ kernel: "workflow", label: "Workflow（VAS 引擎）", protocol: "workflow-acp", available: true }],
      workflowOpen: true,
      sessionMorph: { "s-wf": { ...createDefaultMorph("s-wf"), focus: "library" } },
    });

    const { container } = render(<StatusBar session={s} />);
    expect(screen.queryByTestId("statusbar-morph")).toBeNull();
    expect(screen.queryByTestId("morph-return-chat")).toBeNull();
    // 英文模式下 StatusBar 不应包含中文字符
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it("英文模式下 NavRail / CommandPalette / Composer 授权条无中文字符泄漏", () => {
    const s = makeSession({
      permissions: [
        {
          id: "p1",
          sessionId: "s-v2",
          title: "Edit src/demo.ts",
          options: [
            { optionId: "o1", name: "允许本次修改", kind: "allow_once" },
            { optionId: "o2", name: "本次会话内允许", kind: "allow_always" },
            { optionId: "o3", name: "拒绝", kind: "reject_once" },
          ],
        },
      ],
    });
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, ui: { ...DEFAULT_SETTINGS.ui, language: "en" } },
      sessions: { [s.meta.sessionId]: s },
      sessionOrder: [s.meta.sessionId],
      activeSessionId: s.meta.sessionId,
      permissionModes: { [s.meta.sessionId]: "default" },
      kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true }],
      gitByCwd: {},
    });

    const { container } = render(
      <div>
        <NavRail />
        <Composer session={s} />
        <CommandPalette onClose={() => {}} onOpenHelp={() => {}} />
      </div>,
    );

    const permBar = screen.getByTestId("composer-permission-bar");
    expect(permBar.textContent).toContain("Allow once");
    expect(permBar.textContent).toContain("Allow for session");
    expect(permBar.textContent).toContain("Reject");
    expect(container.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  });
});
