// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { App } from "../src/renderer/App";
import { useStore, emptySession } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** 欢迎页：原先「开始会话」对话框（目录/内核/继续），工作流等其余项点选后再显现。 */

const KERNELS = [
  { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
  { kernel: "pi", label: "Pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
  { kernel: "qwen", label: "Qwen", protocol: "qwen-rpc", available: true, defaultCommand: "qwen" },
  { kernel: "claude", label: "Claude", protocol: "claude-stream", available: true, defaultCommand: "claude" },
  { kernel: "opencode", label: "OpenCode", protocol: "acp", available: true, defaultCommand: "opencode" },
  { kernel: "kimi", label: "Kimi CLI", protocol: "acp", available: false, defaultCommand: "kimi", hint: "未安装" },
] as never;

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    appVersion: "0.1.0",
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      ui: { ...DEFAULT_SETTINGS_FOR_TEST.ui, studyModule: true },
      recentProjects: [
        { path: "/tmp/proj-a", lastOpenedAt: 1 },
        { path: "/tmp/proj-b", lastOpenedAt: 2 },
      ],
      activeProjectPath: "/tmp/proj-a",
    },
    kernels: KERNELS,
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    archives: [],
    dashboardOpen: false,
    marketOpen: false,
    settingsOpen: false,
    terminalOpen: false,
    paletteOpen: false,
    terminals: {},
    creating: false,
    appNotices: [],
    sessionMorph: {},
    pendingMorphPatch: null,
    workflowOpen: false,
    knowledgeOpen: false,
    studyHomeOpen: false,
    studyReader: {
      paths: [],
      jobIds: [],
      activePath: null,
      docId: null,
      identifier: null,
    },
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useStore.setState({ draftKernel: null, draftLlmModel: "" });
});

