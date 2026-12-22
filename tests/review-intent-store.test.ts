// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptySession, emptyWorkflow, useStore } from "../src/renderer/store";
import type { DesktopBridge } from "../src/shared/bridge";

function seed(kernel: "workflow" | "claude", sessionPrompt = vi.fn(async () => ({ ok: true as const }))) {
  const s = emptySession("s1");
  s.meta.kernel = kernel;
  s.meta.cwd = "/tmp";
  s.workflow = emptyWorkflow();
  useStore.setState({
    bridge: { sessionPrompt } as unknown as DesktopBridge,
    sessions: { s1: s },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
    reviewTaskConfirm: null,
    appNotices: [],
  } as never);
  return sessionPrompt;
}

beforeEach(() => {
  useStore.setState({ reviewTaskConfirm: null, appNotices: [] } as never);
});

describe("review intent 统一拦截（store send 路径）", () => {
  it("workflow 内核 + review 意图：sendMessage 打开确认，不调用 sessionPrompt", async () => {
    const prompt = seed("workflow");
    const ok = await useStore.getState().sendMessage("review当前项目");
    expect(ok).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    expect(useStore.getState().reviewTaskConfirm).toMatchObject({
      prompt: "review当前项目",
      sessionId: "s1",
    });
  });

  it("workflow 内核 + review 意图：sendText 同样打开确认", async () => {
    const prompt = seed("workflow");
    await useStore.getState().sendText("检查 src/main.ts");
    expect(prompt).not.toHaveBeenCalled();
    expect(useStore.getState().reviewTaskConfirm?.prompt).toBe("检查 src/main.ts");
  });

  it("非 workflow 内核不拦截", async () => {
    const prompt = seed("claude");
    await useStore.getState().sendMessage("review当前项目");
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(useStore.getState().reviewTaskConfirm).toBeNull();
  });

  it("skipReviewConfirm：内部自动化可绕过确认", async () => {
    const prompt = seed("workflow");
    await useStore.getState().sendMessage("review当前项目", undefined, {
      skipReviewConfirm: true,
    });
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(useStore.getState().reviewTaskConfirm).toBeNull();
  });

  it("带附件保持历史行为，不拦截", async () => {
    const prompt = seed("workflow");
    await useStore.getState().sendMessage("review当前项目", [
      { path: "a.md", content: "context" },
    ]);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(useStore.getState().reviewTaskConfirm).toBeNull();
  });
});
