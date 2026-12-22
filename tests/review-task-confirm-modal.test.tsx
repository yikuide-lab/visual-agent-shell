/** @vitest-environment jsdom */
import { describe, expect, it, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ReviewTaskConfirmModal } from "../src/renderer/components/ReviewTaskConfirmModal";
import { emptySession, useStore } from "../src/renderer/store";

const providers = {
  p1: {
    id: "p1",
    name: "Demo",
    kind: "openai-compatible" as const,
    enabled: true,
    source: "custom" as const,
    options: { baseURL: "https://example.test", apiKey: "k" },
    models: {
      "gpt-4.1": { limit: { context: 128000 } },
      "gpt-mini": {},
    },
    defaultModelId: "gpt-4.1",
  },
};

describe("ReviewTaskConfirmModal", () => {
  beforeEach(() => {
    cleanup();
    useStore.setState({
      reviewTaskConfirm: {
        prompt: "review当前项目",
        sessionId: "sess-1",
      },
      kernels: [
        {
          kernel: "pi",
          label: "pi",
          available: true,
          protocol: "pi-rpc",
          defaultCommand: "pi",
        },
        {
          kernel: "claude",
          label: "Claude Code",
          available: true,
          protocol: "claude-stream",
          defaultCommand: "claude",
        },
        {
          kernel: "workflow",
          label: "Workflow",
          available: true,
          protocol: "workflow-acp",
          defaultCommand: "node",
        },
      ],
      settings: {
        defaultKernel: "pi",
        kernels: {
          pi: { model: "p1/gpt-4.1", provider: "p1" },
          claude: { model: "sonnet", provider: "p1" },
        },
        providers,
      } as never,
      sessions: {},
      confirmReviewTaskAndRun: vi.fn(async () => true),
      closeReviewTaskConfirm: vi.fn(() => {
        useStore.setState({ reviewTaskConfirm: null });
      }),
    } as never);
  });

  it("展示确认 UI，默认 kernel/model，确认回调", async () => {
    const confirm = vi.fn(async () => true);
    useStore.setState({ confirmReviewTaskAndRun: confirm } as never);

    render(<ReviewTaskConfirmModal />);
    expect(screen.getByTestId("review-task-confirm-modal")).toBeTruthy();
    expect(screen.getByTestId("review-task-prompt").textContent).toContain("review当前项目");

    const kernelBtn = screen.getByTestId("review-task-kernel");
    expect(kernelBtn.getAttribute("data-value")).toBe("pi");
    expect(kernelBtn.tagName).toBe("BUTTON");

    const modelBtn = screen.getByTestId("review-task-model");
    expect(modelBtn.tagName).toBe("BUTTON");
    expect(modelBtn.getAttribute("data-value")).toBe("p1/gpt-4.1");

    fireEvent.click(kernelBtn);
    const claudeOpt = await screen.findByRole("option", { name: /Claude Code/i });
    fireEvent.click(claudeOpt);
    await waitFor(() => {
      expect(screen.getByTestId("review-task-kernel").getAttribute("data-value")).toBe("claude");
      expect(screen.getByTestId("review-task-model").getAttribute("data-value")).toBe("sonnet");
    });

    fireEvent.click(screen.getByTestId("review-task-confirm"));
    await waitFor(() => {
      expect(confirm).toHaveBeenCalledWith({ kernel: "claude", model: "sonnet" });
    });
  });

  it("选 pi 时模型胶囊菜单含绑定套餐路由", async () => {
    render(<ReviewTaskConfirmModal />);
    const modelBtn = screen.getByTestId("review-task-model");
    expect(modelBtn.tagName).toBe("BUTTON");
    fireEvent.click(modelBtn);
    const menu = await screen.findByTestId("review-task-model-menu");
    const labels = [...menu.querySelectorAll("[role='option']")].map((el) => el.textContent ?? "");
    expect(labels.some((t) => t.includes("p1/gpt-4.1") || t.includes("Demo / gpt-4.1"))).toBe(true);
    expect(labels.some((t) => t.includes("gpt-mini"))).toBe(true);
    expect(screen.queryByTestId("review-task-model-empty")).toBeNull();
  });

  it("pi 未绑定套餐时回退展示可用套餐路由", async () => {
    useStore.setState({
      settings: {
        defaultKernel: "pi",
        kernels: { pi: {} },
        providers,
      } as never,
    } as never);
    render(<ReviewTaskConfirmModal />);
    const modelBtn = screen.getByTestId("review-task-model");
    expect(modelBtn.tagName).toBe("BUTTON");
    expect(screen.queryByTestId("review-task-model-empty")).toBeNull();
    fireEvent.click(modelBtn);
    const menu = await screen.findByTestId("review-task-model-menu");
    expect(menu.textContent).toMatch(/gpt-4\.1|gpt-mini/);
  });

  it("运行中内核上报的模型实时刷新到模型列表", async () => {
    const liveSession = emptySession("live-pi");
    liveSession.meta.kernel = "pi";
    liveSession.closed = false;
    liveSession.models = [{ id: "live-pi-model", name: "Live pi model" }];
    liveSession.currentModel = "live-current";
    useStore.setState({ sessions: { "live-pi": liveSession } } as never);

    render(<ReviewTaskConfirmModal />);
    fireEvent.click(screen.getByTestId("review-task-model"));
    const menu = await screen.findByTestId("review-task-model-menu");
    expect(menu.textContent).toContain("Live pi model");

    liveSession.models = [{ id: "live-pi-model-2", name: "Live pi model 2" }];
    liveSession.currentModel = "live-current-2";
    useStore.setState({ sessions: { "live-pi": { ...liveSession } } } as never);
    await waitFor(() => {
      expect(screen.getByTestId("review-task-model-menu").textContent).toContain("Live pi model 2");
    });
  });

  it("无套餐时显示空态提示并可手填", () => {
    useStore.setState({
      settings: {
        defaultKernel: "pi",
        kernels: { pi: {} },
        providers: {},
      } as never,
    } as never);
    render(<ReviewTaskConfirmModal />);
    const modelInput = screen.getByTestId("review-task-model") as HTMLInputElement;
    expect(modelInput.tagName).toBe("INPUT");
    expect(screen.getByTestId("review-task-model-empty").textContent).toContain("请先在设置中配置模型套餐");
  });

  it("取消关闭弹窗", () => {
    render(<ReviewTaskConfirmModal />);
    fireEvent.click(screen.getByTestId("review-task-cancel"));
    expect(useStore.getState().reviewTaskConfirm).toBeNull();
  });

  it("无 pending 时不渲染", () => {
    useStore.setState({ reviewTaskConfirm: null } as never);
    const { container } = render(<ReviewTaskConfirmModal />);
    expect(container.querySelector("[data-testid='review-task-confirm-modal']")).toBeNull();
  });
});
