// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { VasAgentPanel } from "../src/renderer/components/VasAgentPanel";
import { useStore } from "../src/renderer/store";
import type { DesktopBridge } from "../src/shared/bridge";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: {
      ...({} as DesktopBridge),
      vasAgentHistory: async () => ({ messages: [] }),
      vasAgentHistoryAll: async () => ({
        threads: [
          {
            threadKey: "chat",
            mode: "chat",
            messages: [
              { role: "user" as const, content: "旧讨论关键词甲" },
              { role: "assistant" as const, content: "回复关键词甲" },
            ],
          },
        ],
      }),
      vasAgentReset: async () => ({ ok: true as const }),
      workflowModelRoutes: async () => ({
        routes: [
          { value: "mock/model", label: "mock/model" },
          { value: "openai/gpt-4.1", label: "openai/gpt-4.1" },
        ],
      }),
      vasAgentChat: async ({ text }) => ({
        ok: true as const,
        reply: `echo:${text}`,
        model: "mock/model",
        messages: [
          { role: "user" as const, content: text },
          { role: "assistant" as const, content: `echo:${text}` },
        ],
      }),
      ...bridge,
    } as DesktopBridge,
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      vasAgent: { defaultModel: "mock/model" },
    },
    vasAgentOpen: true,
    appNotices: [],
    updateSettings: async (patch) => {
      const cur = useStore.getState().settings ?? DEFAULT_SETTINGS_FOR_TEST;
      useStore.setState({
        settings: {
          ...cur,
          ...patch,
          vasAgent: patch.vasAgent !== undefined ? patch.vasAgent : cur.vasAgent,
        },
      });
    },
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  Element.prototype.scrollTo = vi.fn() as unknown as typeof Element.prototype.scrollTo;
});

afterEach(() => {
  cleanup();
  useStore.setState({ vasAgentOpen: false, bridge: null });
});

