// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { WorkspaceSection } from "../src/renderer/components/WorkspaceSection";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { WorkspaceStats, TrashEntry } from "../src/shared/ipc";

/** 驾驶舱「工作区」内的回收站明细：支持卷起/展开（持久化到 settings.ui.cockpitCollapsed）。 */

const stats: WorkspaceStats = {
  archives: { label: "会话归档", fileCount: 2, totalBytes: 2048, limitBytes: 1024 * 1024, oldestTs: null, newestTs: null },
  checkpoints: { label: "检查点", fileCount: 0, totalBytes: 0, limitBytes: null, oldestTs: null, newestTs: null },
  auditLog: { label: "审计日志", fileCount: 1, totalBytes: 100, limitBytes: null, oldestTs: null, newestTs: null },
  trash: { label: "回收站", fileCount: 1, totalBytes: 500, limitBytes: null, oldestTs: 1, newestTs: 2 },
  totalBytes: 2648,
  sampledAt: 1_700_000_000_000,
};

const trashEntries: TrashEntry[] = [
  {
    summary: {
      sessionId: "s-trash",
      kernel: "llm",
      cwd: "/tmp/p",
      title: "被删会话",
      createdAt: 1,
      lastActiveAt: 2,
      archivedAt: 3,
      itemCount: 4,
    },
    trashedAt: 5,
  },
];

function seed(): void {
  const settingsSet = vi.fn(async (patch: Record<string, unknown>) => {
    const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
    const next = {
      ...cur,
      ...patch,
      ui: { ...cur.ui, ...((patch.ui as object | undefined) ?? {}) },
    };
    useStore.setState({ settings: next });
    return next;
  });
  useStore.setState({
    bridge: {
      workspaceStats: vi.fn(async () => stats),
      trashList: vi.fn(async () => ({ entries: trashEntries })),
      trashRestore: vi.fn(async () => ({ ok: true as const })),
      sessionArchives: vi.fn(async () => ({ archives: [] })),
      settingsSet,
    } as unknown as DesktopBridge,
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    appNotices: [],
  });
}

beforeEach(() => {
  cleanup();
});
afterEach(() => {
  cleanup();
});

describe("回收站明细卷起", () => {
  it("默认展开；点 chevron 卷起并持久化，再点展开", async () => {
    seed();
    render(<WorkspaceSection />);
    // 等待统计/回收站加载
    await waitFor(() => expect(document.querySelector(".trash-row")).toBeTruthy());
    const list = document.querySelector("#trash-list") as HTMLElement;
    const toggle = list.querySelector(".cockpit-panel-toggle") as HTMLElement;

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(useStore.getState().settings?.ui.cockpitCollapsed).toContain("workspace-trash"),
    );
    expect(document.querySelector(".trash-row")).toBeNull();
    expect(list.classList.contains("collapsed")).toBe(true);

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(useStore.getState().settings?.ui.cockpitCollapsed ?? []).not.toContain("workspace-trash"),
    );
    expect(document.querySelector(".trash-row")).toBeTruthy();
  });

  it("卷起状态下点回收站卡的「查看回收站」会先展开", async () => {
    seed();
    useStore.setState((s) => ({
      settings: { ...s.settings!, ui: { ...s.settings!.ui, cockpitCollapsed: ["workspace-trash"] } },
    }));
    Element.prototype.scrollIntoView = vi.fn();
    render(<WorkspaceSection />);
    await waitFor(() => expect(document.querySelector(".trash-open-btn")).toBeTruthy());
    expect(document.querySelector(".trash-row")).toBeNull();

    fireEvent.click(document.querySelector(".trash-open-btn") as HTMLElement);
    await waitFor(() => expect(document.querySelector(".trash-row")).toBeTruthy());
    expect(useStore.getState().settings?.ui.cockpitCollapsed ?? []).not.toContain("workspace-trash");
  });

  it("从回收站恢复后自动刷新侧栏归档列表（「会话与历史」立即可见）", async () => {
    seed();
    render(<WorkspaceSection />);
    await waitFor(() => expect(document.querySelector(".trash-row")).toBeTruthy());
    const bridge = useStore.getState().bridge!;
    const archivesSpy = bridge.sessionArchives as ReturnType<typeof vi.fn>;
    expect(archivesSpy).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector('.trash-row [title="恢复到归档"]') as HTMLElement);
    await waitFor(() => expect(bridge.trashRestore).toHaveBeenCalledWith("s-trash"));
    await waitFor(() => expect(archivesSpy).toHaveBeenCalled());
  });
});
