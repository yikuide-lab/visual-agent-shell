// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StudySessionSidebar } from "../src/renderer/components/study/StudySessionSidebar";
import { emptySession, useStore } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

function mk(id: string, title: string, opts: { busy?: boolean; items?: Array<{ kind: "user" | "assistant"; text: string }> } = {}) {
  const s = emptySession(id);
  s.meta = { ...s.meta, title, cwd: "/tmp/proj", kernel: "llm" as never };
  s.busy = opts.busy ?? false;
  s.items = (opts.items ?? []).map((it, i) => ({ ...it, ts: i + 1 })) as never;
  return s;
}

const IDS = ["a1", "a2", "a3", "a4", "a5"];

function seed(sessions: ReturnType<typeof mk>[], bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST, activeProjectPath: "/tmp/proj" },
    kernels: [{ kernel: "llm", label: "llm", protocol: "builtin", available: true, defaultCommand: "node" }] as never,
    sessions: Object.fromEntries(sessions.map((s) => [s.meta.sessionId, s])),
    sessionOrder: sessions.map((s) => s.meta.sessionId),
    activeSessionId: sessions[0]?.meta.sessionId ?? null,
    studyHomeOpen: false,
    appNotices: [],
    studyReader: {
      paths: ["/docs/论文A.pdf"],
      jobIds: [],
      activePath: "/docs/论文A.pdf",
      docId: null,
      identifier: null,
      assistSessionIds: sessions.map((s) => s.meta.sessionId),
    },
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
afterEach(cleanup);

describe("助读侧栏多会话", () => {
  it("列出同一文档的多个独立会话，运行中 / 未完成标记", () => {
    seed([
      mk("a1", "研读 · 论文A", { busy: true, items: [{ kind: "user", text: "q" }] }),
      mk("a2", "研读 · 论文A (2)", { items: [{ kind: "user", text: "重启前的问题" }] }),
      mk("a3", "研读 · 论文A (3)", { items: [{ kind: "user", text: "q" }, { kind: "assistant", text: "r" }] }),
    ]);
    render(<StudySessionSidebar />);
    const rows = screen.getAllByTestId("study-assist-session");
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByTestId("study-assist-running")).toBeTruthy();
    expect(within(rows[1]!).getByTestId("study-assist-unanswered")).toBeTruthy();
    expect(within(rows[2]!).queryByTestId("study-assist-running")).toBeNull();
    expect(within(rows[2]!).queryByTestId("study-assist-unanswered")).toBeNull();
  });

  it("新建：调用 createSession(studyAssist) 且标题自动避开重名", () => {
    seed([mk("a1", "研读 · 论文A.pdf")]);
    const createSession = vi.fn(async () => undefined);
    useStore.setState({ createSession: createSession as never });
    render(<StudySessionSidebar />);
    fireEvent.click(screen.getByTestId("study-assist-new"));
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession.mock.calls[0]![0]).toMatchObject({
      studyAssist: true,
      cwd: "/tmp/proj",
      kernel: "llm",
      title: "研读 · 论文A.pdf (2)",
    });
  });

  it("重命名：Enter 保存、Esc 取消、空名忽略", () => {
    seed([mk("a1", "旧名")]);
    render(<StudySessionSidebar />);
    fireEvent.click(screen.getByTestId("study-assist-rename"));
    let input = screen.getByTestId("study-assist-rename-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "  新名字 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useStore.getState().sessions.a1!.meta.title).toBe("新名字");
    expect(screen.queryByTestId("study-assist-rename-input")).toBeNull();

    fireEvent.click(screen.getByTestId("study-assist-rename"));
    input = screen.getByTestId("study-assist-rename-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "不会保存" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(useStore.getState().sessions.a1!.meta.title).toBe("新名字");

    fireEvent.click(screen.getByTestId("study-assist-rename"));
    input = screen.getByTestId("study-assist-rename-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(useStore.getState().sessions.a1!.meta.title).toBe("新名字");
  });

  it("重试：仅点击才重发最后一问（渲染本身不发送）", async () => {
    const sessionPrompt = vi.fn(async () => ({ ok: true }));
    seed([mk("a1", "会话1"), mk("a2", "会话2", { items: [{ kind: "user", text: "重启前的问题" }] })], {
      sessionPrompt: sessionPrompt as never,
    });
    render(<StudySessionSidebar />);
    expect(sessionPrompt).not.toHaveBeenCalled(); // 不自动重发
    fireEvent.click(within(screen.getAllByTestId("study-assist-session")[1]!).getByTestId("study-assist-retry"));
    await vi.waitFor(() => expect(sessionPrompt).toHaveBeenCalledTimes(1));
    const call = sessionPrompt.mock.calls[0]![0] as { sessionId: string; blocks: Array<{ text: string }> };
    expect(call.sessionId).toBe("a2");
    expect(call.blocks.some((b) => b.text.includes("重启前的问题"))).toBe(true);
  });
});

describe("并发上限（sendMessage）", () => {
  it("已有 4 个助读会话在运行：第 5 个被拒并提示，不触发发送", async () => {
    const sessionPrompt = vi.fn(async () => ({ ok: true }));
    const sessions = IDS.map((id, i) => mk(id, id, { busy: i < 4 }));
    seed(sessions, { sessionPrompt: sessionPrompt as never });
    useStore.setState({ activeSessionId: "a5" });
    const ok = await useStore.getState().sendMessage("再问一个");
    expect(ok).toBe(false);
    expect(sessionPrompt).not.toHaveBeenCalled();
    expect(useStore.getState().appNotices.some((n) => n.message.includes("最多同时运行"))).toBe(true);
  });

  it("运行中的会话继续提问：进队列，不被并发上限拦截", async () => {
    const sessionPrompt = vi.fn(async () => ({ ok: true, queued: true }));
    const sessions = IDS.map((id, i) => mk(id, id, { busy: i < 4 }));
    seed(sessions, { sessionPrompt: sessionPrompt as never });
    useStore.setState({ activeSessionId: "a1" });
    expect(await useStore.getState().sendMessage("追问")).toBe(true);
    expect(sessionPrompt).toHaveBeenCalledTimes(1);
  });

  it("非助读会话不受上限影响", async () => {
    const sessionPrompt = vi.fn(async () => ({ ok: true }));
    const sessions = IDS.map((id, i) => mk(id, id, { busy: i < 4 }));
    const other = mk("x1", "普通会话");
    seed([...sessions, other], { sessionPrompt: sessionPrompt as never });
    useStore.setState({
      activeSessionId: "x1",
      studyReader: { ...useStore.getState().studyReader, assistSessionIds: IDS },
    });
    expect(await useStore.getState().sendMessage("普通提问")).toBe(true);
  });
});
