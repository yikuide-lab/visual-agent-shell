// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { Composer } from "../src/renderer/components/Composer";
import { ChatView } from "../src/renderer/components/ChatView";
import { emptySession, useStore } from "../src/renderer/store";
import type { SessionState } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** Composer ↑↓ / PageUp/Down 回溯本会话已发送提示词。 */

function sessionWithPrompts(...prompts: string[]): SessionState {
  const s = emptySession("s-hist");
  s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/p", title: "历史", running: true };
  let ts = 1_000;
  for (const text of prompts) {
    s.items.push({ kind: "user", text, ts: ts++ });
    s.items.push({ kind: "assistant", text: `回：${text}`, ts: ts++ });
  }
  return s;
}

function seed(session: SessionState): void {
  const prompts = session.items.filter((it) => it.kind === "user").map((it) => it.text);
  useStore.setState({
    bridge: { sessionPrompt: vi.fn(async () => ({ ok: true as const })) } as unknown as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
    sessions: { [session.meta.sessionId]: session },
    sessionOrder: [session.meta.sessionId],
    activeSessionId: session.meta.sessionId,
    promptHistoryBySession: { [session.meta.sessionId]: prompts },
    rememberSessionPrompt: (sessionId, text) => {
      useStore.setState((s) => {
        const prev = s.promptHistoryBySession[sessionId] ?? [];
        if (prev[prev.length - 1] === text) return s;
        return {
          promptHistoryBySession: {
            ...s.promptHistoryBySession,
            [sessionId]: [...prev, text],
          },
        };
      });
    },
    appNotices: [],
    creating: false,
  });
}

beforeEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  useStore.setState({ promptHistoryBySession: {} });
});
afterEach(() => {
  cleanup();
});

describe("Composer PageUp/Down 提示词历史", () => {
  it("PageUp 回溯更早提示词；PageDown 回到草稿", () => {
    const s = sessionWithPrompts("第一问", "第二问", "第三问");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "未发送草稿" } });

    fireEvent.keyDown(input, { key: "PageUp" });
    expect(input.value).toBe("第三问");
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(input.value).toBe("第二问");
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(input.value).toBe("第一问");
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(input.value).toBe("第一问"); // 到顶停住

    fireEvent.keyDown(input, { key: "PageDown" });
    expect(input.value).toBe("第二问");
    fireEvent.keyDown(input, { key: "PageDown" });
    expect(input.value).toBe("第三问");
    fireEvent.keyDown(input, { key: "PageDown" });
    expect(input.value).toBe("未发送草稿");
  });

  it("浏览中途编辑则退出历史模式，草稿变为编辑后内容", () => {
    const s = sessionWithPrompts("旧提示");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "草稿A" } });
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(input.value).toBe("旧提示");
    fireEvent.change(input, { target: { value: "旧提示（改）" } });
    fireEvent.keyDown(input, { key: "PageDown" });
    // 已退出历史：PageDown 无动作，内容保持编辑结果
    expect(input.value).toBe("旧提示（改）");
  });

  function renderChatAndComposer(s: SessionState): { input: HTMLTextAreaElement; scroll: HTMLDivElement; setTop: ReturnType<typeof vi.fn> } {
    seed(s);
    const session = useStore.getState().sessions["s-hist"]!;
    render(
      <>
        <ChatView session={session} />
        <Composer session={session} />
      </>,
    );
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    input.focus();
    const scroll = document.querySelector(".chat-scroll") as HTMLDivElement;
    const setTop = vi.fn();
    Object.defineProperty(scroll, "scrollTop", { configurable: true, get: () => 100, set: setTop });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 2000 });
    return { input, scroll, setTop };
  }

  it("输入框聚焦且有提示词历史：PageUp 召回提示词，不触发对话区翻页", () => {
    const s = sessionWithPrompts("一", "二");
    for (let i = 0; i < 80; i += 1) {
      s.items.push({ kind: "assistant", text: `filler-${i}`, ts: 10_000 + i });
    }
    const { input, setTop } = renderChatAndComposer(s);
    // 真实浏览器中按键事件从输入框冒泡到 window：Composer 消费时已 preventDefault，
    // ChatView 看到 defaultPrevented 即跳过
    fireEvent.keyDown(input, { key: "PageUp", bubbles: true });
    expect(input.value).toBe("二");
    expect(setTop).not.toHaveBeenCalled();
  });

  it("输入框聚焦但无提示词历史：PageUp 落到对话区向上翻页（原死区修复）", () => {
    const s = sessionWithPrompts(); // 无已发提示词
    for (let i = 0; i < 80; i += 1) {
      s.items.push({ kind: "assistant", text: `filler-${i}`, ts: 10_000 + i });
    }
    const { input, setTop } = renderChatAndComposer(s);
    fireEvent.keyDown(input, { key: "PageUp", bubbles: true });
    expect(input.value).toBe("");
    expect(setTop).toHaveBeenCalledWith(expect.any(Number));
    expect(setTop.mock.calls[0][0]).toBeLessThan(100); // scrollTop 减小 = 向上翻
  });

  it("输入框聚焦且未在回溯历史：PageDown 落到对话区向下翻页（原死区修复）", () => {
    const s = sessionWithPrompts("一", "二");
    const { input, setTop } = renderChatAndComposer(s);
    fireEvent.keyDown(input, { key: "PageDown", bubbles: true });
    expect(input.value).toBe(""); // 未召回任何提示词
    expect(setTop).toHaveBeenCalledWith(expect.any(Number));
    expect(setTop.mock.calls[0][0]).toBeGreaterThan(100); // scrollTop 增大 = 向下翻
  });

  it("仅有 e.code=PageUp（e.key 为空）也能召回提示词", () => {
    const s = sessionWithPrompts("仅code");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.keyDown(input, { key: "", code: "PageUp" });
    expect(input.value).toBe("仅code");
  });

  it("发送成功后即使尚未回显 user.message 也能 PageUp 召回", async () => {
    const s = sessionWithPrompts();
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "刚发出去" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(input.value).toBe(""));
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(input.value).toBe("刚发出去");
  });
});

