// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarketPanel } from "../src/renderer/components/MarketPanel";
import { WorkflowPanel } from "../src/renderer/components/WorkflowPanel";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("空状态引导（UI 计划 §2.5：引导图标 + 下一步提示）", () => {
  it("市场页空列表：图标 + 主文案 + 发布引导", async () => {
    const awfProxy = vi.fn(async () => ({ ok: true, status: 200, json: { items: [] } }));
    const awfAuth = vi.fn(async () => ({ ok: true, hasSession: false }));
    useStore.setState({
      bridge: { awfProxy, awfAuth } as unknown as DesktopBridge,
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        awf: { baseUrl: "https://awf.example.com", token: "" },
      },
    });
    render(<MarketPanel />);
    await waitFor(() => {
      expect(document.querySelector(".empty-note")?.textContent).toContain("暂无公开模板");
    });
    const note = document.querySelector(".empty-note") as HTMLElement;
    expect(note.querySelector(".empty-note-line svg")).toBeTruthy();
    expect(note.textContent).toContain("还没有内容。可从设计器把自己的工作流发布到这里。");
  });

  it("流程拓扑空状态：图标 + 下一步提示", () => {
    useStore.setState({ activeSessionId: null, sessions: {} });
    const { container } = render(<WorkflowPanel embedded />);
    const empty = container.querySelector(".wf-run-studio-empty") as HTMLElement;
    expect(empty).toBeTruthy();
    expect(empty.querySelector("svg")).toBeTruthy();
    expect(empty.textContent).toContain("先打开或新建会话");
  });
});