describe("开始会话对话框（EmptyWelcome）", () => {
  it("一打开就是原先 Start a session 对话框：标题 + 目录/内核 + 开始按钮", () => {
    seed();
    render(<App />);
    const dialog = screen.getByTestId("welcome-compose");
    expect(dialog.className).toContain("welcome-dialog");
    expect(dialog.querySelector("h1")?.textContent).toMatch(/开始会话|Start a session/);
    expect(document.querySelector(".welcome-form")).toBeTruthy();
    expect(screen.getByTestId("welcome-confirm-start").textContent).toMatch(/开始会话|Start a session/);
    expect(screen.getByTestId("welcome-panel-chat")).toBeTruthy();
    expect(screen.queryByTestId("welcome-panel-workflow")).toBeNull();
    expect(screen.queryByTestId("welcome-gate")).toBeNull();
    expect(screen.queryByTestId("app-sidebar")).toBeNull();
    expect(screen.getByTestId("welcome-language")).toBeTruthy();
    expect(screen.queryByTestId("statusbar-language")).toBeNull();
    expect(screen.getByTestId("welcome-open-help")).toBeTruthy();
  });

  it("欢迎页打开使用帮助，读完后回到开始会话", async () => {
    seed();
    render(<App />);
    fireEvent.click(screen.getByTestId("welcome-open-help"));
    const page = await screen.findByTestId("help-page");
    expect(page.querySelector("h1")?.textContent).toMatch(/使用帮助/);
    expect(page.textContent).toContain("配置自己的套餐");
    expect(page.textContent).toContain("npm install -g @earendil-works/pi-coding-agent");
    expect(page.textContent).toContain("https://awf.seedwill.com");
    expect(screen.queryByTestId("welcome-compose")).toBeNull();
    fireEvent.click(screen.getByTestId("help-close"));
    expect(screen.getByTestId("welcome-compose")).toBeTruthy();
    expect(screen.queryByTestId("help-page")).toBeNull();
  });

  it("欢迎页语言下拉可切换 locale，无需打开设置模态", async () => {
    const settingsSet = vi.fn(async (patch: Parameters<NonNullable<DesktopBridge["settingsSet"]>>[0]) => ({
      ...DEFAULT_SETTINGS_FOR_TEST,
      ...useStore.getState().settings!,
      ...patch,
      ui: { ...useStore.getState().settings!.ui, ...patch.ui },
    }));
    seed({ settingsSet });
    render(<App />);
    fireEvent.change(screen.getByTestId("welcome-language"), { target: { value: "en" } });
    await waitFor(() => expect(useStore.getState().settings?.ui.language).toBe("en"));
    expect(settingsSet).toHaveBeenCalledWith(
      expect.objectContaining({ ui: expect.objectContaining({ language: "en" }) }),
    );
    expect(document.documentElement.lang).toBe("en");
    expect(screen.getByTestId("welcome-compose").querySelector("h1")?.textContent).toBe("Start a session");
  });

  it("继续区：最近会话按活动排序（live+归档合并），点击恢复对应会话", async () => {
    const openArchive = vi.fn(async () => {});
    seed();
    const now = Date.now();
    const s1 = emptySession("s-live");
    s1.meta = { ...s1.meta, kernel: "pi", cwd: "/tmp/proj-a", title: "重构收尾", lastActiveAt: now - 1000 };
    useStore.setState({
      openArchive,
      sessions: { "s-live": s1 },
      sessionOrder: ["s-live"],
      archives: [
        {
          sessionId: "a1", kernel: "pi", cwd: "/tmp/proj-b", title: "部署复盘",
          createdAt: 1, lastActiveAt: now - 100_000, archivedAt: now - 100_000, itemCount: 8,
        } as never,
      ],
    });
    render(<App />);
    const rows = Array.from(document.querySelectorAll(".welcome-recent-row"));
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("重构收尾");
    expect(rows[1].textContent).toContain("部署复盘");
    expect(rows[1].textContent).toContain("归档");
    fireEvent.click(rows[1]);
    await waitFor(() => expect(openArchive).toHaveBeenCalledWith("a1"));
    fireEvent.click(rows[0]);
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("s-live"));
  });

  it("自建表单：目录/内核/模型就地选择，开始会话带全参数", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    seed({ sessionCreate: create });
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        recentProjects: [
          { path: "/tmp/proj-a", lastOpenedAt: 1 },
          { path: "/tmp/proj-b", lastOpenedAt: 2 },
        ],
        activeProjectPath: "/tmp/proj-b",
        kernels: { qwen: { provider: "p1" } },
        providers: {
          p1: {
            id: "p1", name: "P1", kind: "openai-compatible", enabled: true, source: "custom",
            models: { "qwen-max": { limit: { context: 128000 } }, "qwen-plus": {} },
          } as never,
        },
      },
    });
    render(<App />);
    const dialog = document.querySelector(".welcome-dialog");
    expect(dialog?.querySelector(".welcome-dialog-actions .btn-primary")?.textContent).toMatch(/开始会话/);
    expect((screen.getByTitle(/浏览选择目录/) as HTMLElement).parentElement?.querySelector("select")?.value).toBe(
      "/tmp/proj-b",
    );
    fireEvent.click(document.querySelector(".welcome-kernel-select .kernel-select") as HTMLElement);
    const optionLabels = Array.from(document.querySelectorAll(".kernel-chip-option")).map((c) => c.textContent ?? "");
    expect(optionLabels.some((l) => l.includes("Mock"))).toBe(false);
    expect(optionLabels.some((l) => l.includes("Qwen"))).toBe(true);
    fireEvent.click(screen.getByRole("option", { name: /Qwen/ }));
    const modelSel = Array.from(document.querySelectorAll(".welcome-form select")).find((el) =>
      Array.from((el as HTMLSelectElement).options).some((o) => o.value === "qwen-max"),
    ) as HTMLSelectElement;
    expect(modelSel).toBeTruthy();
    fireEvent.change(modelSel, { target: { value: "qwen-max" } });
    fireEvent.click(screen.getByTestId("welcome-confirm-start"));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ kernel: "qwen", cwd: "/tmp/proj-b", model: "qwen-max" })),
    );
  });

  it("pi 绑定套餐时展示该套餐模型下拉（providerId/modelId）", async () => {
    seed();
    useStore.setState({
      draftKernel: "pi",
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        defaultKernel: "pi",
        kernels: { pi: { provider: "p1" } } as never,
        providers: {
          p1: {
            id: "p1",
            name: "P1",
            kind: "openai-compatible",
            enabled: true,
            source: "custom",
            options: { baseURL: "https://example.test", apiKey: "k" },
            models: { "glm-5.3": {} },
            defaultModelId: "glm-5.3",
          } as never,
          p2: {
            id: "p2",
            name: "P2",
            kind: "openai-compatible",
            enabled: true,
            source: "custom",
            options: { baseURL: "https://other.test", apiKey: "k2" },
            models: { "other-model": {} },
            defaultModelId: "other-model",
          } as never,
        },
      },
    });
    render(<App />);
    await waitFor(() => {
      const modelSel = Array.from(document.querySelectorAll("select.welcome-select")).find((el) =>
        Array.from((el as HTMLSelectElement).options).some((o) => o.value === "p1/glm-5.3"),
      ) as HTMLSelectElement | undefined;
      expect(modelSel).toBeTruthy();
      expect([...modelSel!.options].map((o) => o.value)).not.toContain("p2/other-model");
    });
    expect(screen.queryByTestId("welcome-chat-template")).toBeNull();
  });

  it("pi 未绑定套餐时回退展示全部可用套餐路由", async () => {
    seed();
    useStore.setState({
      draftKernel: "pi",
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        defaultKernel: "pi",
        kernels: { pi: {} } as never,
        providers: {
          p1: {
            id: "p1",
            name: "P1",
            kind: "openai-compatible",
            enabled: true,
            source: "custom",
            options: { baseURL: "https://example.test", apiKey: "k" },
            models: { "glm-5.3": {} },
            defaultModelId: "glm-5.3",
          } as never,
          p2: {
            id: "p2",
            name: "P2",
            kind: "openai-compatible",
            enabled: true,
            source: "custom",
            options: { baseURL: "https://other.test", apiKey: "k2" },
            models: { "other-model": {} },
            defaultModelId: "other-model",
          } as never,
        },
      },
    });
    render(<App />);
    await waitFor(() => {
      const modelSel = Array.from(document.querySelectorAll("select.welcome-select")).find((el) =>
        Array.from((el as HTMLSelectElement).options).some((o) => o.value === "p1/glm-5.3"),
      ) as HTMLSelectElement | undefined;
      expect(modelSel).toBeTruthy();
      expect([...modelSel!.options].map((o) => o.value)).toEqual(
        expect.arrayContaining(["p1/glm-5.3", "p2/other-model"]),
      );
    });
    expect(screen.queryByText("请先在设置中配置模型套餐")).toBeNull();
  });

  it("kind 不匹配时不展开绑定套餐模型，但仍有 Claude 族下拉", async () => {
    seed();
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        kernels: { claude: { provider: "p1" } } as never,
        providers: {
          p1: {
            id: "p1", name: "P1", kind: "openai-compatible", enabled: true, source: "custom",
            options: { baseURL: "https://example.test", apiKey: "k" },
            models: { "glm-5.3": {} },
          } as never,
        },
      },
    });
    render(<App />);
    fireEvent.click(document.querySelector(".welcome-kernel-select .kernel-select") as HTMLElement);
    fireEvent.click(screen.getByRole("option", { name: /Claude/ }));
    await waitFor(() => expect(screen.getByTestId("welcome-panel-chat")).toBeTruthy());
    const modelSel = Array.from(document.querySelectorAll("select.welcome-select")).find((el) =>
      Array.from((el as HTMLSelectElement).options).some((o) => o.value === "sonnet"),
    ) as HTMLSelectElement | undefined;
    expect(modelSel).toBeTruthy();
    expect([...modelSel!.options].map((o) => o.value)).not.toContain("glm-5.3");
  });

  it("模式切换：带图标的互斥 tab「会话」/「工作流」，默认会话面板", async () => {
    seed();
    render(<App />);
    const modeSwitch = screen.getByTestId("welcome-mode-switch");
    expect(modeSwitch.className).toContain("welcome-seat-tabs");
    expect(modeSwitch.textContent).toMatch(/会话|Session/);
    expect(modeSwitch.textContent).toMatch(/工作流|Workflow/);
    expect(modeSwitch.textContent).toMatch(/选内核与模型|Pick agent/);
    expect(modeSwitch.textContent).toMatch(/选 YAML|Pick YAML/);
    expect(screen.getByTestId("welcome-mode-chat").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("welcome-mode-workflow").getAttribute("aria-selected")).toBe("false");
    const modalCss = readFileSync(resolve(__dirname, "../src/renderer/styles/modals.css"), "utf8");
    expect(modalCss).toMatch(/\.welcome-seat-tabs\.welcome-mode-tabs\s*\{\s*padding:\s*4px 0 0;/);
    expect(modalCss).toMatch(
      /\.welcome-seat-tab\.welcome-mode-tab\.active::before,\s*\.welcome-seat-tab\.welcome-mode-tab\.active::after\s*\{\s*background:\s*var\(--welcome-mode-surface\);/,
    );
    expect(modalCss).toMatch(
      /\.welcome-seat-tab\.welcome-mode-tab:first-child::before,\s*\.welcome-seat-tab\.welcome-mode-tab:last-child::after\s*\{\s*display:\s*none;/,
    );
    const panelRule = modalCss.match(
      /\.welcome-seat-panel\.welcome-seat-panel--chat,\s*\.welcome-seat-panel\.welcome-seat-panel--workflow,\s*\.welcome-seat-panel\.welcome-seat-panel--study\s*\{([^}]*)\}/,
    )?.[1];
    expect(panelRule).toContain("min-height: var(--welcome-seat-panel-h, 137px)");
    expect(panelRule).toContain("overflow: visible");
    expect(panelRule).not.toMatch(/(?:^|\n)\s*height:/);
    expect(screen.getByTestId("welcome-panel-chat")).toBeTruthy();
    expect(screen.queryByTestId("welcome-panel-workflow")).toBeNull();
    expect(screen.getByTestId("welcome-mode-hint").textContent).toMatch(/会话模式|Session mode/);
    expect(screen.getByTestId("welcome-mode-study")).toBeTruthy();
    expect(modeSwitch.textContent).toMatch(/研读|Study/);
    fireEvent.click(screen.getByTestId("welcome-mode-workflow"));
    expect(screen.getByTestId("welcome-panel-workflow")).toBeTruthy();
    expect(screen.queryByTestId("welcome-panel-chat")).toBeNull();
    expect(screen.getByTestId("welcome-mode-workflow").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("welcome-mode-hint").textContent).toMatch(/工作流模式|Workflow mode/);
    expect(document.querySelector('.welcome-seat[data-mode="workflow"]')).toBeTruthy();
    const prompt = screen.getByTestId("welcome-workflow-prompt") as HTMLTextAreaElement;
    expect(prompt.tagName).toBe("TEXTAREA");
    expect(prompt.getAttribute("rows")).toBe("3");
    fireEvent.change(prompt, { target: { value: "第一行\n第二行\n第三行" } });
    expect(prompt.value).toBe("第一行\n第二行\n第三行");
    fireEvent.click(screen.getByTestId("welcome-mode-study"));
    expect(screen.getByTestId("welcome-panel-study")).toBeTruthy();
    expect(screen.getByTestId("welcome-mode-hint").textContent).toMatch(/研读模式|Study mode/);
    expect(document.querySelector('.welcome-seat[data-mode="study"]')).toBeTruthy();
    fireEvent.click(screen.getByTestId("welcome-mode-chat"));
    expect(screen.getByTestId("welcome-panel-chat")).toBeTruthy();
    expect(document.querySelector('.welcome-seat[data-mode="chat"]')).toBeTruthy();
  });

  it("切换 会话/工作流/研读 不抖动：就绪清单始终占位（非会话模式 parked），面板高度下限一致", () => {
    seed();
    render(<App />);
    const checklist = () => screen.getByTestId("welcome-readiness-checklist");
    expect(checklist().className).not.toContain("is-parked");
    for (const mode of ["workflow", "study", "chat"] as const) {
      fireEvent.click(screen.getByTestId(`welcome-mode-${mode}`));
      const parked = mode !== "chat";
      expect(checklist().className.includes("is-parked")).toBe(parked);
      expect(checklist().getAttribute("aria-hidden")).toBe(parked ? "true" : null);
    }
    const css = readFileSync(resolve(__dirname, "../src/renderer/styles/modals.css"), "utf8");
    expect(css).toMatch(/\.welcome-checklist\.is-parked\s*\{\s*visibility:\s*hidden;/);
  });

  it("研读：选 Markdown 后立即入队并进入研读阅读器", async () => {
    const learningEnqueue = vi.fn(async () => ({
      ok: true as const,
      job: { id: "job-study-md", kind: "study-paper", status: "queued" },
    }));
    const learningList = vi.fn(async () => ({ jobs: [] }));
    const getPathForFile = vi.fn((file: File) => `/notes/${file.name}`);
    const exportReadPreview = vi.fn(async () => ({
      ok: true as const,
      kind: "markdown" as const,
      text: "# Hello MD\n\nbody for study",
    }));
    seed({
      learningEnqueue: learningEnqueue as never,
      learningList: learningList as never,
      getPathForFile,
      exportReadPreview: exportReadPreview as never,
    });
    render(<App />);
    fireEvent.click(screen.getByTestId("welcome-mode-study"));
    const input = screen.getByTestId("welcome-study-input") as HTMLInputElement;
    const file = new File(["# Hello MD\n\nbody"], "paper.md", { type: "text/markdown" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(getPathForFile).toHaveBeenCalled());
    await waitFor(() => expect(learningEnqueue).toHaveBeenCalled());
    const call = learningEnqueue.mock.calls[0]?.[0] as { paths?: string[]; kind?: string };
    expect(call?.kind).toBe("study-paper");
    expect(call?.paths).toEqual(["/notes/paper.md"]);
    await waitFor(() => expect(screen.getByTestId("study-reader")).toBeTruthy());
    expect(useStore.getState().studyReader.activePath).toBe("/notes/paper.md");
    await waitFor(() => expect(screen.getByTestId("study-md-pane")).toBeTruthy());
    expect(screen.queryByTestId("study-reader-export-pdf")).toBeNull();
  });

  it("研读：选文件后立即入队并进入研读阅读器（离开欢迎对话框）", async () => {
    const learningEnqueue = vi.fn(async () => ({
      ok: true as const,
      job: { id: "job-study-1", kind: "study-paper", status: "queued" },
    }));
    const learningList = vi.fn(async () => ({ jobs: [] }));
    const getPathForFile = vi.fn((file: File) => `/papers/${file.name}`);
    const exportReadPreview = vi.fn(async () => ({
      ok: false as const,
      error: "test-skip-pdf",
    }));
    seed({
      learningEnqueue: learningEnqueue as never,
      learningList: learningList as never,
      getPathForFile,
      exportReadPreview: exportReadPreview as never,
    });
    render(<App />);
    fireEvent.click(screen.getByTestId("welcome-mode-study"));
    const input = screen.getByTestId("welcome-study-input") as HTMLInputElement;
    const file = new File(["%PDF"], "paper.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(getPathForFile).toHaveBeenCalled());
    await waitFor(() => expect(learningEnqueue).toHaveBeenCalled());
    const call = learningEnqueue.mock.calls[0]?.[0] as { paths?: string[]; kind?: string };
    expect(call?.kind).toBe("study-paper");
    expect(call?.paths).toEqual(["/papers/paper.pdf"]);
    await waitFor(() => expect(screen.getByTestId("study-reader")).toBeTruthy());
    expect(screen.queryByTestId("welcome-compose")).toBeNull();
    expect(screen.queryByTestId("study-home")).toBeNull();
    expect(useStore.getState().studyHomeOpen).toBe(true);
    // 研读自带右栏，默认不打开知识库侧栏以免挤乱排版
    expect(useStore.getState().knowledgeOpen).toBe(false);
    expect(useStore.getState().studyReader.activePath).toBe("/papers/paper.pdf");
    expect(useStore.getState().studyReader.jobIds).toContain("job-study-1");
  });

  it("研读态：已有其他待确认 study-paper 任务时打开新 PDF，不触发 docId 乒乓死循环 (Maximum update depth exceeded)", async () => {
    const existingOldJob = {
      id: "job-old-paper",
      kind: "study-paper" as const,
      scope: "project" as const,
      status: "waiting" as const,
      phase: "awaiting_confirm",
      unitsDone: 4,
      unitsTotal: 4,
      body: {
        paths: ["/papers/old-deepseek.pdf"],
        sourceDocId: "paper-job-old-paper",
        title: "DeepSeek-V2",
        draft: "# 读后卡",
      },
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-20T00:01:00.000Z",
    };
    const newPaperJob = {
      id: "job-new-paper",
      kind: "study-paper" as const,
      scope: "project" as const,
      status: "running" as const,
      phase: "indexing",
      unitsDone: 2,
      unitsTotal: 4,
      body: {
        paths: ["/papers/rh_szm_first_principles_llm_inference_review.pdf"],
        sourceDocId: "paper-job-new-paper",
      },
      createdAt: "2026-11-21T00:00:00.000Z",
      updatedAt: "2026-11-21T00:01:00.000Z",
    };
    const learningEnqueue = vi.fn(async () => ({
      ok: true as const,
      job: newPaperJob,
    }));
    const learningList = vi.fn(async () => ({
      jobs: [existingOldJob, newPaperJob],
    }));
    const getPathForFile = vi.fn((file: File) => `/papers/${file.name}`);
    seed({
      learningEnqueue: learningEnqueue as never,
      learningList: learningList as never,
      getPathForFile,
      exportReadPreview: vi.fn(async () => ({ ok: false as const, error: "skip" })) as never,
    });
    render(<App />);
    fireEvent.click(screen.getByTestId("welcome-mode-study"));
    const input = screen.getByTestId("welcome-study-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          new File(["%PDF"], "rh_szm_first_principles_llm_inference_review.pdf", {
            type: "application/pdf",
          }),
        ],
      },
    });
    await waitFor(() => expect(screen.getByTestId("study-reader")).toBeTruthy());
    await waitFor(() =>
      expect(useStore.getState().studyReader.docId).toBe("paper-job-new-paper"),
    );
    expect(useStore.getState().studyReader.jobIds).toEqual(["job-new-paper"]);
    expect(screen.queryByText(/界面渲染出错/)).toBeNull();
  });

  it("研读态：后台会话事件不抢主栏（避免 PDF 加载后「自动退出」）", async () => {
    const learningEnqueue = vi.fn(async () => ({
      ok: true as const,
      job: { id: "job-study-2", kind: "study-paper", status: "queued" },
    }));
    const learningList = vi.fn(async () => ({ jobs: [] }));
    const getPathForFile = vi.fn((file: File) => `/papers/${file.name}`);
    seed({
      learningEnqueue: learningEnqueue as never,
      learningList: learningList as never,
      getPathForFile,
      exportReadPreview: vi.fn(async () => ({ ok: false as const, error: "skip" })) as never,
    });
    // 预置一个后台会话；研读打开后若事件归约抢焦点会离开阅读器
    useStore.setState({
      sessions: {
        "bg-sess": {
          ...emptySession("bg-sess"),
          meta: {
            ...emptySession("bg-sess").meta,
            sessionId: "bg-sess",
            title: "bg",
            cwd: "/tmp/proj-a",
            kernel: "llm",
            running: true,
          },
        },
      },
      sessionOrder: ["bg-sess"],
      activeSessionId: null,
    });
    render(<App />);
    fireEvent.click(screen.getByTestId("welcome-mode-study"));
    const input = screen.getByTestId("welcome-study-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["%PDF"], "paper.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(screen.getByTestId("study-reader")).toBeTruthy());
    useStore.getState().handleEvent("bg-sess", { type: "session.config", models: [] } as never);
    expect(useStore.getState().studyHomeOpen).toBe(true);
    expect(useStore.getState().activeSessionId).toBeNull();
    expect(screen.getByTestId("study-reader")).toBeTruthy();
    expect(screen.queryByTestId("welcome-compose")).toBeNull();
    // 研读态不显示会话侧栏，避免点会话无声退出
    expect(screen.queryByTestId("app-sidebar")).toBeNull();
  });

  it("研读态：切换双语重排时保持 StudyPdfViewer 挂载仅隐藏（导出批注 PDF / 切回不重解码）", async () => {
    const learningEnqueue = vi.fn(async () => ({
      ok: true as const,
      job: { id: "job-study-reflow", kind: "study-paper", status: "queued" },
    }));
    const learningList = vi.fn(async () => ({ jobs: [] }));
    const getPathForFile = vi.fn((file: File) => `/papers/${file.name}`);
    seed({
      learningEnqueue: learningEnqueue as never,
      learningList: learningList as never,
      getPathForFile,
      exportReadPreview: vi.fn(async () => ({ ok: false as const, error: "skip" })) as never,
    });
    render(<App />);
    fireEvent.click(screen.getByTestId("welcome-mode-study"));
    const input = screen.getByTestId("welcome-study-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["%PDF"], "reflow.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(screen.getByTestId("study-pdf-viewer")).toBeTruthy());
    const viewer = screen.getByTestId("study-pdf-viewer");
    expect(viewer.hasAttribute("hidden")).toBe(false);

    // 切到双语重排：reflow 出现，同时 StudyPdfViewer 仍在 DOM 中仅带 hidden 属性
    fireEvent.click(screen.getByTestId("study-reader-reflow-toggle"));
    expect(screen.getByTestId("study-reflow-pane")).toBeTruthy();
    expect(screen.getByTestId("study-pdf-viewer")).toBe(viewer);
    expect(viewer.hasAttribute("hidden")).toBe(true);

    // 切回原版视图：同一节点恢复显示
    fireEvent.click(screen.getByTestId("study-reader-reflow-toggle"));
    expect(screen.queryByTestId("study-reflow-pane")).toBeNull();
    expect(screen.getByTestId("study-pdf-viewer")).toBe(viewer);
    expect(viewer.hasAttribute("hidden")).toBe(false);

    // 切到页内平行对照（原文｜译文）：同一 StudyPdfViewer 与平行译文栏同屏展示
    fireEvent.click(screen.getByTestId("study-reader-parallel-toggle"));
    expect(screen.getByTestId("study-parallel-pane")).toBeTruthy();
    expect(screen.getByTestId("study-pdf-viewer")).toBe(viewer);
    expect(viewer.hasAttribute("hidden")).toBe(false);
  });

  it("研读态 ↔ 研读会话态：保留研读上下文、左侧展示研读侧栏而非项目侧栏、可双向无缝切换", async () => {
    const learningEnqueue = vi.fn(async () => ({
      ok: true as const,
      job: { id: "job-study-assist", kind: "study-paper", status: "queued" },
    }));
    const learningList = vi.fn(async () => ({ jobs: [] }));
    const getPathForFile = vi.fn((file: File) => `/papers/${file.name}`);
    const sessionCreate = vi.fn(async () => ({
      sessionId: "study-sess-1",
      kernelSessionId: "k-study-1",
      cwd: "/tmp/proj-a",
    }));
    seed({
      learningEnqueue: learningEnqueue as never,
      learningList: learningList as never,
      getPathForFile,
      sessionCreate: sessionCreate as never,
      exportReadPreview: vi.fn(async () => ({ ok: false as const, error: "skip" })) as never,
    });
    render(<App />);
    fireEvent.click(screen.getByTestId("welcome-mode-study"));
    const input = screen.getByTestId("welcome-study-input") as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["%PDF"], "theorem.pdf", { type: "application/pdf" })] },
    });
    await waitFor(() => expect(screen.getByTestId("study-reader")).toBeTruthy());

    // 切到右栏「助读」：验证默认 3 条问题模板、点击回填及「下三条」切换，再发起研读会话
    const askTab = screen.getByRole("tab", { name: "助读" });
    fireEvent.click(askTab);
    const firstTplText = screen.getByTestId("study-ask-tpl-0").textContent ?? "";
    expect(firstTplText.length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId("study-ask-tpl-0"));
    expect((screen.getByTestId("study-ask-input") as HTMLTextAreaElement).value).toBe(firstTplText);
    fireEvent.click(screen.getByTestId("study-ask-next-batch"));
    expect(screen.getByTestId("study-ask-tpl-0").textContent).not.toBe(firstTplText);

    fireEvent.change(screen.getByTestId("study-ask-input"), {
      target: { value: "请总结核心定理" },
    });
    fireEvent.click(screen.getByTestId("study-ask-submit"));

    // 进入研读会话形态：保留 studyReader，自动挂载当前文献附件，左侧展示研读专属侧栏（非常规项目侧栏）
    await waitFor(() => expect(screen.getByTestId("study-session-sidebar")).toBeTruthy());
    expect(screen.queryByTestId("app-sidebar")).toBeNull();
    expect(useStore.getState().studyReader.activePath).toBe("/papers/theorem.pdf");
    expect(useStore.getState().studyReader.assistSessionIds).toContain("study-sess-1");
    expect(useStore.getState().composerPrefill.attachments?.[0]?.path).toBe("/papers/theorem.pdf");
    expect(useStore.getState().composerPrefill.text).toContain("源文件绝对路径：/papers/theorem.pdf");

    // 一键「返回研读」回到研读主形态
    fireEvent.click(screen.getByTestId("study-session-return-reader"));
    await waitFor(() => expect(screen.getByTestId("study-reader")).toBeTruthy());
    expect(screen.getByTestId("study-reader-switch-session")).toBeTruthy();

    // 研读主形态一键切回同一研读会话
    fireEvent.click(screen.getByTestId("study-reader-switch-session"));
    await waitFor(() => expect(screen.getByTestId("study-session-sidebar")).toBeTruthy());
    expect(useStore.getState().activeSessionId).toBe("study-sess-1");

    // 预置一个常规编码会话，验证「研读模式 ↔ 常规模式」非破坏性互切
    useStore.setState((st) => ({
      sessions: {
        ...st.sessions,
        "regular-sess-1": {
          ...emptySession("regular-sess-1"),
          meta: {
            ...emptySession("regular-sess-1").meta,
            sessionId: "regular-sess-1",
            title: "proj-a",
            cwd: "/tmp/proj-a",
            kernel: "llm",
            running: true,
          },
        },
      },
      sessionOrder: [...st.sessionOrder, "regular-sess-1"],
    }));

    // 点最左 NavRail「会话」切到常规模式：切回 regular-sess-1 + 常规项目侧栏，但不销毁 studyReader
    fireEvent.click(screen.getByTestId("nav-rail-chat"));
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("regular-sess-1"));
    expect(screen.getByTestId("app-sidebar")).toBeTruthy();
    expect(useStore.getState().studyReader.activePath).toBe("/papers/theorem.pdf");
    expect(screen.getByTestId("topbar-return-study")).toBeTruthy();

    // 点顶栏「返回研读」无缝回到刚才的研读主形态
    fireEvent.click(screen.getByTestId("topbar-return-study"));
    await waitFor(() => expect(screen.getByTestId("study-reader")).toBeTruthy());

    // 在研读会话态点「退出研读」：清空 studyReader 且回到常规会话而非停留在研读聊天
    fireEvent.click(screen.getByTestId("study-reader-switch-session"));
    await waitFor(() => expect(screen.getByTestId("study-session-exit")).toBeTruthy());
    fireEvent.click(screen.getByTestId("study-session-exit"));
    await waitFor(() => expect(useStore.getState().activeSessionId).toBe("regular-sess-1"));
    expect(useStore.getState().studyReader.activePath).toBeNull();
    expect(screen.queryByTestId("topbar-return-study")).toBeNull();
  });

  it("欢迎对话框有默认高度约束，内容区可滚动、主 CTA 固定在底部（小视口不硬撑）", () => {
    seed();
    render(<App />);
    const dialog = screen.getByTestId("welcome-compose");
    expect(dialog.className).toContain("welcome-dialog");
    expect(dialog.querySelector(".welcome-dialog-body")).toBeTruthy();
    expect(dialog.querySelector(".welcome-dialog-actions")).toBeTruthy();
    const style = getComputedStyle(dialog);
    // jsdom 可能不解析 min(360px, 78vh)；有真实数值时仅要求不比旧 440 更硬
    const minH = Number.parseFloat(style.minHeight);
    if (!Number.isNaN(minH) && minH > 0) {
      expect(minH).toBeGreaterThanOrEqual(280);
      expect(minH).toBeLessThanOrEqual(440);
    }
  });

  it("继续区：历史多于 3 条时默认折叠，可展开/收起", () => {
    seed();
    const now = Date.now();
    const sessions: Record<string, ReturnType<typeof emptySession>> = {};
    const order: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = `s-${i}`;
      const s = emptySession(id);
      s.meta = {
        ...s.meta,
        kernel: "pi",
        cwd: `/tmp/proj-${i}`,
        title: `会话${i}`,
        lastActiveAt: now - i * 1000,
      };
      sessions[id] = s;
      order.push(id);
    }
    useStore.setState({
      sessions,
      sessionOrder: order,
      archives: [
        {
          sessionId: "a1",
          kernel: "pi",
          cwd: "/tmp/arch",
          title: "归档甲",
          createdAt: 1,
          lastActiveAt: now - 50_000,
          archivedAt: now - 50_000,
          itemCount: 2,
        } as never,
      ],
    });
    render(<App />);
    expect(document.querySelectorAll(".welcome-recent-row")).toHaveLength(3);
    const toggle = screen.getByTestId("welcome-recents-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toMatch(/更多|More/);
    expect(toggle.textContent).toContain("3");
    fireEvent.click(toggle);
    expect(document.querySelectorAll(".welcome-recent-row")).toHaveLength(6);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toMatch(/收起|Collapse/);
    fireEvent.click(toggle);
    expect(document.querySelectorAll(".welcome-recent-row")).toHaveLength(3);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("继续区：不超过 3 条时不显示展开按钮", () => {
    seed();
    const now = Date.now();
    const s1 = emptySession("s-live");
    s1.meta = { ...s1.meta, kernel: "pi", cwd: "/tmp/proj-a", title: "仅两条", lastActiveAt: now };
    useStore.setState({
      sessions: { "s-live": s1 },
      sessionOrder: ["s-live"],
      archives: [
        {
          sessionId: "a1",
          kernel: "pi",
          cwd: "/tmp/proj-b",
          title: "归档",
          createdAt: 1,
          lastActiveAt: now - 1000,
          archivedAt: now - 1000,
          itemCount: 1,
        } as never,
      ],
    });
    render(<App />);
    expect(document.querySelectorAll(".welcome-recent-row")).toHaveLength(2);
    expect(screen.queryByTestId("welcome-recents-toggle")).toBeNull();
  });

  it("浏览… 选择目录后进入下拉并可开始", async () => {
    const create = vi.fn(async () => ({ sessionId: "s-new" }));
    seed({ sessionCreate: create, pickFolder: vi.fn(async () => "/tmp/picked") });
    render(<App />);
    fireEvent.click(screen.getByTitle(/浏览选择目录/));
    const dirSel = document.querySelectorAll(".welcome-form select")[0] as HTMLSelectElement;
    await waitFor(() => expect(dirSel.value).toBe("/tmp/picked"));
    fireEvent.click(screen.getByTestId("welcome-confirm-start"));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ cwd: "/tmp/picked" })),
    );
  });

  it("settings 晚于挂载到达：目录默认值自动收敛，无需手工再选", async () => {
    seed();
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS_FOR_TEST, recentProjects: [], activeProjectPath: undefined },
    });
    render(<App />);
    let dirSel = document.querySelectorAll(".welcome-form select")[0] as HTMLSelectElement;
    expect(dirSel.value).toBe("");
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS_FOR_TEST,
        recentProjects: [
          { path: "/tmp/proj-a", lastOpenedAt: 1 },
          { path: "/tmp/proj-b", lastOpenedAt: 2, displayName: "我的项目" },
        ],
        activeProjectPath: "/tmp/proj-b",
      },
    });
    await waitFor(() => {
      dirSel = document.querySelectorAll(".welcome-form select")[0] as HTMLSelectElement;
      expect(dirSel).toBeTruthy();
      expect(dirSel.value).toBe("/tmp/proj-b");
    });
    const named = Array.from(dirSel.options).find((o) => o.textContent?.includes("我的项目"));
    expect(named?.textContent).toContain("proj-b");
  });
});

