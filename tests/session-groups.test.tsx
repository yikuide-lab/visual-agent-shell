// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import {
  SessionGroups,
  compareSessionDisplayItems,
  mergeSessionDisplayItems,
  timeBucket,
} from "../src/renderer/components/SessionGroups";
import {
  useStore,
  emptySession,
  isSessionTitlePlaceholder,
  type SessionState,
} from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ArchivedSessionSummary } from "../src/shared/ipc";

/** 会话分组视图：图标工具栏（分组/排序/项目/归档）、折叠与展开全部、筛选排序、归档并入。 */

function live(id: string, cwd: string, lastActiveAt: number, createdAt = lastActiveAt): SessionState {
  const s = emptySession(id);
  s.meta = { ...s.meta, kernel: "llm", cwd, title: `${id} 的会话`, createdAt, lastActiveAt };
  s.items = [{ kind: "user", text: "hi", ts: 1 }];
  return s;
}

function arch(id: string, cwd: string, archivedAt: number, title = `${id} 归档`): ArchivedSessionSummary {
  return {
    sessionId: id, kernel: "llm" as never, cwd, title,
    createdAt: archivedAt - 1000, lastActiveAt: archivedAt, archivedAt, itemCount: 5,
  };
}

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    archives: [],
    creating: false,
    appNotices: [],
  });
}

/** 通过图标菜单选择一项：打开按钮（title 前缀匹配）→ 点菜单项文字。 */
function pickMenu(btnTitle: RegExp, itemText: string): void {
  fireEvent.click(screen.getByTitle(btnTitle));
  fireEvent.click(screen.getByText(itemText));
}

const DAY = 86_400_000;

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("timeBucket 纯函数", () => {
  it("自然日分桶：今天/昨天/近 7 天/更早（含午夜边界）", () => {
    const now = new Date("2026-09-30T15:00:00").getTime();
    const today0 = new Date("2026-09-30T00:00:00").getTime();
    expect(timeBucket(now - 1000, now)).toBe("今天");
    expect(timeBucket(today0, now)).toBe("今天"); // 午夜整点属今天
    expect(timeBucket(today0 - 1, now)).toBe("昨天"); // 昨天最后一毫秒
    expect(timeBucket(today0 - DAY, now)).toBe("昨天");
    expect(timeBucket(today0 - 3 * DAY, now)).toBe("近 7 天");
    expect(timeBucket(today0 - 40 * DAY, now)).toBe("更早");
  });
});

