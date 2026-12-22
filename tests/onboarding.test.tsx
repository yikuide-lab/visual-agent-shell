// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { cleanup } from "@testing-library/react";
import { useStore } from "../src/renderer/store";
import type { DesktopBridge } from "../src/shared/bridge";
import type { KernelAvailability } from "../src/shared/protocol";

/** 登录引导 / 文案清理（渲染端错误路径）。 */

function kernels(): KernelAvailability[] {
  return [
    {
      kernel: "kimi",
      label: "Kimi CLI",
      protocol: "acp",
      available: true,
      hint: undefined,
      loginHint: "在终端运行 `kimi` 按提示完成 Moonshot 账号登录后重试",
      defaultCommand: "kimi",
    },
  ];
}

function seed(bridge: Partial<DesktopBridge>): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    kernels: kernels(),
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    appNotices: [],
    creating: false,
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("createSession 错误路径（登录引导 / 文案清理）", () => {
  it("认证类错误附该内核的登录引导；剥掉 Error: 前缀", async () => {
    seed({
      sessionCreate: vi.fn(async () => {
        throw new Error("Error: kimi 需要登录认证（Moonshot 账号）");
      }),
    });
    await useStore.getState().createSession({ kernel: "kimi", cwd: "/tmp/p" });
    const notice = useStore.getState().appNotices.find((n) => n.message.includes("创建会话失败"));
    expect(notice).toBeDefined();
    expect(notice!.message).not.toMatch(/Error: /);
    expect(notice!.message).toContain("kimi 需要登录认证");
    expect(notice!.message).toContain("登录引导");
    expect(notice!.message).toContain("在终端运行 `kimi`");
  });

  it("非认证错误不带登录引导", async () => {
    seed({
      sessionCreate: vi.fn(async () => {
        throw new Error("内核进程异常退出（exit 1）");
      }),
    });
    await useStore.getState().createSession({ kernel: "kimi", cwd: "/tmp/p" });
    const notice = useStore.getState().appNotices.find((n) => n.message.includes("创建会话失败"));
    expect(notice!.message).toContain("内核进程异常退出");
    expect(notice!.message).not.toContain("登录引导");
  });

  it("内核无 loginHint 时认证错误也不硬造引导", async () => {
    useStore.setState({
      bridge: { ...({} as DesktopBridge), sessionCreate: vi.fn(async () => { throw new Error("需要登录"); }) } as DesktopBridge,
      connection: "ready",
      kernels: [{ kernel: "llm", label: "Mock", protocol: "builtin", available: true, defaultCommand: "node" }],
      sessions: {}, sessionOrder: [], activeSessionId: null, appNotices: [], creating: false,
    });
    await useStore.getState().createSession({ kernel: "llm", cwd: "/tmp/p" });
    const notice = useStore.getState().appNotices.find((n) => n.message.includes("创建会话失败"));
    expect(notice!.message).toContain("需要登录");
    expect(notice!.message).not.toContain("登录引导：undefined");
  });
});

describe("createSession 失效目录自愈（目录被移动/删除）", () => {
  function seedWithSettings(overrides: Partial<DesktopBridge>): void {
    seed(overrides);
    useStore.setState({
      settings: {
        recentProjects: [
          { path: "/nope", lastOpenedAt: 2 },
          { path: "/ok", lastOpenedAt: 1 },
        ],
        activeProjectPath: "/nope",
      } as unknown as import("../src/shared/settings").Settings,
    });
  }

  it("目录不存在：清出最近列表 + 清除指针，重选目录后用新目录自动重试创建", async () => {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
      const cur = useStore.getState().settings as unknown as Record<string, unknown>;
      const next = { ...cur, ...patch };
      if (patch.activeProjectPath === "") delete next.activeProjectPath;
      return next;
    });
    const sessionCreate = vi.fn(async (args: { cwd: string }) => {
      if (args.cwd === "/nope") throw new Error("目录不存在: /nope");
      return { sessionId: "s1", kernelSessionId: "k1" };
    });
    const pickFolder = vi.fn(async () => "/ok2");
    seedWithSettings({ settingsSet, sessionCreate, pickFolder });

    await useStore.getState().createSession({ kernel: "kimi", cwd: "/nope" });

    expect(sessionCreate).toHaveBeenCalledTimes(2);
    expect(sessionCreate.mock.calls[1][0].cwd).toBe("/ok2");
    // 失效目录清出最近列表；活动指针空串 = 显式清除
    expect(settingsSet).toHaveBeenCalledWith(
      expect.objectContaining({
        activeProjectPath: "",
        recentProjects: [{ path: "/ok", lastOpenedAt: 1 }],
      }),
    );
    expect(useStore.getState().sessions["s1"]?.meta.cwd).toBe("/ok2");
    expect(useStore.getState().activeSessionId).toBe("s1");
  });

  it("目录不存在且用户取消重选：告警且不创建会话", async () => {
    const settingsSet = vi.fn(async (patch: Record<string, unknown>) => ({
      ...(useStore.getState().settings as object),
      ...patch,
    }));
    const sessionCreate = vi.fn(async () => {
      throw new Error("目录不存在: /nope");
    });
    const pickFolder = vi.fn(async () => null);
    seedWithSettings({ settingsSet, sessionCreate, pickFolder });

    await useStore.getState().createSession({ kernel: "kimi", cwd: "/nope" });

    expect(sessionCreate).toHaveBeenCalledTimes(1);
    expect(useStore.getState().sessionOrder).toEqual([]);
    const notice = useStore.getState().appNotices.find((n) => n.message.includes("创建会话失败"));
    expect(notice).toBeDefined();
    expect(notice!.message).toContain("目录不存在");
    expect(notice!.level).toBe("warning");
  });
});
