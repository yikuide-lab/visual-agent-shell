import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sanitizeVasAgent } from "../src/main/settings";
import {
  configureVasAgentHistoryStore,
  formatScanFactPack,
  getVasAgentHistory,
  listVasAgentHistoryThreads,
  persistVasAgentHistoryNow,
  resetVasAgentHistory,
  runVasAgentChat,
  searchVasAgentHistory,
} from "../src/main/vas-agent";
import * as workflowLlm from "../src/main/workflow-llm";
import type { Settings } from "../src/shared/settings";
import type { WorkflowSettings } from "../src/shared/workflow-settings";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

describe("sanitizeVasAgent", () => {
  it("保留合法 provider/model；剔除无斜杠与脏值", () => {
    expect(sanitizeVasAgent({ defaultModel: " openai/gpt-4.1 " })).toEqual({
      defaultModel: "openai/gpt-4.1",
    });
    expect(sanitizeVasAgent({ defaultModel: "gpt-4.1" })).toEqual({});
    expect(sanitizeVasAgent(null)).toEqual({});
    expect(sanitizeVasAgent("x")).toEqual({});
  });

  it("裁剪 personalities 与 activePersonalityId", () => {
    expect(
      sanitizeVasAgent({
        activePersonalityId: "local-1",
        personalities: [
          { id: "local-1", name: "严师", systemPrompt: "简洁", source: "local" },
          { id: "builtin-default", name: "假", systemPrompt: "x", source: "builtin" },
        ],
      }),
    ).toEqual({
      activePersonalityId: "local-1",
      personalities: [
        { id: "local-1", name: "严师", systemPrompt: "简洁", source: "local" },
      ],
    });
  });

  it("裁剪 subAgents 与 activeSubAgentId", () => {
    expect(
      sanitizeVasAgent({
        activeSubAgentId: "sub-a",
        subAgents: [
          {
            id: "sub-a",
            name: "调研子代理",
            rolePrompt: "先查证再下结论",
            preferredModel: "openai/gpt-4.1",
          },
          { id: "bad", name: "x" },
        ],
      }),
    ).toEqual({
      activeSubAgentId: "sub-a",
      subAgents: [
        {
          id: "sub-a",
          name: "调研子代理",
          rolePrompt: "先查证再下结论",
          preferredModel: "openai/gpt-4.1",
          preferredModels: ["openai/gpt-4.1"],
        },
      ],
    });
  });

  it("activeSubAgentId 指向缺失子代理时删除", () => {
    expect(
      sanitizeVasAgent({
        activeSubAgentId: "gone",
        subAgents: [{ id: "sub-a", name: "A", rolePrompt: "a" }],
      }),
    ).toEqual({
      subAgents: [{ id: "sub-a", name: "A", rolePrompt: "a" }],
    });
    expect(
      sanitizeVasAgent({
        activeSubAgentId: "gone",
        subAgents: [],
      }),
    ).toEqual({ subAgents: [] });
  });
});

describe("formatScanFactPack", () => {
  it("汇总完成率与未关闭任务", () => {
    const text = formatScanFactPack([
      {
        cwd: "/tmp/demo",
        name: "demo",
        result: {
          ok: true,
          issues: [
            { id: "a-1", title: "done", status: "closed", priority: 2 },
            { id: "a-2", title: "wip", status: "in-progress", priority: 1 },
            { id: "a-3", title: "todo", status: "open", priority: 2 },
          ],
        },
      },
    ]);
    expect(text).toContain("## demo");
    expect(text).toContain("total=3");
    expect(text).toContain("closed=1");
    expect(text).toContain("completion=33%");
    expect(text).toContain("[P1][in-progress] a-2 wip");
  });

  it("空 recentProjects 与查询失败如实写出", () => {
    expect(formatScanFactPack([])).toContain("无 recentProjects");
    const fail = formatScanFactPack([
      { cwd: "/x", name: "x", result: { ok: false, error: "no beads", issues: [] } },
    ]);
    expect(fail).toContain("error: no beads");
  });
});

