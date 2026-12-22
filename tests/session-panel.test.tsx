// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { SessionPanel } from "../src/renderer/components/SessionPanel";
import {
  useStore,
  emptySession,
  sessionCapList,
  effectiveSessionCaps,
  toggledSessionCap,
  sessionCapsSnapshot,
  capsNeedRestart,
} from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { filterMcpByAllow } from "../src/main/mcp";
import { buildStartArgs } from "../src/main/kernels/registry";
import { sanitizeSettingsPatch } from "../src/main/settings";
import type { DesktopBridge } from "../src/shared/bridge";
import type { McpServer, Settings } from "../src/shared/settings";

/** 会话能力面板：Context 摘要 / MCP / Skills 三 tab + 会话级白名单。 */

const MCP_A: McpServer = { type: "stdio", enabled: true, command: "npx", args: ["-y", "a"] };
const MCP_B: McpServer = { type: "remote", enabled: true, url: "https://example.com/b" };
/** 全局禁用项：会话级勾选只能在全局启用之上裁剪，故其开关置灰 */
const MCP_OFF: McpServer = { type: "remote", enabled: false, url: "https://old.example.com" };

function seed(bridge: Partial<DesktopBridge> = {}, settings?: Partial<Settings>): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      mcpServers: { alpha: MCP_A, beta: MCP_B, legacy: MCP_OFF },
      ...settings,
    },
    kernels: [],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    creating: false,
    appNotices: [],
    noticeLog: [],
    settingsOpen: false,
    marketOpen: false,
    windowMaximized: false,
    sessionPanelOpen: false,
    sessionPanelTab: "context",
    capsApplied: {},
    skillItems: [],
  });
}

