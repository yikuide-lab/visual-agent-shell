// @vitest-environment jsdom
import { bench, describe } from "vitest";
import { applyEvent, emptySession } from "../../src/renderer/store";
import { buildTimeline } from "../../src/renderer/timeline";
import { renderMarkdown } from "../../src/renderer/markdown";
import type { AgentEvent } from "../../src/shared/protocol";

/**
 * 微基准（渲染端 reducer / 渲染路径）：长会话流式 chunk 风暴是用户点名热点。
 * applyEvent 是纯函数，node/jsdom 下直测即可（不涉 React 提交）。
 */

function seedSession(items: number): ReturnType<typeof emptySession> {
  const s = emptySession("s-bench");
  s.turnActive = true;
  s.busy = true;
  for (let i = 0; i < items - 1; i++) {
    s.items.push({
      kind: i % 4 === 0 ? "user" : "assistant",
      text: `第 ${i} 条消息内容，包含一些常见的中文长度。`,
      ts: i,
    });
  }
  s.items.push({ kind: "assistant", text: "", ts: items, streaming: true });
  return s;
}

function chunk(text: string): AgentEvent {
  return { type: "assistant.chunk", text };
}

describe("applyEvent 流式 chunk（当前实现：每 chunk O(items) 拷贝）", () => {
  bench(
    "500 items 会话 × 200 chunks（单回合累计文本 40KB）",
    () => {
      let s = seedSession(500);
      for (let i = 0; i < 200; i++) s = applyEvent(s, chunk("这是流式增量文本片段，约 40 个 UTF-8 字符的长度。"));
    },
    { time: 800 },
  );
  bench(
    "2000 items 会话 × 200 chunks（长会话形态）",
    () => {
      let s = seedSession(2000);
      for (let i = 0; i < 200; i++) s = applyEvent(s, chunk("这是流式增量文本片段，约 40 个 UTF-8 字符的长度。"));
    },
    { time: 800 },
  );
});

describe("buildTimeline（每事件失效重算）", () => {
  const s = seedSession(1000);
  for (let i = 0; i < 50; i++) {
    s.tools[`t-${i}`] = {
      id: `t-${i}`,
      title: `工具 ${i}`,
      kind: "edit",
      status: "completed",
      startedAt: i,
      updatedAt: i,
      content: [],
    };
    s.toolOrder.push(`t-${i}`);
  }
  bench(
    "1000 items + 50 tools",
    () => {
      buildTimeline(s, true);
    },
    { time: 500 },
  );
});

describe("Markdown 流式重解析（每 chunk 全文重跑）", () => {
  const md = (n: number): string => {
    const parts: string[] = [];
    for (let i = 0; i < n; i++) {
      parts.push(`段落 **${i}**：说明文字若干，用于模拟真实会话里的累积文本。\n`);
      if (i % 10 === 0) parts.push("```ts\nconst x = 1;\nfunction f() { return x * 2; }\n```\n");
    }
    return parts.join("");
  };
  bench(
    "5KB 累积文本",
    () => {
      renderMarkdown(md(40));
    },
    { time: 600 },
  );
  bench(
    "50KB 累积文本",
    () => {
      renderMarkdown(md(400));
    },
    { time: 800 },
  );
});