const BUILTIN_ONLY = [
  { kernel: "workflow", label: "Workflow", protocol: "workflow-acp", available: true, defaultCommand: "node" },
  { kernel: "llm", label: "直连模型", protocol: "builtin", available: true, defaultCommand: "node" },
] as never;

function seedCold(bridge: Partial<DesktopBridge> = {}): void {
  seed({
    workflowScopedList: async () => ({ workflows: [] }),
    ...bridge,
  });
  useStore.setState({
    kernels: BUILTIN_ONLY,
    settings: {
      ...DEFAULT_SETTINGS_FOR_TEST,
      defaultKernel: "llm",
      providers: {},
      recentProjects: [
        { path: "/tmp/proj-a", lastOpenedAt: 1 },
        { path: "/tmp/proj-b", lastOpenedAt: 2 },
      ],
      activeProjectPath: "/tmp/proj-a",
    },
  });
}

describe("冷启动卡", () => {
  it("探测未完成（kernels 为空）不出现冷启动卡，仍显示检测内核中", () => {
    seed();
    useStore.setState({ kernels: [] });
    render(<App />);
    expect(screen.queryByTestId("welcome-cold-start")).toBeNull();
    expect(screen.getByText("检测内核中…")).toBeTruthy();
  });

  it("三条都空时出现冷启动卡，套餐、市场、pi 三块同屏", async () => {
    seedCold();
    render(<App />);
    const card = await screen.findByTestId("welcome-cold-start");
    expect(screen.getByTestId("welcome-cold-start-provider")).toBeTruthy();
    expect(screen.getByTestId("welcome-cold-start-market")).toBeTruthy();
    expect(screen.getByTestId("welcome-cold-start-pi")).toBeTruthy();
    expect(card.textContent).toContain("先配置自己的套餐，用直连模型开始对话");
    expect(card.textContent).toContain("公开工作流可在 AWF 市场免登录浏览并导入；注册后可克隆到自己的草稿");
    expect(card.textContent).toContain("npm install -g @earendil-works/pi-coding-agent");
    expect(screen.getByTestId("welcome-cold-start-configure").className).toContain("btn-primary");
    expect(screen.queryByTestId("welcome-mode-switch")).toBeNull();
    expect(screen.getByTestId("welcome-open-help")).toBeTruthy();
    expect(screen.queryByText("Mock")).toBeNull();
  });

  it("有外部 CLI 可用时不出卡，仍是开始会话表单", () => {
    seed();
    render(<App />);
    expect(screen.queryByTestId("welcome-cold-start")).toBeNull();
    expect(screen.getByTestId("welcome-mode-switch")).toBeTruthy();
    expect(screen.getByTestId("welcome-confirm-start")).toBeTruthy();
  });

  it("有可用套餐时不出卡", async () => {
    const workflowScopedList = vi.fn(async () => ({ workflows: [] }));
    seedCold({ workflowScopedList });
    useStore.setState({
      settings: {
        ...useStore.getState().settings!,
        providers: {
          p1: {
            id: "p1",
            name: "P1",
            kind: "openai-compatible",
            enabled: true,
            source: "custom",
            options: { baseURL: "https://example.test", apiKey: "k" },
            models: {},
          } as never,
        },
      },
    });
    render(<App />);
    await waitFor(() => expect(workflowScopedList).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("welcome-cold-start")).toBeNull());
    expect(screen.getByTestId("welcome-mode-switch")).toBeTruthy();
  });

  it("有已启用工作流时不出卡", async () => {
    const workflowScopedList = vi.fn(async () => ({
      workflows: [
        { name: "demo", scope: "project" as const, enabled: true, effective: true, shadowed: false },
      ],
    }));
    seedCold({ workflowScopedList });
    render(<App />);
    await waitFor(() => expect(workflowScopedList).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("welcome-cold-start")).toBeNull());
    expect(screen.getByTestId("welcome-mode-switch")).toBeTruthy();
  });

  it("稍后再说后回到开始会话表单", async () => {
    seedCold();
    render(<App />);
    await screen.findByTestId("welcome-cold-start");
    fireEvent.click(screen.getByTestId("welcome-cold-start-later"));
    expect(screen.queryByTestId("welcome-cold-start")).toBeNull();
    expect(screen.getByTestId("welcome-mode-switch")).toBeTruthy();
    expect(screen.getByTestId("welcome-confirm-start")).toBeTruthy();
  });

  it("重新检测会调用 kernelList 并写回 kernels", async () => {
    const next = [
      ...BUILTIN_ONLY,
      { kernel: "pi", label: "Pi", protocol: "pi-rpc", available: true, defaultCommand: "pi" },
    ];
    const kernelList = vi.fn(async () => next);
    seedCold({ kernelList });
    render(<App />);
    await screen.findByTestId("welcome-cold-start");
    fireEvent.click(screen.getByTestId("welcome-cold-start-reprobe"));
    await waitFor(() => expect(kernelList).toHaveBeenCalled());
    await waitFor(() => expect(useStore.getState().kernels).toEqual(next));
    expect(screen.queryByTestId("welcome-cold-start")).toBeNull();
    expect(screen.getByTestId("welcome-mode-switch")).toBeTruthy();
  });

  it("填套餐并测通后写入 settings，并用 llm 建会话", async () => {
    const sessionCreate = vi.fn(async () => ({ sessionId: "s-llm" }));
    const providersDiscoverModels = vi.fn(async () => ({ ok: true as const, models: [], url: "https://api.example.test/models" }));
    const settingsSet = vi.fn(async (patch: Parameters<NonNullable<DesktopBridge["settingsSet"]>>[0]) => ({
      ...useStore.getState().settings!,
      ...patch,
      providers: patch.providers ?? useStore.getState().settings!.providers,
    }));
    const kernelList = vi.fn(async () => BUILTIN_ONLY);
    seedCold({ sessionCreate, providersDiscoverModels, settingsSet, kernelList });
    render(<App />);
    await screen.findByTestId("welcome-cold-start");
    const base = screen.getByTestId("welcome-cold-start-base") as HTMLInputElement;
    expect(base.value).toMatch(/^https:\/\//);
    fireEvent.change(base, { target: { value: "https://api.example.test/v1" } });
    fireEvent.change(screen.getByTestId("welcome-cold-start-key"), { target: { value: "sk-local-only" } });
    fireEvent.change(screen.getByTestId("welcome-cold-start-model"), { target: { value: "demo-model" } });
    fireEvent.click(screen.getByTestId("welcome-cold-start-configure"));
    await waitFor(() => expect(providersDiscoverModels).toHaveBeenCalled());
    await waitFor(() => expect(settingsSet).toHaveBeenCalled());
    const patch = settingsSet.mock.calls[0][0];
    const entry = Object.values(patch.providers ?? {})[0] as { options?: { apiKey?: string; baseURL?: string }; models?: Record<string, unknown> };
    expect(entry.options?.apiKey).toBe("sk-local-only");
    expect(entry.options?.baseURL).toBe("https://api.example.test/v1");
    expect(entry.models?.["demo-model"]).toBeTruthy();
    expect(patch.defaultKernel).toBe("llm");
    await waitFor(() =>
      expect(sessionCreate).toHaveBeenCalledWith(
        expect.objectContaining({ kernel: "llm", cwd: "/tmp/proj-a", model: "demo-model" }),
      ),
    );
    expect(screen.queryByTestId("welcome-cold-start")).toBeNull();
  });

  it("没有最近项目时，测通后用主目录建 llm 会话", async () => {
    const sessionCreate = vi.fn(async () => ({ sessionId: "s-home" }));
    const settingsSet = vi.fn(async (patch: Parameters<NonNullable<DesktopBridge["settingsSet"]>>[0]) => ({
      ...useStore.getState().settings!,
      ...patch,
      providers: patch.providers ?? useStore.getState().settings!.providers,
    }));
    seedCold({
      sessionCreate,
      settingsSet,
      kernelList: vi.fn(async () => BUILTIN_ONLY),
      providersDiscoverModels: vi.fn(async () => ({ ok: true as const, models: [], url: "https://api.example.test/models" })),
      appInfo: vi.fn(async () => ({ version: "0.1.0", platform: "linux", homeDir: "/home/me" })),
      workflowScopedList: vi.fn(async () => ({ workflows: [] })),
    });
    useStore.setState({
      settings: {
        ...useStore.getState().settings!,
        recentProjects: [],
        activeProjectPath: "",
      },
    });
    render(<App />);
    await screen.findByTestId("welcome-cold-start");
    fireEvent.change(screen.getByTestId("welcome-cold-start-key"), { target: { value: "sk-home" } });
    fireEvent.change(screen.getByTestId("welcome-cold-start-model"), { target: { value: "m1" } });
    fireEvent.click(screen.getByTestId("welcome-cold-start-configure"));
    await waitFor(() =>
      expect(sessionCreate).toHaveBeenCalledWith(expect.objectContaining({ kernel: "llm", cwd: "/home/me" })),
    );
  });

  it("匿名拉到公开模板；注册走 awfAuth；导入走项目库", async () => {
    let listed = 0;
    const workflowScopedList = vi.fn(async () => {
      listed += 1;
      if (listed < 2) return { workflows: [] };
      return {
        workflows: [
          { name: "demo-flow", scope: "project" as const, enabled: true, effective: true, shadowed: false },
        ],
      };
    });
    const awfProxy = vi.fn(async () => ({
      ok: true as const,
      json: { templates: [{ id: "demo-flow", title: "Demo Flow" }] },
    }));
    const awfAuth = vi.fn(async () => ({ ok: true as const, hasSession: true }));
    const awfImportTemplate = vi.fn(async () => ({
      ok: true as const,
      file: "/tmp/proj-a/.vca/workflows/demo-flow.yaml",
    }));
    seedCold({ workflowScopedList, awfProxy, awfAuth, awfImportTemplate });
    render(<App />);
    await screen.findByTestId("welcome-cold-start");
    expect(await screen.findByText("Demo Flow")).toBeTruthy();
    expect(awfProxy).toHaveBeenCalledWith({ path: "/api/templates" });
    fireEvent.change(screen.getByTestId("welcome-cold-start-email"), { target: { value: "a@b.co" } });
    fireEvent.change(screen.getByTestId("welcome-cold-start-password"), { target: { value: "secret1" } });
    fireEvent.click(screen.getByTestId("welcome-cold-start-register"));
    await waitFor(() =>
      expect(awfAuth).toHaveBeenCalledWith(
        expect.objectContaining({ action: "register", email: "a@b.co", password: "secret1" }),
      ),
    );
    fireEvent.click(screen.getByRole("radio"));
    fireEvent.click(screen.getByTestId("welcome-cold-start-import"));
    await waitFor(() =>
      expect(awfImportTemplate).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "template", projectCwd: "/tmp/proj-a", id: "demo-flow" }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId("welcome-cold-start")).toBeNull());
    expect(screen.getByTestId("welcome-mode-workflow").className).toContain("active");
  });

  it("没有项目目录时导入走全局库", async () => {
    const awfImportGlobal = vi.fn(async () => ({ ok: true as const, name: "demo-flow", file: "/ud/workflow-global/demo-flow.yaml" }));
    const awfImportTemplate = vi.fn(async () => ({ ok: true as const, file: "/should-not" }));
    const workflowScopedList = vi.fn(async () => ({
      workflows: [
        { name: "demo-flow", scope: "global" as const, enabled: true, effective: true, shadowed: false },
      ],
    }));
    seedCold({
      awfProxy: vi.fn(async () => ({ ok: true as const, json: [{ id: "demo-flow", title: "Demo Flow" }] })),
      awfImportGlobal,
      awfImportTemplate,
      appInfo: vi.fn(async () => ({ version: "0.1.0", platform: "linux", homeDir: "/home/me" })),
      workflowScopedList,
    });
    useStore.setState({
      settings: { ...useStore.getState().settings!, recentProjects: [], activeProjectPath: "" },
    });
    render(<App />);
    await screen.findByTestId("welcome-cold-start");
    fireEvent.click(await screen.findByRole("radio"));
    fireEvent.click(screen.getByTestId("welcome-cold-start-import"));
    await waitFor(() => expect(awfImportGlobal).toHaveBeenCalled());
    expect(awfImportTemplate).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("welcome-cold-start")).toBeNull());
  });

  it("平台不可达时仍显示套餐表单和内核一行", async () => {
    seedCold({
      awfProxy: vi.fn(async () => ({ ok: false as const, error: "down" })),
    });
    render(<App />);
    await screen.findByTestId("welcome-cold-start");
    const offline = await screen.findByTestId("welcome-cold-start-awf-offline");
    expect(offline.textContent).toContain("无法连接 AWF 平台");
    expect(offline.textContent).toContain("https://awf.seedwill.com");
    expect(screen.getByTestId("welcome-cold-start-provider")).toBeTruthy();
    expect(screen.getByTestId("welcome-cold-start-configure")).toBeTruthy();
    expect(screen.getByTestId("welcome-cold-start-pi")).toBeTruthy();
  });
});

