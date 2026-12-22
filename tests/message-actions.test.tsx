// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { ChatView } from "../src/renderer/components/ChatView";
import { Composer } from "../src/renderer/components/Composer";
import { branchDraft, useStore, emptySession } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** 消息级操作：复制 / 编辑重发（回填）/ 从回复分支（带上下文草稿新会话）。 */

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
    composerPrefill: { text: "", seq: 0 },
  });
}

function chatSession() {
  const s = emptySession("s-chat");
  s.meta = { ...s.meta, kernel: "pi", cwd: "/tmp/x", title: "调试会话" };
  s.items = [
    { kind: "user", text: "帮我修复登录 bug", ts: 10 },
    { kind: "assistant", text: "好的，我先看下代码。", ts: 11 },
    { kind: "user", text: "优先处理超时", ts: 12 },
    { kind: "assistant", text: "已修复超时问题。", ts: 13 },
  ];
  return s;
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

describe("branchDraft 纯函数", () => {
  it("含分支头/来源标题/角色前缀，thought 不应传入（调用方过滤）", () => {
    const d = branchDraft("调试会话", [
      { kind: "user", text: "问题 A" },
      { kind: "assistant", text: "回答 A" },
    ]);
    expect(d).toContain("【分支自「调试会话」】");
    expect(d).toContain("## 用户\n问题 A");
    expect(d).toContain("## 助手\n回答 A");
  });
  it("超预算从最旧截断并标注省略条数", () => {
    const items = Array.from({ length: 10 }, (_, i) => ({
      kind: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      text: `内容${i}`,
    }));
    const d = branchDraft("t", items, 60);
    expect(d).toMatch(/已省略/);
    expect(d).toContain("内容9"); // 最新的保留
    expect(d).not.toContain("内容0"); // 最旧的被截
  });
});

describe("forkFromReply（store）", () => {
  it("同内核同目录新建会话并回填上下文草稿", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-fork" }));
    seed({ sessionCreate: create });
    const s = chatSession();
    useStore.setState({ sessions: { "s-chat": s }, sessionOrder: ["s-chat"] });
    await useStore.getState().forkFromReply("s-chat", 1); // 截至第 1 条助手回复
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ kernel: "pi", cwd: "/tmp/x", model: undefined }),
    );
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s-fork"));
    const pre = useStore.getState().composerPrefill;
    expect(pre.seq).toBeGreaterThan(0);
    expect(pre.text).toContain("【分支自「调试会话」】");
    expect(pre.text).toContain("帮我修复登录 bug");
    expect(pre.text).toContain("好的，我先看下代码。");
    expect(pre.text).not.toContain("已修复超时问题。"); // 分支点之后不带入
  });

  it("归档会话拒绝分支并提示", async () => {
    seed();
    const s = chatSession();
    s.meta = { ...s.meta, archived: true };
    useStore.setState({ sessions: { "s-chat": s }, sessionOrder: ["s-chat"] });
    await useStore.getState().forkFromReply("s-chat", 1);
    expect(useStore.getState().appNotices.length).toBeGreaterThan(0);
    expect(useStore.getState().composerPrefill.seq).toBe(0);
  });
});

describe("ChatView 消息级按钮", () => {
  it("用户：复制+编辑；助手：赞/踩+复制+分支", async () => {
    seed();
    const fork = vi.fn(async () => {});
    useStore.setState({ forkFromReply: fork } as never);
    const s = chatSession();
    useStore.setState({ sessions: { "s-chat": s }, sessionOrder: ["s-chat"] });
    render(<ChatView session={useStore.getState().sessions["s-chat"]!} />);
    // 用户×2（复制+编辑）+ 助手×2（赞+踩+复制+分支）= 4+8
    expect(document.querySelectorAll(".msg-action-btn").length).toBe(12);
    fireEvent.click(screen.getAllByTitle(/编辑重发/)[0]);
    const pre = useStore.getState().composerPrefill;
    expect(pre.text).toBe("帮我修复登录 bug");
    expect(pre.seq).toBe(1);
    const forkBtns = screen.getAllByTitle(/从此回复分支/);
    fireEvent.click(forkBtns[forkBtns.length - 1]);
    await waitFor(() => expect(fork).toHaveBeenCalledWith("s-chat", 3));
  });

  it("助手回复可赞/踩，再点同一项清除", () => {
    seed();
    const s = chatSession();
    useStore.setState({ sessions: { "s-chat": s }, sessionOrder: ["s-chat"] });
    const { rerender } = render(<ChatView session={useStore.getState().sessions["s-chat"]!} />);
    fireEvent.click(screen.getByTestId("msg-feedback-up-1"));
    expect(useStore.getState().sessions["s-chat"]!.messageFeedback?.[1]).toBe("up");
    rerender(<ChatView session={useStore.getState().sessions["s-chat"]!} />);
    expect(screen.getByTestId("msg-feedback-up-1").className).toMatch(/\bon\b/);
    fireEvent.click(screen.getByTestId("msg-feedback-down-1"));
    expect(useStore.getState().sessions["s-chat"]!.messageFeedback?.[1]).toBe("down");
    fireEvent.click(screen.getByTestId("msg-feedback-down-1"));
    expect(useStore.getState().sessions["s-chat"]!.messageFeedback?.[1]).toBeUndefined();
  });

  it("归档会话不显示编辑/分支（保留复制与赞踩）", () => {
    seed();
    const s = chatSession();
    s.meta = { ...s.meta, archived: true };
    render(<ChatView session={s} />);
    expect(screen.queryByTitle(/编辑重发/)).toBeNull();
    expect(screen.queryByTitle(/从此回复分支/)).toBeNull();
    // 用户复制×2 + 助手（赞+踩+复制）×2 = 2+6
    expect(document.querySelectorAll(".msg-action-btn").length).toBe(8);
  });
});

describe("Composer 回填", () => {
  it("prefillComposer 后草稿进输入框", async () => {
    seed();
    const s = chatSession();
    useStore.setState({ sessions: { "s-chat": s }, sessionOrder: ["s-chat"], activeSessionId: "s-chat" });
    render(<Composer session={s} />);
    useStore.getState().prefillComposer("分支草稿内容");
    await waitFor(() => {
      const ta = document.querySelector("textarea") as HTMLTextAreaElement;
      expect(ta.value).toBe("分支草稿内容");
    });
  });
});