describe("Composer ArrowUp/Down 提示词历史（用户实际按的键）", () => {
  it("空输入 ArrowUp 召回最近提问；再 Up 更早；Down 回到草稿", async () => {
    const s = sessionWithPrompts("第一问", "第二问", "第三问");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "未发送草稿" } });
    input.setSelectionRange(0, 0); // 光标在首行起点（亦覆盖「空输入」边界）

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("第三问");
    await waitFor(() => expect(input.selectionStart).toBe("第三问".length));

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("第二问");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("第一问");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("第一问");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.value).toBe("第二问");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.value).toBe("第三问");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.value).toBe("未发送草稿");
  });

  it("仅有 e.code=ArrowUp（e.key 为空）也能召回", () => {
    const s = sessionWithPrompts("仅arrow-code");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.keyDown(input, { key: "", code: "ArrowUp" });
    expect(input.value).toBe("仅arrow-code");
  });

  it("原生 keydown 捕获阶段 ArrowUp 也能召回（不依赖 React onKeyDown）", async () => {
    const s = sessionWithPrompts("捕获通道");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    input.focus();
    // 从目标派发：window 捕获监听器仍会先收到（e.target=textarea），模拟 Electron 原生键
    const ev = new KeyboardEvent("keydown", {
      key: "ArrowUp",
      code: "ArrowUp",
      bubbles: true,
      cancelable: true,
    });
    const prevented = !input.dispatchEvent(ev);
    expect(prevented || ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(input.value).toBe("捕获通道"));
  });

  it("多行文本光标在非首行时 ArrowUp 不抢历史（留给移光标）", () => {
    const s = sessionWithPrompts("历史问");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    const draft = "第一行\n第二行中间";
    fireEvent.change(input, { target: { value: draft } });
    // 光标落在第二行
    const pos = draft.indexOf("中间");
    input.setSelectionRange(pos, pos);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe(draft); // 未召回历史
  });

  it("单行任意光标位置 ArrowUp 可召回（类 shell）", () => {
    const s = sessionWithPrompts("shell式");
    seed(s);
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "草稿中" } });
    input.setSelectionRange(2, 2); // 行中
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("shell式");
  });

  it("切会话后 ArrowUp 使用新会话的历史", () => {
    const a = sessionWithPrompts("会话A问");
    const b = emptySession("s-hist-b");
    b.meta = { ...b.meta, kernel: "llm", cwd: "/tmp/p", title: "B", running: true };
    b.items.push({ kind: "user", text: "会话B问", ts: 1 });
    b.items.push({ kind: "assistant", text: "回B", ts: 2 });

    useStore.setState({
      bridge: { sessionPrompt: vi.fn(async () => ({ ok: true as const })) } as unknown as DesktopBridge,
      connection: "ready",
      settings: { ...DEFAULT_SETTINGS_FOR_TEST },
      kernels: [{ kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" }],
      sessions: { [a.meta.sessionId]: a, [b.meta.sessionId]: b },
      sessionOrder: [a.meta.sessionId, b.meta.sessionId],
      activeSessionId: a.meta.sessionId,
      promptHistoryBySession: {
        [a.meta.sessionId]: ["会话A问"],
        [b.meta.sessionId]: ["会话B问"],
      },
      rememberSessionPrompt: (sessionId, text) => {
        useStore.setState((s) => {
          const prev = s.promptHistoryBySession[sessionId] ?? [];
          if (prev[prev.length - 1] === text) return s;
          return {
            promptHistoryBySession: {
              ...s.promptHistoryBySession,
              [sessionId]: [...prev, text],
            },
          };
        });
      },
      appNotices: [],
      creating: false,
    });

    const { rerender } = render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("会话A问");

    useStore.setState({ activeSessionId: b.meta.sessionId });
    rerender(<Composer session={useStore.getState().sessions["s-hist-b"]!} />);
    const inputB = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.change(inputB, { target: { value: "" } });
    fireEvent.keyDown(inputB, { key: "ArrowUp" });
    expect(inputB.value).toBe("会话B问");
  });

  it("召回后编辑再发送走正常提交", async () => {
    const prompt = vi.fn(async () => ({ ok: true as const }));
    const s = sessionWithPrompts("旧问");
    seed(s);
    useStore.setState({
      bridge: { sessionPrompt: prompt } as unknown as DesktopBridge,
    });
    render(<Composer session={useStore.getState().sessions["s-hist"]!} />);
    const input = screen.getByPlaceholderText(/输入任务/) as HTMLTextAreaElement;
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("旧问");
    fireEvent.change(input, { target: { value: "旧问（改）" } });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(prompt).toHaveBeenCalled());
    expect(input.value).toBe("");
  });
});

