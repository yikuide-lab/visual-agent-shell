// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { useStore, emptySession } from "../src/renderer/store";
import type { SessionState } from "../src/renderer/store";
import { Composer } from "../src/renderer/components/Composer";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** Composer 工具行：附件上下文 / 权限模式 / 模型 chip / 工作流选择。 */

function session(over: Partial<SessionState> = {}): SessionState {
  const base = emptySession("s1");
  return {
    ...base,
    meta: { ...base.meta, kernel: "llm", cwd: "/tmp/p", running: true, ...over.meta },
    models: [
      { id: "m-alpha", name: "Alpha" },
      { id: "m-beta", name: "Beta", contextWindow: 128000 },
    ],
    currentModel: "m-alpha",
    ...over,
  };
}

function seed(bridge: Partial<DesktopBridge>, s?: SessionState): SessionState {
  const sess = s ?? session();
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: DEFAULT_SETTINGS_FOR_TEST,
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { s1: sess },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    permissionModes: {},
    appNotices: [],
    creating: false,
    sessionMorph: {
      s1: {
        sessionId: "s1",
        base: "chat",
        modules: ["chat"],
        focus: "chat",
      },
    },
    pendingMorphPatch: null,
  });
  return sess;
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("添加上下文（附件多块发送）", () => {
  it("浏览 → 附加文件 → chips 展示 → 发送拼多 text 块（附件块在前）", async () => {
    const prompt = vi.fn(async () => ({ ok: true as const }));
    seed({
      sessionPrompt: prompt,
      fsList: vi.fn(async () => ({
        entries: [
          { name: "src", type: "dir" as const },
          { name: "notes.md", type: "file" as const },
        ],
      })),
      fsReadFile: vi.fn(async () => ({ content: "# 备忘\n内容" })),
    });
    render(<Composer session={useStore.getState().sessions.s1} />);

    fireEvent.click(screen.getByTitle(/添加文件上下文/));
    await waitFor(() => screen.getByText(/notes.md/, { selector: ".composer-file-row" }));
    fireEvent.click(screen.getByText(/notes.md/, { selector: ".composer-file-row" }));
    await waitFor(() => expect(screen.getByText("notes.md", { selector: ".composer-attach-path" })).toBeTruthy());

    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "总结一下" } });
    fireEvent.click(screen.getByRole("button", { name: /发送/ }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    const blocks = prompt.mock.calls[0][0].blocks as { type: string; text: string }[];
    expect(blocks.length).toBe(2);
    expect(blocks[0].text).toContain("## 上下文：notes.md");
    expect(blocks[0].text).toContain("# 备忘");
    expect(blocks[1].text).toBe("总结一下");
  });

  it("超 64KB 文件拒绝附加并提示", async () => {
    seed({
      fsList: vi.fn(async () => ({ entries: [{ name: "big.txt", type: "file" as const }] })),
      fsReadFile: vi.fn(async () => ({ content: "x".repeat(65 * 1024) })),
    });
    render(<Composer session={useStore.getState().sessions.s1} />);
    fireEvent.click(screen.getByTitle(/添加文件上下文/));
    await waitFor(() => screen.getByText(/big.txt/, { selector: ".composer-file-row" }));
    fireEvent.click(screen.getByText(/big.txt/, { selector: ".composer-file-row" }));
    await waitFor(() => expect(screen.getByText(/超过 64KB/)).toBeTruthy());
    expect(screen.queryByText("big.txt", { selector: ".composer-attach-path" })).toBeNull();
  });
});

describe("会话权限模式（三档）", () => {
  it("chip 切换 → sessionPermissionMode IPC；auto-accept 下权限请求自动允许", async () => {
    const modeSet = vi.fn(async () => ({ ok: true as const }));
    const respond = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionPermissionMode: modeSet, sessionPermissionRespond: respond });
    render(<Composer session={useStore.getState().sessions.s1} />);

    fireEvent.click(screen.getByTitle(/会话权限模式/));
    fireEvent.click(screen.getByText("自动接受编辑"));
    await waitFor(() => expect(modeSet).toHaveBeenCalledWith({ sessionId: "s1", mode: "auto-accept" }));

    // 模拟内核权限请求 → handleEvent 自动应答 allow（不进弹窗队列）
    useStore.getState().handleEvent("s1", {
      type: "permission.requested",
      request: {
        id: "acp:1",
        sessionId: "s1",
        title: "编辑 a.ts",
        options: [
          { optionId: "allow_once", name: "允许", kind: "allow_once" },
          { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
        ],
      },
    });
    await waitFor(() => expect(respond).toHaveBeenCalledWith({ sessionId: "s1", requestId: "acp:1", optionId: "allow_once" }));
    expect(useStore.getState().sessions.s1.permissions.length).toBe(0); // 未入弹窗队列
  });

  it("readonly 下权限请求自动拒绝", async () => {
    const respond = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionPermissionRespond: respond });
    useStore.setState({ permissionModes: { s1: "readonly" } });
    useStore.getState().handleEvent("s1", {
      type: "permission.requested",
      request: {
        id: "acp:2", sessionId: "s1", title: "写入 b.ts",
        options: [
          { optionId: "allow_once", name: "允许", kind: "allow_once" },
          { optionId: "reject_once", name: "拒绝", kind: "reject_once" },
        ],
      },
    });
    await waitFor(() => expect(respond).toHaveBeenCalledWith({ sessionId: "s1", requestId: "acp:2", optionId: "reject_once" }));
  });

  it("default 模式不入队自动应答（现状保留）", async () => {
    const respond = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionPermissionRespond: respond });
    useStore.getState().handleEvent("s1", {
      type: "permission.requested",
      request: {
        id: "acp:3", sessionId: "s1", title: "执行",
        options: [{ optionId: "allow_once", name: "允许", kind: "allow_once" }],
      },
    });
    expect(respond).not.toHaveBeenCalled();
    expect(useStore.getState().sessions.s1.permissions.length).toBe(1); // 进弹窗队列
  });
});

