import { describe, expect, it, vi } from "vitest";
import { applyEvent, emptySession, useStore } from "../src/renderer/store";
import { buildTimeline } from "../src/renderer/timeline";
import type { DesktopBridge } from "../src/shared/bridge";
import type { SessionSnapshot } from "../src/shared/protocol";

/** 评审回归测试：store 时序（幽灵会话 / config 合并 / turnActive）。 */

function bridgeWithSessionCreate(sessionId: string, delayMs = 0): DesktopBridge {
  return {
    ...({} as DesktopBridge),
    sessionCreate: vi.fn(async () => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      return { sessionId };
    }),
    sessionClose: vi.fn(async () => ({ ok: true as const })),
    sessionArchive: vi.fn(async () => ({ ok: true as const })),
    sessionArchives: vi.fn(async () => ({ archives: [] })),
    sessionArchiveDelete: vi.fn(async () => ({ ok: true as const })),
  };
}

describe("store 时序回归（评审发现）", () => {
  it("closeSession 后迟到的 session.closed 事件不产生幽灵会话", async () => {
    useStore.setState({
      bridge: bridgeWithSessionCreate("s1"),
      connection: "ready",
      settings: { defaultKernel: "llm", kernels: {}, customKernels: [], recentProjects: [], ui: { showThoughts: true, autoExpandTools: false }, mcpServers: {}, skills: { disabled: [], extraRoots: [] }, plugins: { enabled: {}, sources: [] }, awf: { baseUrl: "https://awf.seedwill.com" } },
    });
    await useStore.getState().createSession({ kernel: "llm", cwd: "/tmp/p" });
    expect(useStore.getState().activeSessionId).toBe("s1");

    // 本地移除会话（closeSession 的乐观删除）
    useStore.getState().setActive(null);
    await useStore.getState().closeSession("s1");
    expect(useStore.getState().activeSessionId).toBeNull();

    // 主进程广播的 session.closed 迟到
    useStore.getState().handleEvent("s1", { type: "session.closed" });
    expect(useStore.getState().sessions["s1"]).toBeUndefined();
    expect(useStore.getState().activeSessionId).toBeNull();
  });

  it("createSession 期间先到的 session.config 不被整体覆盖", async () => {
    // 模拟：sessionCreate 尚未 resolve，适配器已 emit session.config
    useStore.setState({
      bridge: bridgeWithSessionCreate("s2", 30),
      connection: "ready",
      settings: { defaultKernel: "llm", kernels: {}, customKernels: [], recentProjects: [], ui: { showThoughts: true, autoExpandTools: false }, mcpServers: {}, skills: { disabled: [], extraRoots: [] }, plugins: { enabled: {}, sources: [] }, awf: { baseUrl: "https://awf.seedwill.com" } },
    });
    const pending = useStore.getState().createSession({ kernel: "llm", cwd: "/tmp/p" });
    // 事件在 invoke 返回前到达
    useStore
      .getState()
      .handleEvent("s2", { type: "session.config", models: [{ id: "m1", name: "Model 1" }], currentModel: "m1" });
    await pending;
    const s = useStore.getState().sessions["s2"];
    expect(s.models).toEqual([{ id: "m1", name: "Model 1" }]);
    expect(s.currentModel).toBe("m1");
    expect(s.meta.cwd).toBe("/tmp/p");
  });

  it("turn 外的迟到 chunk 被丢弃，不残留流式条目", () => {
    let s = emptySession("x");
    s = applyEvent(s, { type: "turn.started" });
    s = applyEvent(s, { type: "assistant.chunk", text: "正文" });
    s = applyEvent(s, { type: "turn.completed", stopReason: "end_turn" });
    const after = applyEvent(s, { type: "assistant.chunk", text: "迟到的尾巴" });
    expect(after.items).toEqual(s.items);
    expect(after.items.some((i) => i.streaming)).toBe(false);
  });

  it("session.closed 后 status busy 不再置位", () => {
    let s = emptySession("x");
    s = applyEvent(s, { type: "session.closed" });
    const after = applyEvent(s, { type: "status", busy: true });
    expect(after.busy).toBe(false);
  });

  it("session.started 为骨架会话补全标题、cwd 与内核", () => {
    const s = emptySession("x");
    expect(s.meta.kernel).toBe("llm"); // 骨架占位
    const after = applyEvent(s, {
      type: "session.started",
      sessionId: "x",
      kernel: "pi",
      cwd: "/home/u/proj",
    });
    expect(after.meta.title).toContain("proj");
    expect(after.meta.cwd).toBe("/home/u/proj");
    expect(after.meta.kernel).toBe("pi");
  });

  it("closeSession 关闭失败时回滚乐观删除", async () => {
    useStore.setState({
      bridge: {
        ...({} as DesktopBridge),
        sessionCreate: vi.fn(async () => ({ sessionId: "s9" })),
        sessionClose: vi.fn(async () => {
          throw new Error("boom");
        }),
        sessionArchive: vi.fn(async () => ({ ok: true as const })),
        sessionArchives: vi.fn(async () => ({ archives: [] })),
      } as DesktopBridge,
      connection: "ready",
      settings: { defaultKernel: "llm", kernels: {}, customKernels: [], recentProjects: [], ui: { showThoughts: true, autoExpandTools: false }, mcpServers: {}, skills: { disabled: [], extraRoots: [] }, plugins: { enabled: {}, sources: [] }, awf: { baseUrl: "https://awf.seedwill.com" } },
      appNotices: [],
    });
    await useStore.getState().createSession({ kernel: "llm", cwd: "/tmp/p" });
    expect(useStore.getState().sessions["s9"]).toBeDefined();
    await useStore.getState().closeSession("s9");
    // 回滚：会话仍在 UI 中，且有警告通知
    expect(useStore.getState().sessions["s9"]).toBeDefined();
    expect(useStore.getState().appNotices.some((n) => n.message.includes("关闭会话失败"))).toBe(true);
  });
});