describe("SessionGroups 分组视图", () => {
  it("会话与历史区域随应用语言切换（含工具栏与空态）", () => {
    seed();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, language: "fr" } },
    });

    render(<SessionGroups />);

    expect(screen.getByText("Sessions et historique")).toBeTruthy();
    expect(screen.getByText(/Aucune session \((⌘|Ctrl\+)N pour en créer une\)/)).toBeTruthy();
  });

  it("时间分组：今天/更早 分桶；归档与活跃同视图（归档徽标）", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      sessions: { s1: live("s1", "/tmp/a", now - 60_000), s2: live("s2", "/tmp/a", now - 40 * DAY) },
      sessionOrder: ["s1", "s2"],
      archives: [arch("a1", "/tmp/a", now - 30_000)],
    });
    render(<SessionGroups />);
    expect(screen.getByText("今天")).toBeTruthy();
    expect(screen.getByText("更早")).toBeTruthy();
    // 归档徽标出现在归档行
    expect(screen.getAllByText("归档").length).toBeGreaterThanOrEqual(1);
    // 每行展示内核友好显示名（不裸露内部标识 llm）
    expect(screen.getAllByTestId("session-kernel-badge").map((el) => el.textContent)).toEqual([
      "直连模型",
      "直连模型",
      "直连模型",
    ]);
    // 总数 = 活跃 2 + 归档 1
    expect(screen.getByText("3", { selector: ".sg-total" })).toBeTruthy();
  });

  it("已打开会话与同 id 归档去重；工作流行带 Workflow 图标与徽标", () => {
    seed();
    const now = Date.now();
    const wf = live("wf1", "/tmp/a", now - 1000);
    wf.meta.kernel = "workflow";
    wf.meta.title = "茅台估值分析";
    useStore.setState({
      sessions: { wf1: wf },
      sessionOrder: ["wf1"],
      // 同 id 归档不应再出现（自动刷盘会产生这类重复）
      archives: [
        { ...arch("wf1", "/tmp/a", now - 500, "旧标题会跳"), kernel: "workflow" as never },
        { ...arch("a2", "/tmp/a", now - 800, "历史对话"), kernel: "llm" as never },
      ],
    });
    render(<SessionGroups />);
    expect(screen.getByText("茅台估值分析")).toBeTruthy();
    expect(screen.queryByText("旧标题会跳")).toBeNull();
    expect(screen.getByText("历史对话")).toBeTruthy();
    expect(screen.getByText("2", { selector: ".sg-total" })).toBeTruthy();
    expect(screen.getAllByText("工作流").length).toBeGreaterThanOrEqual(1);
    expect(document.querySelector(".sg-kind-icon.is-workflow")).toBeTruthy();
  });

  it("mergeSessionDisplayItems / compareSessionDisplayItems 稳定去重排序", () => {
    const liveItems = [
      {
        key: "live-s1",
        kind: "live" as const,
        sessionId: "s1",
        title: "A",
        cwd: "/p",
        createdAt: 1,
        lastActiveAt: 10,
      },
    ];
    const archives = [
      {
        key: "arch-s1",
        kind: "archive" as const,
        sessionId: "s1",
        title: "旧",
        cwd: "/p",
        createdAt: 1,
        lastActiveAt: 99,
        archivedAt: 99,
      },
      {
        key: "arch-s2",
        kind: "archive" as const,
        sessionId: "s2",
        title: "B",
        cwd: "/p",
        createdAt: 2,
        lastActiveAt: 5,
        archivedAt: 5,
      },
    ];
    const merged = mergeSessionDisplayItems({ live: liveItems, archives });
    expect(merged.map((x) => x.sessionId)).toEqual(["s1", "s2"]);
    const sorted = [...merged].sort((a, b) => compareSessionDisplayItems(a, b, "active"));
    expect(sorted[0]?.sessionId).toBe("s1");
  });

  it("isSessionTitlePlaceholder 识别工作流默认标题", () => {
    expect(isSessionTitlePlaceholder("新会话", "/tmp/proj")).toBe(true);
    expect(isSessionTitlePlaceholder("proj", "/tmp/proj")).toBe(true);
    expect(isSessionTitlePlaceholder("工作流 · proj", "/tmp/proj")).toBe(true);
    expect(isSessionTitlePlaceholder("茅台估值", "/tmp/proj")).toBe(false);
  });

  it("项目分组（图标菜单切换）：按项目分组且组间按最新活动排序；displayName 生效", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        recentProjects: [
          { path: "/tmp/old", lastOpenedAt: 1 },
          { path: "/tmp/new", lastOpenedAt: 2, displayName: "新项目" },
        ],
      },
      sessions: { s1: live("s1", "/tmp/old", now - DAY), s2: live("s2", "/tmp/new", now - 1000) },
      sessionOrder: ["s1", "s2"],
      archives: [],
    });
    render(<SessionGroups />);
    pickMenu(/^分组：/, "按项目");
    const heads = Array.from(document.querySelectorAll(".sg-group-head")).map((h) => h.textContent ?? "");
    expect(heads).toHaveLength(2);
    expect(heads[0]).toContain("新项目"); // 最新活动的项目组在前
    expect(heads[1]).toContain("old");
    // 选中后菜单关闭、按钮 title 反映当前档位
    expect(screen.getByTitle("分组：按项目")).toBeTruthy();
  });

  it("不分组：平铺无组头；展开/收起全部按钮隐藏", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      sessions: { s1: live("s1", "/tmp/a", now - 1000), s2: live("s2", "/tmp/a", now - 40 * DAY) },
      sessionOrder: ["s1", "s2"],
      archives: [],
    });
    render(<SessionGroups />);
    expect(document.querySelectorAll(".sg-group-head").length).toBeGreaterThan(0); // 默认时间分组有组头
    pickMenu(/^分组：/, "不分组");
    expect(document.querySelectorAll(".sg-group-head")).toHaveLength(0); // 平铺
    expect(screen.getByText("s1 的会话")).toBeTruthy();
    expect(screen.getByText("s2 的会话")).toBeTruthy();
    expect(screen.queryByTitle("收起全部")).toBeNull(); // 无组可展开
  });

  it("组折叠 + 展开全部/收起全部", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      sessions: { s1: live("s1", "/tmp/a", now - 1000), s2: live("s2", "/tmp/a", now - 40 * DAY) },
      sessionOrder: ["s1", "s2"],
      archives: [],
    });
    render(<SessionGroups />);
    // 两个组都在，项目行可见
    expect(screen.getByText("s1 的会话")).toBeTruthy();
    // 折叠「今天」
    fireEvent.click(screen.getByText("今天"));
    expect(screen.queryByText("s1 的会话")).toBeNull();
    expect(screen.getByText("s2 的会话")).toBeTruthy(); // 其他组不受影响
    // 收起全部 → 全部折叠；再点变展开全部（单行工具栏内的图标按钮）
    fireEvent.click(screen.getByTitle("收起全部"));
    expect(screen.queryByText("s2 的会话")).toBeNull();
    fireEvent.click(screen.getByTitle("展开全部"));
    expect(screen.getByText("s1 的会话")).toBeTruthy();
    expect(screen.getByText("s2 的会话")).toBeTruthy();
  });

  it("筛选覆盖活跃+归档；无匹配提示", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      sessions: { s1: live("s1", "/tmp/a", now - 1000) },
      sessionOrder: ["s1"],
      archives: [arch("a1", "/tmp/other", now - 2000, "部署复盘")],
    });
    render(<SessionGroups />);
    fireEvent.change(screen.getByPlaceholderText(/筛选/), { target: { value: "部署" } });
    expect(screen.queryByText("s1 的会话")).toBeNull();
    expect(screen.getByText("部署复盘")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/筛选/), { target: { value: "不存在xyz" } });
    expect(screen.getByText("无匹配")).toBeTruthy();
  });

  it("项目筛选（Folder 图标菜单）：只显示所选项目的会话", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      sessions: { s1: live("s1", "/tmp/alpha", now - 1000), s2: live("s2", "/tmp/beta", now - 2000) },
      sessionOrder: ["s1", "s2"],
      archives: [],
    });
    render(<SessionGroups />);
    pickMenu(/^项目：/, "beta");
    expect(screen.getByText("s2 的会话")).toBeTruthy();
    expect(screen.queryByText("s1 的会话")).toBeNull();
    // 总数跟随筛选
    expect(screen.getByText("1", { selector: ".sg-total" })).toBeTruthy();
    // 切回全部项目
    pickMenu(/^项目：/, "全部项目");
    expect(screen.getByText("s1 的会话")).toBeTruthy();
  });

  it("仅归档开关：隐藏活跃会话，仅保留归档行", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      sessions: { s1: live("s1", "/tmp/a", now - 1000) },
      sessionOrder: ["s1"],
      archives: [arch("a1", "/tmp/a", now - 2000, "部署复盘")],
    });
    render(<SessionGroups />);
    fireEvent.click(screen.getByTitle("仅看归档"));
    expect(screen.queryByText("s1 的会话")).toBeNull();
    expect(screen.getByText("部署复盘")).toBeTruthy();
    // 再点恢复全部
    fireEvent.click(screen.getByTitle(/仅看归档/));
    expect(screen.getByText("s1 的会话")).toBeTruthy();
  });

  it("排序切换（图标菜单）：最近活跃 vs 标题", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      // 同在「今天」桶：行序只受排序影响（跨桶时组间顺序固定，与排序无关）
      sessions: { s1: live("s1", "/tmp/a", now - 2000), s2: live("s2", "/tmp/a", now - 1000) },
      sessionOrder: ["s1", "s2"],
      archives: [],
    });
    render(<SessionGroups />);
    const rowTitles = (): string[] =>
      Array.from(document.querySelectorAll(".session-item .session-title")).map((r) => r.textContent ?? "");
    expect(rowTitles()[0]).toContain("s2"); // 最近活跃在前
    pickMenu(/^排序：/, "标题");
    expect(rowTitles()[0]).toContain("s1"); // 标题序
  });

  it("置顶会话：组内浮顶 + Pin 标记（任务菜单联动）", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, pinnedSessions: ["s2"] },
      sessions: { s1: live("s1", "/tmp/a", now - 1000), s2: live("s2", "/tmp/a", now - 50_000) },
      sessionOrder: ["s1", "s2"],
      archives: [],
    });
    render(<SessionGroups />);
    // 同在「今天」桶：s2 更旧但被置顶 → 行序第一
    const rows = Array.from(document.querySelectorAll(".session-item .session-title")).map(
      (r) => r.textContent ?? "",
    );
    expect(rows[0]).toContain("s2");
    expect(document.querySelector(".sg-pin")).toBeTruthy();
    // s2 行上有 Pin 标记、s1 没有
    const rowOf = (id: string): Element | null =>
      Array.from(document.querySelectorAll(".session-item")).find((r) =>
        (r.textContent ?? "").includes(`${id} 的会话`),
      ) ?? null;
    expect(rowOf("s2")?.querySelector(".sg-pin")).toBeTruthy();
    expect(rowOf("s1")?.querySelector(".sg-pin")).toBeNull();
  });

  it("选中行：active 类 + 空闲会话显示点亮状态点", () => {
    seed();
    const now = Date.now();
    useStore.setState({
      sessions: { s1: live("s1", "/tmp/a", now - 1000), s2: live("s2", "/tmp/a", now - 2000) },
      sessionOrder: ["s1", "s2"],
      activeSessionId: "s1",
      archives: [],
    });
    render(<SessionGroups />);
    const rowOf = (id: string): Element | null =>
      Array.from(document.querySelectorAll(".session-item")).find((r) =>
        (r.textContent ?? "").includes(`${id} 的会话`),
      ) ?? null;
    const active = rowOf("s1");
    const idle = rowOf("s2");
    expect(active?.classList.contains("active")).toBe(true);
    expect(active?.querySelector(".dot.ok")).toBeTruthy();
    expect(idle?.classList.contains("active")).toBe(false);
    // 未选中空闲行仍用类型图标，不强制状态点
    expect(idle?.querySelector(".dot")).toBeNull();
    expect(idle?.querySelector(".sg-kind-icon")).toBeTruthy();
  });

  it("归档行点击 → openArchive；删除按钮 → deleteArchiveEntry", async () => {
    const openArchive = vi.fn(async () => {});
    const del = vi.fn(async () => {});
    seed();
    useStore.setState({ openArchive, deleteArchiveEntry: del } as never);
    const now = Date.now();
    useStore.setState({
      sessions: {},
      sessionOrder: [],
      archives: [arch("a1", "/tmp/a", now - 1000, "部署复盘")],
    });
    render(<SessionGroups />);
    fireEvent.click(screen.getByText("部署复盘"));
    await waitFor(() => expect(openArchive).toHaveBeenCalledWith("a1"));
    fireEvent.click(screen.getByTitle("移入回收站"));
    await waitFor(() => expect(del).toHaveBeenCalledWith("a1"));
  });
});