describe("模型 chip 与工作流选择", () => {
  it("模型 chip 下拉切换 → setModel 链路", async () => {
    const setModel = vi.fn(async () => ({ ok: true as const }));
    seed({ sessionSetModel: setModel });
    render(<Composer session={useStore.getState().sessions.s1} />);
    fireEvent.click(screen.getByTitle(/二者只能选一/));
    fireEvent.click(screen.getByText("Beta"));
    await waitFor(() => expect(setModel).toHaveBeenCalledWith({ sessionId: "s1", modelId: "m-beta" }));
  });

  it("workflow 内核会话：列出 .vca/workflows、选工作流+参数 → sessionWorkflowStart", async () => {
    const start = vi.fn(async () => ({ ok: true as const, runId: "wf-1" }));
    const prompt = vi.fn(async () => ({ ok: true as const }));
    const wfSession = session({
      meta: { ...session().meta, kernel: "workflow" as never },
    });
    seed(
      {
        sessionWorkflowStart: start,
        sessionPrompt: prompt,
        workflowFileRead: vi.fn(async () => ({ ok: false as const, error: "skip" })),
        fsList: vi.fn(async (args: { path?: string }) =>
          args.path === ".vca/workflows"
            ? { entries: [{ name: "review.yaml", type: "file" as const }, { name: "notes.md", type: "file" as const }] }
            : { entries: [] },
        ),
      },
      wfSession,
    );
    const innerStart = useStore.getState().startArmedWorkflow;
    const armedSpy = vi.fn(innerStart);
    useStore.setState({ startArmedWorkflow: armedSpy });
    render(<Composer session={useStore.getState().sessions.s1} />);

    fireEvent.click(screen.getByTitle(/二者只能选一/));
    fireEvent.click(screen.getByRole("tab", { name: "工作流" }));
    await waitFor(() => screen.getByText(/review/, { selector: ".composer-select-row" }));
    fireEvent.click(screen.getByText(/review/, { selector: ".composer-select-row" }));
    // 弹窗内任务描述 + 参数表单
    expect(screen.getByTestId("wf-seat-task-input")).toBeTruthy();
    const taskInPopup = screen.getByTestId("wf-seat-task-input") as HTMLTextAreaElement;
    fireEvent.change(taskInPopup, { target: { value: "跑一遍" } });
    fireEvent.click(screen.getByTestId("wf-param-add"));
    fireEvent.change(screen.getByTestId("wf-param-key-0"), { target: { value: "depth" } });
    fireEvent.change(screen.getByTestId("wf-param-value-0"), { target: { value: "2" } });

    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(armedSpy).toHaveBeenCalled());
    await waitFor(() =>
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "s1",
          workflowName: "review",
          params: expect.objectContaining({ depth: 2, prompt: "跑一遍", problem: "跑一遍" }),
        }),
      ),
    );
    expect(prompt).not.toHaveBeenCalled(); // 不走普通 prompt
  });

  it("工作流座位：任务描述输入框与主草稿同步；模板填充参数", async () => {
    const wfSession = session({
      meta: { ...session().meta, kernel: "workflow" as never },
    });
    seed(
      {
        workflowFileRead: vi.fn(async () => ({ ok: false as const, error: "skip" })),
        fsList: vi.fn(async (args: { path?: string }) =>
          args.path === ".vca/workflows"
            ? { entries: [{ name: "review.yaml", type: "file" as const }] }
            : { entries: [] },
        ),
      },
      wfSession,
    );
    render(<Composer session={useStore.getState().sessions.s1} />);
    fireEvent.click(screen.getByTitle(/二者只能选一/));
    fireEvent.click(screen.getByRole("tab", { name: "工作流" }));
    await waitFor(() => screen.getByTestId("wf-seat-task-input"));

    const seat = screen.getByTestId("wf-seat-task-input") as HTMLTextAreaElement;
    fireEvent.change(seat, { target: { value: "修登录" } });
    const main = screen.getByPlaceholderText(/输入自然语言任务|输入任务/) as HTMLTextAreaElement;
    expect(main.value).toBe("修登录");

    fireEvent.click(screen.getByText(/review/, { selector: ".composer-select-row" }));
    await waitFor(() => screen.getByTestId("wf-param-editor"));
    fireEvent.click(screen.getByTestId("wf-param-tpl-branch"));
    expect((screen.getByTestId("wf-param-key-0") as HTMLInputElement).value).toBe("BRANCH");
    expect((screen.getByTestId("wf-param-value-0") as HTMLInputElement).value).toBe("main");
  });
});
