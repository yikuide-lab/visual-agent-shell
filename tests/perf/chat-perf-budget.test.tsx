// @vitest-environment jsdom
import { describe, expect, it, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { ChatView } from "../../src/renderer/components/ChatView";
import { useStore, type SessionState } from "../../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "../helpers";

afterEach(() => cleanup());

function makeSyntheticSession(count: number): SessionState {
  const items: SessionState["items"] = [];
  for (let i = 0; i < count; i++) {
    items.push({
      kind: i % 2 === 0 ? "user" : "assistant",
      text: i % 2 === 0 ? `问题 #${i}：请分析模块 ${i % 12} 的变更影响。` : `第 ${i} 轮回复：已完成检查并验证通过。`,
      ts: 1_700_000_000_000 + i * 1000,
    });
  }
  return {
    meta: {
      id: "perf-sess",
      title: "合成性能基准会话",
      kernel: "claude",
      cwd: "/tmp/perf",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_500_000,
      running: false,
    },
    items,
    notices: [],
    autoAllowed: [],
    subagents: [],
    tools: {},
    toolOrder: [],
    plan: [],
    permissions: [],
    models: [],
    modes: [],
    busy: false,
    closed: false,
    rawLog: [],
    checkpoints: [],
    workflow: { runOrder: [], runs: {}, gates: [] },
  } as unknown as SessionState;
}

describe("ChatView render performance budget ", () => {
  it("mounts 500-message synthetic session within regression budget", () => {
    const sess = makeSyntheticSession(500);
    useStore.setState({
      settings: DEFAULT_SETTINGS_FOR_TEST,
      sessions: { [sess.meta.id]: sess },
      sessionOrder: [sess.meta.id],
      activeSessionId: sess.meta.id,
      kernels: [],
    });

    const t0 = performance.now();
    const { container } = render(<ChatView session={sess} />);
    const elapsedMs = performance.now() - t0;

    expect(container.textContent).toContain("问题 #498");
    expect(container.textContent).toContain("第 499 轮回复");
    expect(elapsedMs).toBeLessThan(2500);
  });

  it("bounds mounted DOM rows for 2000-message session and isolates streaming updates", () => {
    const sess = makeSyntheticSession(2000);
    // 最后一条改为流式输出中
    sess.items[sess.items.length - 1] = {
      ...sess.items[sess.items.length - 1],
      streaming: true,
    };
    useStore.setState({
      settings: DEFAULT_SETTINGS_FOR_TEST,
      sessions: { [sess.meta.id]: sess },
      sessionOrder: [sess.meta.id],
      activeSessionId: sess.meta.id,
      kernels: [],
    });

    const tMount = performance.now();
    const { container, rerender } = render(<ChatView session={sess} />);
    const mountMs = performance.now() - tMount;

    // 窗口化：2000 条消息仅挂载末尾 WINDOW_CHUNK（60）条 DOM，避免全量 DOM 爆炸
    const renderedRows = container.querySelectorAll(".msg-row").length;
    expect(renderedRows).toBeGreaterThan(0);
    expect(renderedRows).toBeLessThanOrEqual(65);
    expect(container.querySelector(".timeline-spacer")).toBeTruthy();
    expect(mountMs).toBeLessThan(2500);

    // 连续 20 次流式追加 token：历史行由 React.memo 隔离，总耗时应保持在低预算内
    const tStream = performance.now();
    let cur = sess;
    for (let i = 1; i <= 20; i++) {
      const nextItems = cur.items.slice();
      const last = nextItems[nextItems.length - 1];
      nextItems[nextItems.length - 1] = { ...last, text: `${last.text} chunk-${i}` };
      cur = { ...cur, items: nextItems };
      rerender(<ChatView session={cur} />);
    }
    // 流结束时应立即冲刷最终文本（含尾沿节流的最后一块）
    const doneItems = cur.items.slice();
    doneItems[doneItems.length - 1] = { ...doneItems[doneItems.length - 1], streaming: false };
    rerender(<ChatView session={{ ...cur, items: doneItems }} />);
    const streamMs = performance.now() - tStream;
    expect(container.textContent).toContain("chunk-20");
    expect(streamMs).toBeLessThan(2000);
  });
});