describe("隔离工作区的展示归属", () => {
  it("worktree 会话按原始项目分组，并显示隔离徽标", () => {
    seed();
    const a = live("a", "/tmp/worktrees/h1/a", 1);
    a.meta.workspace = {
      sessionId: "a",
      backend: "git-worktree",
      cwd: "/tmp/worktrees/h1/a",
      requestedCwd: "/tmp/proj",
      createdAt: 1,
      updatedAt: 1,
      worktreePath: "/tmp/worktrees/h1/a",
      branch: "vas/a",
    };
    const b = live("b", "/tmp/worktrees/h1/b", 2);
    b.meta.workspace = { ...a.meta.workspace, sessionId: "b", cwd: "/tmp/worktrees/h1/b" };
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [{ path: "/tmp/proj", lastOpenedAt: 1 }] },
      sessions: { a, b },
      sessionOrder: ["a", "b"],
      activeSessionId: "a",
    });
    render(<SessionGroups />);
    pickMenu(/分组：/, "按项目");
    expect(screen.getAllByText("proj").length).toBeGreaterThan(0);
    expect(screen.getAllByText("隔离").length).toBe(2);
  });

  it("降级会话显示已降级徽标（不按后端名伪装成功）", () => {
    seed();
    const a = live("a", "/tmp/proj", 1);
    a.meta.workspace = {
      sessionId: "a",
      backend: "passthrough",
      cwd: "/tmp/proj",
      requestedCwd: "/tmp/proj",
      createdAt: 1,
      updatedAt: 1,
      degraded: { requested: "git-worktree", reason: { code: "not_a_git_repo" } },
    };
    useStore.setState({ sessions: { a }, sessionOrder: ["a"], activeSessionId: "a" });
    render(<SessionGroups />);
    expect(screen.getByText("已降级")).toBeTruthy();
  });
});