describe("vas-agent history", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vas-hist-"));
    configureVasAgentHistoryStore(tmpDir);
  });

  afterEach(() => {
    configureVasAgentHistoryStore(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reset 清空指定 mode", () => {
    resetVasAgentHistory("chat");
    expect(getVasAgentHistory("chat")).toEqual([]);
  });

  it("讨论记录落盘并可在重新 configure 后恢复", async () => {
    vi.spyOn(workflowLlm, "buildWorkflowLlmRoutes").mockReturnValue({
      __default__: {
        route: "mock/model",
        baseURL: "http://127.0.0.1",
        apiKey: "k",
        model: "model",
      },
    } as ReturnType<typeof workflowLlm.buildWorkflowLlmRoutes>);
    vi.spyOn(workflowLlm, "pickWorkflowLlmRoute").mockReturnValue({
      route: "mock/model",
      baseURL: "http://127.0.0.1",
      apiKey: "k",
      model: "model",
    } as ReturnType<typeof workflowLlm.pickWorkflowLlmRoute>);
    vi.spyOn(workflowLlm, "completeWorkflowLlm").mockResolvedValue({
      ok: true,
      text: "方案建议：先定约束",
    });

    const settings: Settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      vasAgent: { defaultModel: "mock/model" },
    };
    const r = await runVasAgentChat({
      settings,
      wfSettings: {} as WorkflowSettings,
      mode: "chat",
      text: "帮我讨论方案",
    });
    expect(r.ok).toBe(true);
    persistVasAgentHistoryNow();
    expect(fs.existsSync(path.join(tmpDir, "vas-agent-history.json"))).toBe(true);

    configureVasAgentHistoryStore(null);
    expect(getVasAgentHistory("chat")).toEqual([]);
    configureVasAgentHistoryStore(tmpDir);
    const hist = getVasAgentHistory("chat");
    expect(hist.some((m) => m.role === "user" && m.content.includes("帮我讨论方案"))).toBe(true);
    expect(hist.some((m) => m.role === "assistant" && m.content.includes("方案建议"))).toBe(true);

    const threads = listVasAgentHistoryThreads();
    expect(threads.some((th) => th.mode === "chat" && th.messages.length > 0)).toBe(true);
    const hits = searchVasAgentHistory("方案建议");
    expect(hits.some((h) => h.snippet.includes("方案建议"))).toBe(true);
  });
});

describe("runVasAgentChat personality inject", () => {
  beforeEach(() => {
    resetVasAgentHistory();
    vi.restoreAllMocks();
  });

  it("将 activePersonality 附加到 system", async () => {
    vi.spyOn(workflowLlm, "buildWorkflowLlmRoutes").mockReturnValue({
      __default__: {
        route: "mock/model",
        baseURL: "http://127.0.0.1",
        apiKey: "k",
        model: "model",
      },
    } as ReturnType<typeof workflowLlm.buildWorkflowLlmRoutes>);
    vi.spyOn(workflowLlm, "pickWorkflowLlmRoute").mockReturnValue({
      route: "mock/model",
      baseURL: "http://127.0.0.1",
      apiKey: "k",
      model: "model",
    } as ReturnType<typeof workflowLlm.pickWorkflowLlmRoute>);
    const complete = vi.spyOn(workflowLlm, "completeWorkflowLlm").mockResolvedValue({
      ok: true,
      text: "ok",
    });

    const settings: Settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      vasAgent: {
        defaultModel: "mock/model",
        activePersonalityId: "local-strict",
        personalities: [
          {
            id: "local-strict",
            name: "严师",
            systemPrompt: "语气严厉，少客套",
            source: "local",
          },
        ],
      },
    };

    const r = await runVasAgentChat({
      settings,
      wfSettings: {} as WorkflowSettings,
      mode: "chat",
      text: "hi",
    });
    expect(r.ok).toBe(true);
    const messages = complete.mock.calls[0]?.[2]?.messages as
      | Array<{ role: string; content: string }>
      | undefined;
    const system = messages?.find((m) => m.role === "system")?.content ?? "";
    expect(system).toContain("【个性：严师】");
    expect(system).toContain("语气严厉，少客套");
  });
});