describe("VasAgentPanel", () => {
  it("打开时渲染模式切换与输入框", () => {
    seed();
    render(<VasAgentPanel />);
    expect(screen.getByTestId("vas-agent-panel")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-skills")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-mode-bind")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-mode-scan")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-mode-tune")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-mode-agents")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-input")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-personality-select")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-model-select")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-subagents")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-history-toolbar")).toBeTruthy();
    const modeLabels: Array<[string, string]> = [
      ["vas-agent-mode-chat", "讨论咨询"],
      ["vas-agent-mode-bind", "绑定协助"],
      ["vas-agent-mode-scan", "项目巡检"],
      ["vas-agent-mode-tune", "界面微调"],
      ["vas-agent-mode-agents", "子代理"],
    ];
    for (const [testId, name] of modeLabels) {
      const tab = screen.getByTestId(testId);
      expect(tab.querySelector("svg")).toBeTruthy();
      expect(tab.getAttribute("aria-label")).toBe(name);
      const title = tab.getAttribute("title") ?? "";
      expect(title.startsWith(`${name} — `)).toBe(true);
      expect(title.length).toBeGreaterThan(name.length + 3);
      expect(tab.textContent?.trim() ?? "").toBe("");
    }
    expect(screen.getByTestId("vas-agent-skill-arc-title").textContent).toBe("讨论咨询");
    expect(screen.getByTestId("vas-agent-skill-config")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-skills").textContent).toMatch(/技能/);
    expect(screen.getByTestId("vas-agent-model-row").textContent).toMatch(/模型/);
    expect(screen.getByTestId("vas-agent-personality").textContent).toMatch(/人设/);

    const chips = screen.getByTestId("vas-agent-chips");
    expect(chips.querySelectorAll(".vas-agent-chip-arrow").length).toBe(3);
    expect(screen.getByTestId("vas-agent-chip-0").textContent).toMatch(/帮我梳理这个方案的目标和约束/);
    fireEvent.click(screen.getByTestId("vas-agent-chips-rotate"));
    expect(screen.getByTestId("vas-agent-chip-0").textContent).toMatch(
      /根据套餐意愿创建文案、开发、调研子代理/,
    );
    fireEvent.click(screen.getByTestId("vas-agent-mode-bind"));
    expect(screen.getByTestId("vas-agent-skill-arc-title").textContent).toBe("绑定协助");
    expect(screen.getByTestId("vas-agent-chip-0").textContent).toMatch(/根据套餐意愿建议绑定/);
  });

  it("可确认子代理提案并写回 settings", async () => {
    seed({
      vasAgentChat: async () => ({
        ok: true as const,
        reply:
          '提案\n```json\n{"subAgents":[{"id":"sub-copy","name":"文案子代理","rolePrompt":"写简洁文案","preferredModel":"openai/gpt-4.1","tags":["writing"]}],"mode":"merge"}\n```',
        model: "mock/model",
        messages: [
          { role: "user" as const, content: "创建子代理" },
          {
            role: "assistant" as const,
            content:
              '提案\n```json\n{"subAgents":[{"id":"sub-copy","name":"文案子代理","rolePrompt":"写简洁文案","preferredModel":"openai/gpt-4.1","tags":["writing"]}],"mode":"merge"}\n```',
          },
        ],
      }),
    });
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-mode-agents"));
    fireEvent.change(screen.getByTestId("vas-agent-input"), {
      target: { value: "创建子代理" },
    });
    fireEvent.click(screen.getByTestId("vas-agent-send"));
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-subagent-proposal")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("vas-agent-subagent-apply"));
    await waitFor(() => {
      const agents = useStore.getState().settings?.vasAgent?.subAgents ?? [];
      expect(agents.some((a) => a.name === "文案子代理")).toBe(true);
    });
  });

  it("全局搜索可命中历史线程", async () => {
    seed();
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-history-search-toggle"));
    fireEvent.change(screen.getByTestId("vas-agent-history-search-input"), {
      target: { value: "关键词甲" },
    });
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-search-hit-0")).toBeTruthy();
    });
  });

  it("消息不足时展开历史禁用并说明原因", async () => {
    const few = Array.from({ length: 4 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `short-${i}`,
    }));
    seed({
      vasAgentHistory: async () => ({ messages: few }),
    });
    render(<VasAgentPanel />);
    await waitFor(() => {
      expect(screen.getByText("short-0")).toBeTruthy();
    });
    const collapseBtn = screen.getByTestId("vas-agent-history-collapse") as HTMLButtonElement;
    expect(collapseBtn.disabled).toBe(true);
    const tip = "消息不超过 4 条时无需展开或卷起历史";
    expect(collapseBtn.getAttribute("title")).toBe(tip);
    expect(collapseBtn.getAttribute("aria-label")).toBe(tip);
    expect(screen.getByTestId("vas-agent-history-collapse-wrap").getAttribute("title")).toBe(tip);
    expect(screen.queryByTestId("vas-agent-history-folded")).toBeNull();
  });

  it("长历史默认卷起，可展开并持久化偏好", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `msg-${i}`,
    }));
    localStorage.removeItem("vas.agent.historyCollapsed");
    seed({
      vasAgentHistory: async () => ({ messages: many }),
    });
    const { unmount } = render(<VasAgentPanel />);
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-history-folded")).toBeTruthy();
    });
    expect(screen.queryByText("msg-0")).toBeNull();
    expect(screen.getByText("msg-7")).toBeTruthy();
    const collapseBtn = screen.getByTestId("vas-agent-history-collapse") as HTMLButtonElement;
    expect(collapseBtn.disabled).toBe(false);
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("false");
    expect(collapseBtn.getAttribute("title")).toBe("展开历史");
    fireEvent.click(collapseBtn);
    await waitFor(() => {
      expect(screen.getByText("msg-0")).toBeTruthy();
      expect(screen.queryByTestId("vas-agent-history-folded")).toBeNull();
    });
    expect(localStorage.getItem("vas.agent.historyCollapsed")).toBe("0");
    expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(collapseBtn);
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-history-folded")).toBeTruthy();
      expect(screen.queryByText("msg-0")).toBeNull();
    });
    expect(localStorage.getItem("vas.agent.historyCollapsed")).toBe("1");
    unmount();
    render(<VasAgentPanel />);
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-history-folded")).toBeTruthy();
    });
    expect(screen.queryByText("msg-0")).toBeNull();
  });

  it("点击卷起条可展开历史", async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `fold-${i}`,
    }));
    localStorage.setItem("vas.agent.historyCollapsed", "1");
    seed({
      vasAgentHistory: async () => ({ messages: many }),
    });
    render(<VasAgentPanel />);
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-history-folded")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("vas-agent-history-folded"));
    await waitFor(() => {
      expect(screen.getByText("fold-0")).toBeTruthy();
      expect(localStorage.getItem("vas.agent.historyCollapsed")).toBe("0");
    });
  });

  it("侧栏可切换模型并写回 vasAgent.defaultModel", async () => {
    seed();
    render(<VasAgentPanel />);
    const sel = screen.getByTestId("vas-agent-model-select") as HTMLSelectElement;
    await waitFor(() => {
      expect([...sel.options].some((o) => o.value === "openai/gpt-4.1")).toBe(true);
    });
    fireEvent.change(sel, { target: { value: "openai/gpt-4.1" } });
    await waitFor(() => {
      expect(useStore.getState().settings?.vasAgent?.defaultModel).toBe("openai/gpt-4.1");
    });
  });

  it("可打开新建个性编辑器", () => {
    seed();
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-personality-new"));
    expect(screen.getByTestId("vas-agent-personality-editor")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-personality-prompt")).toBeTruthy();
    expect(screen.getByTestId("vas-agent-personality-icon")).toBeTruthy();
  });

  it("可编辑已有子代理并写回；清空可选字段删除", async () => {
    seed();
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        vasAgent: {
          defaultModel: "mock/model",
          activeSubAgentId: "sub-a",
          subAgents: [
            {
              id: "sub-a",
              name: "文案子代理",
              rolePrompt: "写文案",
              icon: "✍️",
              tags: ["writing"],
              preferredModel: "openai/gpt-4.1",
              domain: "software-dev",
            },
          ],
        },
      },
    });
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-subagent-edit"));
    expect(screen.getByTestId("vas-agent-subagent-editor")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-subagent-domain")).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId("vas-agent-subagent-name"), {
      target: { value: "资深文案" },
    });
    fireEvent.change(screen.getByTestId("vas-agent-subagent-prompt"), {
      target: { value: "更简洁有力" },
    });
    fireEvent.change(screen.getByTestId("vas-agent-subagent-icon"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByTestId("vas-agent-subagent-tags"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByTestId("vas-agent-subagent-model"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByTestId("vas-agent-subagent-domain"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("vas-agent-subagent-save"));
    await waitFor(() => {
      const agents = useStore.getState().settings?.vasAgent?.subAgents ?? [];
      expect(agents).toHaveLength(1);
      expect(agents[0]).toEqual({
        id: "sub-a",
        name: "资深文案",
        rolePrompt: "更简洁有力",
      });
    });
  });

  it("子代理列表按领域 optgroup 分组；编辑器可写 domain", async () => {
    seed();
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        vasAgent: {
          defaultModel: "mock/model",
          activeSubAgentId: "sub-dev",
          subAgents: [
            { id: "sub-plain", name: "无域", rolePrompt: "x" },
            {
              id: "sub-dev",
              name: "开发",
              rolePrompt: "写代码",
              domain: "software-dev",
            },
          ],
        },
      },
    });
    render(<VasAgentPanel />);
    const select = screen.getByTestId("vas-agent-subagent-select");
    await waitFor(() => {
      const groups = select.querySelectorAll("optgroup");
      expect(groups.length).toBeGreaterThanOrEqual(2);
      expect([...groups].some((g) => g.label === "软件开发")).toBe(true);
      expect([...groups].some((g) => g.label === "未分类")).toBe(true);
    });
    fireEvent.click(screen.getByTestId("vas-agent-subagent-edit"));
    await waitFor(() => {
      expect((screen.getByTestId("vas-agent-subagent-domain") as HTMLSelectElement).value).toBe(
        "software-dev",
      );
    });
    fireEvent.change(screen.getByTestId("vas-agent-subagent-domain"), {
      target: { value: "general" },
    });
    fireEvent.click(screen.getByTestId("vas-agent-subagent-save"));
    await waitFor(() => {
      const agents = useStore.getState().settings?.vasAgent?.subAgents ?? [];
      expect(agents.find((a) => a.id === "sub-dev")?.domain).toBe("general");
      expect(agents.find((a) => a.id === "sub-plain")).not.toHaveProperty("domain");
    });
  });

  it("domainCatalogGet 失败时编辑器仍有内置领域选项", async () => {
    seed({
      domainCatalogGet: async () => {
        throw new Error("offline");
      },
    });
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-subagent-new"));
    await waitFor(() => {
      const sel = screen.getByTestId("vas-agent-subagent-domain") as HTMLSelectElement;
      const values = [...sel.options].map((o) => o.value);
      expect(values).toContain("general");
      expect(values).toContain("software-dev");
    });
  });

  it("可删除当前子代理并清空 activeSubAgentId", async () => {
    seed();
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        vasAgent: {
          defaultModel: "mock/model",
          activeSubAgentId: "sub-a",
          subAgents: [{ id: "sub-a", name: "A", rolePrompt: "a" }],
        },
      },
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-subagent-delete"));
    await waitFor(() => {
      const va = useStore.getState().settings?.vasAgent;
      expect(va?.subAgents ?? []).toHaveLength(0);
      expect(va?.activeSubAgentId).toBeUndefined();
    });
    confirmSpy.mockRestore();
  });

  it("可确认局部更新提案并写回", async () => {
    seed({
      vasAgentChat: async () => ({
        ok: true as const,
        reply:
          '更新\n```json\n{"subAgents":[{"id":"sub-a","name":"调研加强","tags":["research"]}],"mode":"merge"}\n```',
        model: "mock/model",
        messages: [
          { role: "user" as const, content: "更新子代理" },
          {
            role: "assistant" as const,
            content:
              '更新\n```json\n{"subAgents":[{"id":"sub-a","name":"调研加强","tags":["research"]}],"mode":"merge"}\n```',
          },
        ],
      }),
    });
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        vasAgent: {
          defaultModel: "mock/model",
          subAgents: [
            {
              id: "sub-a",
              name: "调研",
              rolePrompt: "先查证",
              preferredModel: "openai/gpt-4.1",
            },
          ],
        },
      },
    });
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-mode-agents"));
    fireEvent.change(screen.getByTestId("vas-agent-input"), {
      target: { value: "更新子代理名称" },
    });
    fireEvent.click(screen.getByTestId("vas-agent-send"));
    await waitFor(() => {
      expect(screen.getByTestId("vas-agent-subagent-proposal")).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("vas-agent-subagent-apply"));
    await waitFor(() => {
      const agents = useStore.getState().settings?.vasAgent?.subAgents ?? [];
      expect(agents[0]).toMatchObject({
        id: "sub-a",
        name: "调研加强",
        rolePrompt: "先查证",
        preferredModel: "openai/gpt-4.1",
        tags: ["research"],
      });
    });
  });

  it("面板标题展示当前个性 icon", () => {
    seed();
    render(<VasAgentPanel />);
    const glyph = screen.getByTestId("vas-agent-personality-glyph");
    expect(glyph.textContent).toBe("🌿");
  });

  it("发送消息后展示助手回复", async () => {
    seed();
    render(<VasAgentPanel />);
    fireEvent.change(screen.getByTestId("vas-agent-input"), {
      target: { value: "你好" },
    });
    fireEvent.click(screen.getByTestId("vas-agent-send"));
    await waitFor(() => {
      expect(screen.getByText("echo:你好")).toBeTruthy();
    });
  });

  it("关闭时不渲染", () => {
    seed();
    useStore.setState({ vasAgentOpen: false });
    const { container } = render(<VasAgentPanel />);
    expect(container.querySelector("[data-testid=vas-agent-panel]")).toBeNull();
  });

  it("点击关闭按钮将 vasAgentOpen 置为 false", () => {
    seed();
    render(<VasAgentPanel />);
    fireEvent.click(screen.getByTestId("vas-agent-close"));
    expect(useStore.getState().vasAgentOpen).toBe(false);
  });
});