function seedSession(over: Partial<ReturnType<typeof emptySession>> = {}): void {
  const s = emptySession("s1");
  s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/proj", title: "会话" };
  useStore.setState({
    sessions: { s1: { ...s, ...over } },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("会话级白名单纯函数", () => {
  const available = ["alpha", "beta", "gamma"];

  it("缺省=跟随全局：生效名单等于全局可用全集", () => {
    expect(sessionCapList(DEFAULT_SETTINGS_FOR_TEST, "s1", "mcp")).toBeUndefined();
    expect(effectiveSessionCaps(DEFAULT_SETTINGS_FOR_TEST, "s1", "mcp", available)).toEqual(available);
  });

  it("空数组=本会话全禁；非空=仅这些（与全局取交集）", () => {
    const s: Settings = { ...DEFAULT_SETTINGS_FOR_TEST, sessionCaps: { s1: { mcp: [] } } };
    expect(effectiveSessionCaps(s, "s1", "mcp", available)).toEqual([]);
    const s2: Settings = { ...DEFAULT_SETTINGS_FOR_TEST, sessionCaps: { s1: { mcp: ["beta", "已删除"] } } };
    expect(effectiveSessionCaps(s2, "s1", "mcp", available)).toEqual(["beta"]);
  });

  it("勾选翻转：首次勾选从跟随全局物化，取消后再勾恢复", () => {
    // 点掉 beta：从全集物化为显式名单（去掉 beta）
    const off = toggledSessionCap(DEFAULT_SETTINGS_FOR_TEST, "s1", "mcp", "beta", available);
    expect(off).toEqual(["alpha", "gamma"]);
    // 再点 alpha：显式名单里去掉 alpha
    const s: Settings = { ...DEFAULT_SETTINGS_FOR_TEST, sessionCaps: { s1: { mcp: off } } };
    expect(toggledSessionCap(s, "s1", "mcp", "alpha", available)).toEqual(["gamma"]);
    // 白名单已全禁时点选 = 重新加入
    const none: Settings = { ...DEFAULT_SETTINGS_FOR_TEST, sessionCaps: { s1: { mcp: [] } } };
    expect(toggledSessionCap(none, "s1", "mcp", "beta", available)).toEqual(["beta"]);
  });

  it("待重启判定：快照未知不谎报；变更后为 true", () => {
    const caps = { mcp: ["alpha"] };
    expect(capsNeedRestart(undefined, caps)).toBe(false);
    expect(capsNeedRestart(sessionCapsSnapshot(caps), caps)).toBe(false);
    expect(capsNeedRestart(sessionCapsSnapshot(undefined), caps)).toBe(true);
    expect(sessionCapsSnapshot(caps)).toBe(sessionCapsSnapshot({ mcp: ["alpha"] }));
  });
});

describe("主进程：按会话白名单过滤 MCP / Skills", () => {
  it("filterMcpByAllow：缺省透传、空数组清空、按名单取子集", () => {
    const all = { alpha: MCP_A, beta: MCP_B };
    expect(filterMcpByAllow(all, undefined)).toBe(all);
    expect(filterMcpByAllow(all, [])).toEqual({});
    expect(Object.keys(filterMcpByAllow(all, ["beta"]))).toEqual(["beta"]);
  });

  it("buildStartArgs：skillAllow 收窄 pi 的 --skill 启动参数（空数组=全禁）", () => {
    const skillsOf = (opts: { skillAllow?: string[] }): string[] => {
      const r = buildStartArgs(
        "pi",
        { cwd: "/tmp/proj", ...opts },
        DEFAULT_SETTINGS_FOR_TEST,
        process.cwd(),
        false,
        "/unused",
      );
      return r.args.filter((a, i) => r.args[i - 1] === "--skill");
    };
    // 本机 ~/.agents 等默认根可能发现任意数量 skills，这里只断言「相对收窄」关系
    const all = skillsOf({});
    if (all.length === 0) return; // 环境无 skills：无可收窄对象
    expect(skillsOf({ skillAllow: [all[0]] })).toEqual([all[0]]);
    expect(skillsOf({ skillAllow: [] })).toEqual([]);
    expect(skillsOf({ skillAllow: ["/nonexistent/skill"] })).toEqual([]);
  });

  it("buildStartArgs：mcpOverlay 给 claude --mcp-config、opencode OPENCODE_CONFIG", () => {
    const overlay = { opencodeConfig: "/tmp/oc.json", claudeMcpConfig: "/tmp/mcp.json" };
    const claude = buildStartArgs(
      "claude",
      { cwd: "/tmp/proj", mcpOverlay: overlay },
      DEFAULT_SETTINGS_FOR_TEST,
      process.cwd(),
      false,
      "/unused",
    );
    expect(claude.args).toContain("--mcp-config");
    expect(claude.args[claude.args.indexOf("--mcp-config") + 1]).toBe("/tmp/mcp.json");
    const oc = buildStartArgs(
      "opencode",
      { cwd: "/tmp/proj", mcpOverlay: overlay },
      DEFAULT_SETTINGS_FOR_TEST,
      process.cwd(),
      false,
      "/unused",
    );
    expect(oc.env?.OPENCODE_CONFIG).toBe("/tmp/oc.json");
  });

  it("buildStartArgs：mcpOverlay 给 kimi/dsh/pi 会话配置目录环境变量", () => {
    const overlay = {
      kimiHome: "/tmp/kimi-home",
      dshHome: "/tmp/dsh-home",
      piAgentDir: "/tmp/pi-agent",
    };
    const kimi = buildStartArgs(
      "kimi",
      { cwd: "/tmp/proj", mcpOverlay: overlay },
      DEFAULT_SETTINGS_FOR_TEST,
      process.cwd(),
      false,
      "/unused",
    );
    expect(kimi.env?.KIMI_CODE_HOME).toBe("/tmp/kimi-home");
    const dsh = buildStartArgs(
      "dsh",
      { cwd: "/tmp/proj", mcpOverlay: overlay },
      DEFAULT_SETTINGS_FOR_TEST,
      process.cwd(),
      false,
      "/unused",
    );
    expect(dsh.env?.DSH_HOME).toBe("/tmp/dsh-home");
    const pi = buildStartArgs(
      "pi",
      { cwd: "/tmp/proj", mcpOverlay: overlay },
      DEFAULT_SETTINGS_FOR_TEST,
      process.cwd(),
      false,
      "/unused",
    );
    expect(pi.env?.PI_CODING_AGENT_DIR).toBe("/tmp/pi-agent");
  });

  it("settings:set 清洗：sessionCaps 去重限长，非法项丢弃，空数组保留", () => {
    const patch = sanitizeSettingsPatch({
      sessionCaps: {
        s1: { mcp: ["a", "a", "b"], skills: [] },
        s2: { mcp: "not-array" },
        "": { mcp: ["x"] },
        s3: {},
      },
    });
    expect(patch.sessionCaps).toEqual({ s1: { mcp: ["a", "b"], skills: [] } });
    expect(sanitizeSettingsPatch({ sessionCaps: "bad" }).sessionCaps).toEqual({});
  });
});

describe("store：勾选写回会话级白名单", () => {
  it("toggleSessionMcp 物化名单并落 settings；resetSessionCap 回到跟随全局", async () => {
    const settingsSet = vi.fn(async (p: Partial<Settings>) => ({
      ...useStore.getState().settings!,
      ...p,
    }) as Settings);
    seed({ settingsSet }, { mcpServers: { alpha: MCP_A, beta: MCP_B, gamma: MCP_B } });
    seedSession();
    await useStore.getState().toggleSessionMcp("s1", "beta");
    expect(settingsSet).toHaveBeenCalledWith({ sessionCaps: { s1: { mcp: ["alpha", "gamma"] } } });
    expect(sessionCapList(useStore.getState().settings, "s1", "mcp")).toEqual(["alpha", "gamma"]);
    await useStore.getState().resetSessionCap("s1", "mcp");
    expect(sessionCapList(useStore.getState().settings, "s1", "mcp")).toBeUndefined();
    // 两维度都回到跟随全局后，会话条目整体删除
    expect(useStore.getState().settings?.sessionCaps?.s1).toBeUndefined();
  });

  it("restartSession：把白名单带给内核启动并迁移到新会话 id", async () => {
    const sessionCreate = vi.fn(async () => ({ sessionId: "s2", kernelSessionId: "k2" }));
    const settingsSet = vi.fn(async (p: Partial<Settings>) => ({
      ...useStore.getState().settings!,
      ...p,
    }) as Settings);
    seed(
      { sessionCreate, settingsSet },
      { sessionCaps: { s1: { mcp: ["alpha"], skills: ["/tmp/sk"] } } },
    );
    seedSession();
    await useStore.getState().restartSession("s1");
    expect(sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({ mcpAllow: ["alpha"], skillAllow: ["/tmp/sk"] }),
    );
    // 白名单换 id 落盘，且不再挂在旧 id 上
    await waitFor(() =>
      expect(useStore.getState().settings?.sessionCaps).toEqual({ s2: { mcp: ["alpha"], skills: ["/tmp/sk"] } }),
    );
    expect(useStore.getState().activeSessionId).toBe("s2");
    // 本次启动已带上选择 → 无需再次重启
    expect(capsNeedRestart(useStore.getState().capsApplied["s2"], { mcp: ["alpha"], skills: ["/tmp/sk"] })).toBe(false);
  });

  it("会话面板仅在 Skills tab 请求 skills", async () => {
    const skillsList = vi.fn(async () => ({ skills: [] }));
    seed({ skillsList });
    seedSession();
    const { rerender } = render(<SessionPanel />);
    await useStore.getState().toggleSessionPanel();
    rerender(<SessionPanel />);
    expect(useStore.getState().sessionPanelOpen).toBe(true);
    expect(skillsList).not.toHaveBeenCalled();
    useStore.getState().setSessionPanelTab("skills");
    rerender(<SessionPanel />);
    await waitFor(() => expect(skillsList).toHaveBeenCalledWith({ cwd: "/tmp/proj" }));
  });
});

describe("SessionPanel 组件", () => {
  it("未打开时不渲染；打开后渲染三 tab 与 Context 摘要", () => {
    seed();
    seedSession({
      usage: { usedTokens: 25_000, contextWindow: 100_000 },
      items: [
        { kind: "user", text: "a", ts: 1 },
        { kind: "assistant", text: "b", ts: 2 },
      ],
    } as never);
    const { rerender } = render(<SessionPanel />);
    expect(screen.queryByLabelText("会话能力面板")).toBeNull();
    useStore.getState().toggleSessionPanel();
    rerender(<SessionPanel />);
    expect(screen.getByLabelText("会话能力面板")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /上下文/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /MCP/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Skills/ })).toBeTruthy();
    expect(screen.getByText("25.0k / 100.0k")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
    expect(screen.getByText("llm")).toBeTruthy();
  });

  it("MCP tab：checkbox 勾选写会话白名单；「跟随全局」按钮复位", async () => {
    const settingsSet = vi.fn(async (p: Partial<Settings>) => ({
      ...useStore.getState().settings!,
      ...p,
    }) as Settings);
    seed({ settingsSet });
    seedSession();
    useStore.setState({ sessionPanelOpen: true, sessionPanelTab: "mcp" });
    render(<SessionPanel />);
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    // 三行都渲染，但可用集只含全局启用项（legacy 全局禁用 → 开关置灰不可控）
    expect(boxes).toHaveLength(3);
    expect(boxes[0].checked).toBe(true);
    expect(boxes[1].checked).toBe(true);
    expect(boxes[2].checked).toBe(false);
    expect(boxes[2].disabled).toBe(true);
    expect(screen.getByText("2/2 启用")).toBeTruthy();
    // 取消 alpha
    fireEvent.click(boxes[0]);
    await waitFor(() => expect(settingsSet).toHaveBeenCalledWith({ sessionCaps: { s1: { mcp: ["beta"] } } }));
    expect(screen.getByText("1/2 启用")).toBeTruthy();
    // 跟随全局复位（按钮从 disabled 变为可用）
    const reset = screen.getByTitle("该维度回到「跟随全局」") as HTMLInputElement;
    expect(reset.disabled).toBe(false);
    fireEvent.click(reset);
    await waitFor(() => expect(sessionCapList(useStore.getState().settings, "s1", "mcp")).toBeUndefined());
  });

  it("toggleSessionMcp 只在全局启用项之间物化白名单", async () => {
    const settingsSet = vi.fn(async (p: Partial<Settings>) => ({
      ...useStore.getState().settings!,
      ...p,
    }) as Settings);
    seed({ settingsSet });
    seedSession();
    await useStore.getState().toggleSessionMcp("s1", "alpha");
    // 白名单只在 alpha/beta（全局启用）之间物化，legacy 不进名单
    expect(settingsSet).toHaveBeenCalledWith({ sessionCaps: { s1: { mcp: ["beta"] } } });
  });

  it("Skills tab：展示来源徽标并可勾选；重启按钮走 restartSession", async () => {
    const sessionCreate = vi.fn(async () => ({ sessionId: "s2" }));
    seed({ sessionCreate, skillsList: vi.fn(async () => ({ skills: [] })) });
    seedSession();
    useStore.setState({
      sessionPanelOpen: true,
      sessionPanelTab: "skills",
      skillItems: [
        { id: "/root/.agents/skills/alpha", name: "alpha", description: "A", root: "/root/.agents/skills", source: "default", enabled: true },
      ],
      capsApplied: { s1: sessionCapsSnapshot(undefined) },
    });
    render(<SessionPanel />);
    expect(screen.getByText("alpha")).toBeTruthy();
    expect(screen.getByText("1/1 启用")).toBeTruthy();
    expect(screen.getByText("Skills 在下次启动内核时注入")).toBeTruthy();
    fireEvent.click(screen.getByTitle(/重启内核进程/));
    await waitFor(() => expect(sessionCreate).toHaveBeenCalled());
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s2"));
  });

  it("无活动会话时给出空态", () => {
    seed();
    useStore.setState({ sessionPanelOpen: true, sessionPanelTab: "mcp" });
    render(<SessionPanel />);
    expect(screen.getByText("无活动会话")).toBeTruthy();
  });
});
describe("History 轻视图（期 2）", () => {
  it("展示回合写集 / 可恢复计数 / 工具步", () => {
    seed();
    seedSession({
      checkpoints: [
        {
          turnNo: 2,
          ts: Date.now(),
          files: [
            { path: "src/a.ts", kind: "snapshot" },
            { path: "big.bin", kind: "touched" },
          ],
          steps: [
            {
              id: "tool-1",
              name: "Edit",
              ts: Date.now(),
              files: [{ path: "src/a.ts", kind: "snapshot" }],
            },
          ],
        },
      ],
    });
    useStore.setState({ sessionPanelOpen: true, sessionPanelTab: "history" });
    render(<SessionPanel />);
    expect(screen.getByTestId("session-history")).toBeTruthy();
    expect(screen.getByText("#2")).toBeTruthy();
    expect(screen.getByText("可恢复文件")).toBeTruthy();
    expect(screen.getByText("不可恢复文件")).toBeTruthy();

    fireEvent.click(screen.getByText("#2"));
    expect(screen.getAllByText("src/a.ts").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Edit")).toBeTruthy();
    expect(screen.getByText("回滚到该回合前")).toBeTruthy();
  });

  it("无检查点时给出空态", () => {
    seed();
    seedSession();
    useStore.setState({ sessionPanelOpen: true, sessionPanelTab: "history" });
    render(<SessionPanel />);
    expect(screen.getByText("暂无检查点：本会话还没有经壳写入的文件")).toBeTruthy();
  });
});
