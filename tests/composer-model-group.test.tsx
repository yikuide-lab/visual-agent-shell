// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { Composer } from "../src/renderer/components/Composer";
import { useStore, emptySession } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST, composerSeatChip } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** 模型菜单按 provider 分组：防同名模型跨 provider 误选
 *  （真实案例：已认证 zai-coding-cn 与未认证 zai 都有 glm-5.3-flash，平铺选错 → 零 token 回合失败）。 */

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: DEFAULT_SETTINGS_FOR_TEST,
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    creating: false,
    appNotices: [],
    settingsOpen: false,
    marketOpen: false,
    terminalOpen: false,
    paletteOpen: false,
    terminals: {},
    composerPrefill: { text: "", seq: 0 },
  });
}

function modelSession() {
  const s = emptySession("s-model");
  s.meta = { ...s.meta, kernel: "pi", cwd: "/tmp/x", title: "模型会话" };
  s.models = [
    { id: "zai/glm-5.3-flash", name: "GLM-5.3-Flash", contextWindow: 128000 },
    { id: "zai/glm-5.3", name: "GLM-5.3" },
    { id: "zai-coding-cn/glm-5.3", name: "GLM-5.3", contextWindow: 128000 },
    { id: "zai-coding-cn/glm-5.3-flash", name: "GLM-5.3-Flash", contextWindow: 128000 },
    { id: "kimi-coding/k3", name: "Kimi K3" },
  ];
  s.currentModel = "zai-coding-cn/glm-5.3";
  return s;
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Composer 模型菜单 provider 分组", () => {
  it("当前 provider 置顶并带「当前」徽标；行 title 显示完整 provider/model id", async () => {
    seed();
    const s = modelSession();
    useStore.setState({ sessions: { "s-model": s }, sessionOrder: ["s-model"], activeSessionId: "s-model" });
    render(<Composer session={s} />);
    fireEvent.click(composerSeatChip());
    const heads = Array.from(document.querySelectorAll(".composer-model-group-name")).map(
      (h) => h.textContent ?? "",
    );
    // 当前 provider 第一，其余按字母序
    expect(heads[0]).toBe("zai-coding-cn");
    expect(heads).toEqual(["zai-coding-cn", "kimi-coding", "zai"]);
    expect(document.querySelectorAll(".composer-model-group-cur").length).toBe(1);
    // 同名模型可凭 title（完整 id）区分
    const flashRows = screen
      .getAllByText("GLM-5.3-Flash")
      .filter((el) => el.closest(".composer-select-row")) as HTMLElement[];
    expect(flashRows.length).toBe(2);
    const titles = flashRows.map((r) => r.closest("button")!.getAttribute("title"));
    expect(titles).toContain("zai/glm-5.3-flash");
    expect(titles).toContain("zai-coding-cn/glm-5.3-flash");
  });

  it("选择分组内模型 → setModel 收到完整 provider/model id", async () => {
    const setModel = vi.fn(async () => {});
    seed();
    useStore.setState({ setModel } as never);
    const s = modelSession();
    useStore.setState({ sessions: { "s-model": s }, sessionOrder: ["s-model"], activeSessionId: "s-model" });
    render(<Composer session={s} />);
    fireEvent.click(composerSeatChip());
    // 点认证组的 flash：行 title = zai-coding-cn/glm-5.3-flash
    const row = screen
      .getAllByText("GLM-5.3-Flash")
      .map((el) => el.closest("button")!)
      .find((b) => b.getAttribute("title") === "zai-coding-cn/glm-5.3-flash") as HTMLElement;
    fireEvent.click(row);
    await waitFor(() => expect(setModel).toHaveBeenCalledWith("zai-coding-cn/glm-5.3-flash"));
  });

  it("llm 会话跟 settings：改套餐后座位列表出现新模型（不沿用 session.models 快照）", async () => {
    seed();
    const s = emptySession("s-llm");
    s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/x", title: "直连" };
    s.models = [{ id: "old/m1", name: "Old / m1" }];
    s.currentModel = "old/m1";
    const providers = {
      neo: {
        id: "neo",
        name: "Neo",
        kind: "openai-compatible" as const,
        enabled: true,
        source: "custom" as const,
        options: { baseURL: "https://neo.test/v1", apiKey: "k" },
        models: { "fresh-model": { enabled: true } },
        defaultModelId: "fresh-model",
      },
    };
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, providers },
      sessions: { "s-llm": s },
      sessionOrder: ["s-llm"],
      activeSessionId: "s-llm",
      kernels: [
        { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
      ],
    });
    render(<Composer session={s} />);
    fireEvent.click(composerSeatChip());
    await waitFor(() => {
      expect(screen.getByTitle("neo/fresh-model")).toBeTruthy();
    });
    // 当前选中若不在新目录仍保留一行，避免选中态消失
    expect(screen.getByTitle("old/m1")).toBeTruthy();
  });
});
