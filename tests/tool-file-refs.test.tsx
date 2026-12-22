// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { ToolCard } from "../src/renderer/components/ToolCard";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ToolCallState } from "../src/shared/protocol";

/** 工具卡片文件输出：提取输出中的路径，双击 → cwd 内文本进内部面板，二进制/cwd 外走系统默认应用。 */

function tool(rawOutput: string): ToolCallState {
  return {
    id: "t-shell",
    title: "bash: 生成产物",
    kind: "execute",
    status: "completed",
    startedAt: 1,
    updatedAt: 2,
    content: [],
    rawOutput,
  };
}

function seed(): { shellOpenFile: ReturnType<typeof vi.fn> } {
  const s = emptySession("s-files");
  s.meta = { ...s.meta, kernel: "llm", cwd: "/home/u/proj", title: "t", running: true };
  const shellOpenFile = vi.fn(async () => ({ ok: true as const }));
  useStore.setState({
    bridge: { shellOpenFile } as unknown as DesktopBridge,
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    sessions: { "s-files": s },
    sessionOrder: ["s-files"],
    activeSessionId: "s-files",
    appNotices: [],
    filePanelOpen: false,
    fileTarget: null,
  });
  return { shellOpenFile };
}

beforeEach(() => {
  cleanup();
});
afterEach(() => {
  cleanup();
});

describe("ToolCard 文件输出链接", () => {
  it("输出中的路径渲染为 chips；双击 cwd 内文本文件 → 内部文件面板", () => {
    seed();
    render(<ToolCard tool={tool("已写入 /home/u/proj/out/report.md 与 src/a.ts")} />);
    fireEvent.click(document.querySelector(".tool-head") as HTMLElement);
    const chips = Array.from(document.querySelectorAll(".tool-file-refs .location-chip")) as HTMLElement[];
    expect(chips.map((c) => c.textContent)).toEqual(["out/report.md", "src/a.ts"]);
    fireEvent.doubleClick(chips[0]);
    const st = useStore.getState();
    expect(st.filePanelOpen).toBe(true);
    expect(st.fileTarget).toMatchObject({ sessionId: "s-files", path: "out/report.md" });
  });

  it("双击 cwd 外路径 / 二进制扩展名 → 系统默认应用", () => {
    const { shellOpenFile } = seed();
    render(<ToolCard tool={tool("产物 /tmp/x/shot.png 与 /etc/nginx/nginx.conf")} />);
    fireEvent.click(document.querySelector(".tool-head") as HTMLElement);
    const chips = Array.from(document.querySelectorAll(".tool-file-refs .location-chip")) as HTMLElement[];
    expect(chips).toHaveLength(2);
    fireEvent.doubleClick(chips[0]); // cwd 外 + png
    expect(shellOpenFile).toHaveBeenCalledWith({ path: "/tmp/x/shot.png" });
    fireEvent.doubleClick(chips[1]); // cwd 外文本
    expect(shellOpenFile).toHaveBeenCalledWith({ path: "/etc/nginx/nginx.conf" });
    expect(useStore.getState().filePanelOpen).toBe(false);
  });

  it("已在 locations 中的路径不重复生成 chip", () => {
    seed();
    const tl = tool("编辑了 src/a.ts 完成");
    tl.locations = [{ path: "src/a.ts" }];
    render(<ToolCard tool={tl} />);
    fireEvent.click(document.querySelector(".tool-head") as HTMLElement);
    expect(document.querySelectorAll(".tool-file-refs .location-chip")).toHaveLength(0);
    expect(screen.getByText("src/a.ts")).toBeTruthy(); // locations 原有 chip 仍在
  });

  it("折叠态头部显示 diff 增删行数摘要 (+X −Y)，无变更或无 diff 时不显示", () => {
    seed();
    const editTool: ToolCallState = {
      id: "t-edit",
      title: "edit: src/app.ts",
      kind: "edit",
      status: "completed",
      startedAt: 1,
      updatedAt: 2,
      content: [
        {
          type: "diff",
          path: "src/app.ts",
          oldText: "const a = 1;\nconst b = 2;",
          newText: "const a = 1;\nconst b = 3;\nconst c = 4;",
        },
      ],
    };
    const { unmount } = render(<ToolCard tool={editTool} />);
    const stat = screen.getByTestId("tool-diff-stat");
    expect(stat.querySelector(".tool-diff-add")?.textContent).toBe("+2");
    expect(stat.querySelector(".tool-diff-del")?.textContent).toBe("−1");
    unmount();

    // 无变更（oldText === newText）时不渲染 diff 统计徽标
    const noopTool: ToolCallState = {
      ...editTool,
      id: "t-noop",
      content: [{ type: "diff", path: "src/app.ts", oldText: "same", newText: "same" }],
    };
    render(<ToolCard tool={noopTool} />);
    expect(screen.queryByTestId("tool-diff-stat")).toBeNull();
  });
});
