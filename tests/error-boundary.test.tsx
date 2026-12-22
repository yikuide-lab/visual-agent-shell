// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ErrorBoundary } from "../src/renderer/components/ErrorBoundary";
import { useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

function Boom(): never {
  throw new Error("boom-render");
}

describe("渲染错误边界", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    // React 捕获渲染错误后会打到 console.error，测试中静音
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("子树渲染抛错 → 兜底卡替换该区域，兄弟区域不受影响", () => {
    render(
      <div>
        <div>sidebar-alive</div>
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>
      </div>,
    );
    expect(screen.getByText("sidebar-alive")).toBeTruthy();
    expect(screen.getByText("界面渲染出错")).toBeTruthy();
    expect(screen.getByText("boom-render")).toBeTruthy();
  });

  it("onReset 恢复动作：点击返回按钮触发复位", () => {
    const onReset = vi.fn();
    render(
      <ErrorBoundary onReset={onReset}>
        <Boom />
      </ErrorBoundary>,
    );
    fireEvent.click(screen.getByText("返回会话列表"));
    expect(onReset).toHaveBeenCalled();
  });
});

describe("归档载入加固", () => {
  it("损坏归档（缺 meta/items）→ 警告提示且不写入会话", async () => {
    useStore.setState({
      bridge: {
        ...({} as DesktopBridge),
        sessionArchiveLoad: async () => ({ archive: { meta: undefined, items: undefined } as never }),
      } as DesktopBridge,
      settings: DEFAULT_SETTINGS_FOR_TEST,
      sessions: {},
      sessionOrder: [],
      appNotices: [],
    });
    await useStore.getState().openArchive("broken");
    expect(useStore.getState().sessions.broken).toBeUndefined();
    expect(useStore.getState().appNotices.some((n) => n.message.includes("归档数据损坏"))).toBe(true);
  });
});