describe("内核按需提示", () => {
  it("欢迎页选未安装内核时展示该内核 hint，且不调用安装", async () => {
    const kernelList = vi.fn(async () => KERNELS);
    const sessionCreate = vi.fn(async () => ({ sessionId: "nope" }));
    seed({ kernelList, sessionCreate });
    render(<App />);
    fireEvent.click(document.querySelector(".welcome-kernel-select .kernel-select") as HTMLElement);
    fireEvent.click(await screen.findByTestId("kernel-unavailable-kimi"));
    const hint = screen.getByTestId("kernel-install-hint");
    expect(hint.textContent).toContain("uv tool install --python 3.13 kimi-cli");
    expect(kernelList).not.toHaveBeenCalled();
    expect(sessionCreate).not.toHaveBeenCalled();
  });

  it("从 llm 切换到非直连内核（如 opencode）后点击开始会话，不会将残留模型路由传给 sessionCreate", async () => {
    const sessionCreate = vi.fn(async () => ({ sessionId: "s-1" }));
    seed({ sessionCreate });
    useStore.setState({
      draftKernel: "llm",
      draftLlmModel: "builtin:opencode-go-messages/deepseek-v4.1-flash",
    });
    render(<App />);
    // 切换内核至 opencode
    fireEvent.click(document.querySelector(".welcome-kernel-select .kernel-select") as HTMLElement);
    fireEvent.click(screen.getByRole("option", { name: /OpenCode/ }));
    // 点击开始会话
    fireEvent.click(screen.getByTestId("welcome-confirm-start"));
    await waitFor(() => expect(sessionCreate).toHaveBeenCalled());
    const callArgs = (sessionCreate.mock.calls[0] as unknown as [{ kernel: string; model?: string }])[0];
    expect(callArgs?.kernel).toBe("opencode");
    expect(callArgs?.model).toBeUndefined();
  });
});
