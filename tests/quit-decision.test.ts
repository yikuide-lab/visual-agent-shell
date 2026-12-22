import { describe, expect, it, vi } from "vitest";
import { createQuitDecider, type QuitDecisionTransport } from "../src/main/quit-decision";

/**
 *
 * 那次事故的根因是：主进程 preventDefault 后**依赖渲染端必应答**，
 * 结果 dist-renderer 未重建 / bootstrap 未订阅 / flushArchives 挂起时窗口卡死 60s。
 * 这里把「绝不死等」锁成可回归的契约。
 */

function transport(over: Partial<QuitDecisionTransport> = {}): QuitDecisionTransport {
  return {
    isRendererReachable: () => true,
    sendRequest: () => {},
    ...over,
  };
}

describe("退出确认决策：绝不死等", () => {
  it("渲染端应答 proceed=true → 放行", async () => {
    const decider = createQuitDecider(transport());
    const p = decider.request(1000);
    decider.onDecision(true);
    await expect(p).resolves.toBe(true);
  });

  it("渲染端应答 proceed=false → 取消关窗", async () => {
    const decider = createQuitDecider(transport());
    const p = decider.request(1000);
    decider.onDecision(false);
    await expect(p).resolves.toBe(false);
  });

  it("渲染端永不应答 → 到点默认放行（核心回归：不能卡死）", async () => {
    vi.useFakeTimers();
    try {
      const decider = createQuitDecider(transport());
      const p = decider.request(30_000);
      let settled = false;
      void p.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(settled).toBe(false); // 未到点不放行
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true); // 到点必放行
      await expect(p).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("窗口已销毁（渲染端不可达）→ 立即放行，不等也不发请求", async () => {
    const sendRequest = vi.fn();
    const decider = createQuitDecider(transport({ isRendererReachable: () => false, sendRequest }));
    await expect(decider.request(30_000)).resolves.toBe(true);
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("sendRequest 抛错 → 当作不可达，立即放行", async () => {
    const decider = createQuitDecider(
      transport({
        sendRequest: () => {
          throw new Error("webContents 已销毁");
        },
      }),
    );
    await expect(decider.request(30_000)).resolves.toBe(true);
  });
});

describe("退出确认决策：可重入", () => {
  it("重复请求复用同一个在途 Promise，不叠加确认弹窗", async () => {
    const sendRequest = vi.fn();
    const decider = createQuitDecider(transport({ sendRequest }));
    const a = decider.request(1000);
    const b = decider.request(1000);
    expect(a).toBe(b); // 同一在途请求
    expect(sendRequest).toHaveBeenCalledTimes(1); // 只发一次，不会弹两个确认框
    decider.onDecision(true);
    await expect(Promise.all([a, b])).resolves.toEqual([true, true]);
  });

  it("上一轮结束后可再次请求（awaiting 卡死后仍能重入）", async () => {
    vi.useFakeTimers();
    try {
      const decider = createQuitDecider(transport());
      const first = decider.request(1000);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(first).resolves.toBe(true);

      const second = decider.request(1000);
      decider.onDecision(false);
      await expect(second).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("迟到/多余的 decision 幂等丢弃，不影响后续请求", async () => {
    const decider = createQuitDecider(transport());
    decider.onDecision(false); // 无在途请求：安全丢弃
    const p = decider.request(1000);
    decider.onDecision(true);
    decider.onDecision(false); // 已结束：不再改变结果
    await expect(p).resolves.toBe(true);
  });
});