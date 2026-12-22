// @vitest-environment jsdom
import { bench, describe, beforeAll } from "vitest";
// jsdom 无 scrollIntoView：挂载路径里的自动贴底会调用
beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});
import { render, cleanup } from "@testing-library/react";
import { ChatView } from "../../src/renderer/components/ChatView";
import { useStore, emptySession, type SessionState } from "../../src/renderer/store";
import type { ToolCallState } from "../../src/shared/protocol";

/**
 * 挂载基准：切项目 → setActive(长会话) → ChatView 全新挂载的真实成本。
 * 在 jsdom 里测 React 协调 + 我们的 JS（markdown/diff 等）；浏览器布局由
 * content-visibility 处理，不在此测。三个变体隔离成本来源。
 */

function seedBigSession(items: number, tools: number, opts: { markdown?: boolean } = {}): SessionState {
  const s = emptySession("s-bench");
  for (let i = 0; i < items; i++) {
    const kind = i % 8 === 0 ? "user" : i % 8 === 5 ? "thought" : "assistant";
    const text =
      kind === "assistant" && opts.markdown !== false
        ? `## 小节 ${i}\n\n段落说明文字若干。` + "代码前的解释。 ".repeat(20) +
          "\n```ts\nfunction f" + i + "() { return " + i + "; }\n```\n\n收尾文字。".repeat(3)
        : `第 ${i} 条消息内容`;
    s.items.push({ kind, text, ts: i });
  }
  for (let i = 0; i < tools; i++) {
    const t: ToolCallState = {
      id: `t-${i}`,
      title: `编辑 src/mod${i % 20}.ts`,
      kind: i % 3 === 0 ? "read" : "edit",
      status: "completed",
      startedAt: i,
      updatedAt: i,
      locations: [{ path: `src/mod${i % 20}.ts`, line: i % 200 }],
      content: [{ type: "text", text: "done" }],
    };
    s.tools[t.id] = t;
    s.toolOrder.push(t.id);
  }
  return s;
}

describe("ChatView 挂载（切会话路径）", () => {
  bench(
    "800 条消息 + 150 工具（真实长会话形态）",
    () => {
      const s = seedBigSession(800, 150);
      useStore.setState({ activeSessionId: s.meta.sessionId });
      const r = render(<ChatView session={s} />);
      cleanup();
      void r;
    },
    { time: 1500 },
  );

  bench(
    "800 条纯文本消息（无 markdown/工具：隔离协调成本）",
    () => {
      const s = seedBigSession(800, 0, { markdown: false });
      const r = render(<ChatView session={s} />);
      cleanup();
      void r;
    },
    { time: 1500 },
  );

  bench(
    "200 条消息 + 150 工具（短会话对照）",
    () => {
      const s = seedBigSession(200, 150);
      const r = render(<ChatView session={s} />);
      cleanup();
      void r;
    },
    { time: 1500 },
  );
});