describe("buildTimeline 交错排序", () => {
  it("工具卡片按 startedAt 插入到消息之间", () => {
    const session = emptySession("x");
    const item = (text: string, ts: number) => ({ kind: "assistant" as const, text, ts });
    const s: SessionSnapshot = {
      ...session,
      items: [item("one", 1000), item("two", 3000)],
      tools: {
        t1: { id: "t1", title: "early", kind: "read", status: "completed", startedAt: 900, updatedAt: 900 },
        t2: { id: "t2", title: "between", kind: "edit", status: "completed", startedAt: 2000, updatedAt: 2000 },
      },
      toolOrder: ["t1", "t2"],
    };
    const line = buildTimeline(s, true);
    expect(line.map((e) => e.type)).toEqual(["tool", "item", "tool", "item"]);
  });

  it("showThoughts=false 时过滤思考且保持顺序稳定", () => {
    const session = emptySession("x");
    const s = {
      ...session,
      items: [
        { kind: "thought" as const, text: "t", ts: 1000 },
        { kind: "assistant" as const, text: "a", ts: 2000 },
      ],
      tools: {},
      toolOrder: [],
    };
    expect(buildTimeline(s, false).map((e) => (e.type === "item" ? e.item.kind : e.type))).toEqual(["assistant"]);
  });
});

describe("sendText 错误契约", () => {
  it("sessionPrompt 返回 ok:false 时 sendText 返回 false", async () => {
    useStore.setState({
      bridge: {
        ...( {} as DesktopBridge),
        sessionPrompt: vi.fn(async () => ({ ok: false, error: "会话不存在或已关闭" })),
        appInfo: async () => ({ version: "t", platform: "linux", homeDir: "/" }),
        settingsGet: async () => ({ defaultKernel: "llm", kernels: {}, customKernels: [], recentProjects: [], ui: { showThoughts: true, autoExpandTools: false }, mcpServers: {}, skills: { disabled: [], extraRoots: [] }, plugins: { enabled: {}, sources: [] }, awf: { baseUrl: "https://awf.seedwill.com" } }),
        kernelList: async () => [],
      } as DesktopBridge,
      connection: "ready",
      activeSessionId: "gone",
      appNotices: [],
    });
    const ok = await useStore.getState().sendText("hi");
    expect(ok).toBe(false);
    expect(useStore.getState().appNotices.some((n) => n.message.includes("会话不存在"))).toBe(true);
  });
});
