import { describe, expect, it } from "vitest";
import {
  catalogModelsForKernel,
  CLAUDE_MODEL_FAMILIES,
  isForeignProviderRoute,
  isProviderRoute,
  kernelUsesSettingsModelCatalog,
} from "../src/shared/model-catalog";
import { buildStartArgs, assembleStartOptions } from "../src/main/kernels/registry";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

const twoProviders = {
  p1: {
    id: "p1",
    name: "P1",
    kind: "openai-compatible" as const,
    enabled: true,
    source: "custom" as const,
    options: { baseURL: "https://example.test", apiKey: "k" },
    models: { "gpt-4.1": {}, "m-off": { enabled: false } },
    defaultModelId: "gpt-4.1",
  },
  p2: {
    id: "p2",
    name: "P2",
    kind: "openai-compatible" as const,
    enabled: true,
    source: "custom" as const,
    options: { baseURL: "https://other.test", apiKey: "k2" },
    models: { "other-model": {} },
    defaultModelId: "other-model",
  },
};

describe("kernelUsesSettingsModelCatalog", () => {
  it("llm/claude/codex/gemini/qwen 为 true；pi/ACP 为 false", () => {
    expect(kernelUsesSettingsModelCatalog("llm")).toBe(true);
    expect(kernelUsesSettingsModelCatalog("claude")).toBe(true);
    expect(kernelUsesSettingsModelCatalog("codex")).toBe(true);
    expect(kernelUsesSettingsModelCatalog("gemini")).toBe(true);
    expect(kernelUsesSettingsModelCatalog("qwen")).toBe(true);
    expect(kernelUsesSettingsModelCatalog("pi")).toBe(false);
    expect(kernelUsesSettingsModelCatalog("opencode")).toBe(false);
  });
});

describe("catalogModelsForKernel", () => {
  it("claude 合并模型族与当前模型", () => {
    const models = catalogModelsForKernel("claude", DEFAULT_SETTINGS_FOR_TEST, "sonnet");
    expect(models.map((m) => m.id)).toEqual(expect.arrayContaining(["sonnet", "opus", "haiku"]));
    expect(CLAUDE_MODEL_FAMILIES.length).toBeGreaterThanOrEqual(3);
  });

  it("pi 仅展开绑定套餐的 providerId/modelId（不吞其它套餐）", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: { pi: { provider: "p1" } },
      providers: twoProviders,
    };
    expect(catalogModelsForKernel("pi", settings).map((m) => m.id)).toEqual(["p1/gpt-4.1"]);
  });

  it("llm 仍展开全部已启用套餐路由", () => {
    const settings = { ...DEFAULT_SETTINGS_FOR_TEST, providers: twoProviders };
    expect(catalogModelsForKernel("llm", settings).map((m) => m.id).sort()).toEqual([
      "p1/gpt-4.1",
      "p2/other-model",
    ]);
  });

  it("llm 包含仅有 Base URL、无 API Key 的本机套餐", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      providers: {
        local: {
          id: "local",
          name: "qwen4-local",
          kind: "openai-compatible" as const,
          enabled: true,
          source: "custom" as const,
          options: { baseURL: "http://127.0.0.1:8080" },
          models: { qwen4: {}, "qwen4-35b-a3b": {} },
          defaultModelId: "qwen4",
        },
      },
    };
    expect(catalogModelsForKernel("llm", settings).map((m) => m.id).sort()).toEqual([
      "local/qwen4",
      "local/qwen4-35b-a3b",
    ]);
  });

  it("pi 未绑定套餐时回退全部可用路由；无套餐时仅回填当前模型", () => {
    const withProviders = { ...DEFAULT_SETTINGS_FOR_TEST, providers: twoProviders };
    expect(catalogModelsForKernel("pi", withProviders).map((m) => m.id).sort()).toEqual([
      "p1/gpt-4.1",
      "p2/other-model",
    ]);
    expect(catalogModelsForKernel("pi", DEFAULT_SETTINGS_FOR_TEST, "openai/gpt-4.1")).toEqual([
      { id: "openai/gpt-4.1" },
    ]);
    expect(catalogModelsForKernel("pi", DEFAULT_SETTINGS_FOR_TEST)).toEqual([]);
  });

  it("codex 从绑定 provider.models 展开", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: { codex: { provider: "p1" } },
      providers: {
        p1: {
          id: "p1",
          name: "P1",
          kind: "openai-compatible" as const,
          enabled: true,
          source: "custom" as const,
          options: { baseURL: "https://example.test", apiKey: "k" },
          models: {
            "m-a": { limit: { context: 128000 } },
            "m-b": {},
          },
        },
      },
    };
    const models = catalogModelsForKernel("codex", settings, "m-a");
    expect(models.map((m) => m.id).sort()).toEqual(["m-a", "m-b"]);
  });

  it("未绑定 provider 时 gemini 仅回填当前模型", () => {
    const models = catalogModelsForKernel("gemini", DEFAULT_SETTINGS_FOR_TEST, "gemini-2.5-pro");
    expect(models).toEqual([{ id: "gemini-2.5-pro" }]);
  });

  it("缺省 limit 时回落到常见型号兜底表，已存值优先", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: { codex: { provider: "p1" } },
      providers: {
        p1: {
          id: "p1",
          name: "P1",
          kind: "openai-compatible" as const,
          enabled: true,
          source: "custom" as const,
          options: { baseURL: "https://example.test", apiKey: "k" },
          models: {
            "deepseek-chat": {},
            "glm-4.7": { limit: { context: 150_000 } },
            "totally-unknown-model": {},
          },
        },
      },
    };
    const models = catalogModelsForKernel("codex", settings);
    const byId = new Map(models.map((m) => [m.id, m.contextWindow]));
    expect(byId.get("deepseek-chat")).toBe(131_072); // 兜底表
    expect(byId.get("glm-4.7")).toBe(150_000); // 已存值优先于兜底表（glm 族默认 204800）
    expect(byId.get("totally-unknown-model")).toBeUndefined();
  });

  it("qwen 从绑定 provider.models 展开", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: { qwen: { provider: "p1" } },
      providers: {
        p1: {
          id: "p1",
          name: "P1",
          kind: "openai-compatible" as const,
          enabled: true,
          source: "custom" as const,
          options: { baseURL: "https://example.test", apiKey: "k" },
          models: { "qwen-max": {} },
        },
      },
    };
    expect(catalogModelsForKernel("qwen", settings).map((m) => m.id)).toEqual(["qwen-max"]);
  });

  it("跳过套餐内 enabled:false 的模型（llm / 绑定内核）", () => {
    const providers = {
      p1: {
        id: "p1",
        name: "P1",
        kind: "openai-compatible" as const,
        enabled: true,
        source: "custom" as const,
        options: { baseURL: "https://example.test", apiKey: "k" },
        models: {
          "m-on": {},
          "m-off": { enabled: false },
        },
        defaultModelId: "m-on",
      },
    };
    const llm = catalogModelsForKernel("llm", { ...DEFAULT_SETTINGS_FOR_TEST, providers });
    expect(llm.map((m) => m.id)).toEqual(["p1/m-on"]);
    const codex = catalogModelsForKernel("codex", {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: { codex: { provider: "p1" } },
      providers,
    });
    expect(codex.map((m) => m.id)).toEqual(["m-on"]);
    const pi = catalogModelsForKernel("pi", {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: { pi: { provider: "p1" } },
      providers,
    });
    expect(pi.map((m) => m.id)).toEqual(["p1/m-on"]);
  });

  it("非直连内核（opencode/claude 等）过滤 foreign builtin: provider 路由回填", () => {
    const foreign = "builtin:opencode-go-messages/deepseek-v4.1-flash";
    const opencode = catalogModelsForKernel("opencode", DEFAULT_SETTINGS_FOR_TEST, foreign);
    expect(opencode).toEqual([]);
    const claude = catalogModelsForKernel("claude", DEFAULT_SETTINGS_FOR_TEST, foreign);
    expect(claude.map((m) => m.id)).not.toContain(foreign);
  });

  it("非直连内核（opencode/claude 等）过滤自定义 provider 路由回填", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      providers: {
        "custom-prov": {
          id: "custom-prov",
          name: "Custom Provider",
          kind: "openai-compatible" as const,
          enabled: true,
          source: "custom" as const,
          options: { baseURL: "https://custom.test", apiKey: "key" },
          models: { "custom-model": {} },
        },
      },
    };
    const foreign = "custom-prov/custom-model";
    const opencode = catalogModelsForKernel("opencode", settings, foreign);
    expect(opencode).toEqual([]);
    const claude = catalogModelsForKernel("claude", settings, foreign);
    expect(claude.map((m) => m.id)).not.toContain(foreign);
    // llm 正常保留该路由
    const llm = catalogModelsForKernel("llm", settings, foreign);
    expect(llm.map((m) => m.id)).toContain(foreign);
  });

  it("isForeignProviderRoute 准确判定各类内核与路由归属", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: { pi: { provider: "p1" } },
      providers: twoProviders,
    };
    // builtin 路由：对非直连内核皆为 foreign，对 llm 为合法
    expect(isForeignProviderRoute("opencode", "builtin:opencode-go-messages/deepseek-v4.1-flash", settings)).toBe(true);
    expect(isForeignProviderRoute("claude", "builtin:opencode-go-messages/deepseek-v4.1-flash", settings)).toBe(true);
    expect(isForeignProviderRoute("llm", "builtin:opencode-go-messages/deepseek-v4.1-flash", settings)).toBe(false);

    // 自定义 provider 路由：对非直连内核皆为 foreign，对 llm 为合法
    expect(isForeignProviderRoute("opencode", "p1/gpt-4.1", settings)).toBe(true);
    expect(isForeignProviderRoute("claude", "p1/gpt-4.1", settings)).toBe(true);
    expect(isForeignProviderRoute("llm", "p1/gpt-4.1", settings)).toBe(false);

    // pi 内核：绑定了 p1，则 p1/gpt-4.1 不为 foreign，未绑定的 p2/m 为 foreign
    expect(isForeignProviderRoute("pi", "p1/gpt-4.1", settings)).toBe(false);
    expect(isForeignProviderRoute("pi", "p2/other-model", settings)).toBe(true);

    // 原生模型：不是 provider 路由
    expect(isForeignProviderRoute("claude", "sonnet", settings)).toBe(false);
    expect(isForeignProviderRoute("opencode", "zhipuai-coding-plan/glm-5.3", settings)).toBe(false);

    // isProviderRoute 直接校验
    expect(isProviderRoute("builtin:opencode-go-messages/deepseek-v4.1-flash", settings)).toBe(true);
    expect(isProviderRoute("p1/gpt-4.1", settings)).toBe(true);
    expect(isProviderRoute("sonnet", settings)).toBe(false);
    expect(isProviderRoute(undefined, settings)).toBe(false);
  });

  it("assembleStartOptions 与 buildStartArgs 清洗非直连内核的异构模型", () => {
    const settings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      providers: twoProviders,
    };
    const startArgs = { args: [], program: "opencode" };
    const foreignBuiltin = "builtin:opencode-go-messages/deepseek-v4.1-flash";
    const foreignCustom = "p1/gpt-4.1";

    // opencode: builtin 与 custom 均被清洗为 undefined
    expect(assembleStartOptions("opencode", { cwd: "/tmp", model: foreignBuiltin }, startArgs, settings).model).toBeUndefined();
    expect(assembleStartOptions("opencode", { cwd: "/tmp", model: foreignCustom }, startArgs, settings).model).toBeUndefined();

    // llm: builtin 与 custom 均正常保留
    expect(assembleStartOptions("llm", { cwd: "/tmp", model: foreignBuiltin }, startArgs, settings).model).toBe(foreignBuiltin);
    expect(assembleStartOptions("llm", { cwd: "/tmp", model: foreignCustom }, startArgs, settings).model).toBe(foreignCustom);

    // buildStartArgs: claude 不会将 foreignCustom 拼进 --model
    const claudeBuiltinArgs = buildStartArgs("claude", { cwd: "/tmp", model: foreignBuiltin }, settings, "/app", false, "/app");
    expect(claudeBuiltinArgs.args).not.toContain(foreignBuiltin);
    const claudeCustomArgs = buildStartArgs("claude", { cwd: "/tmp", model: foreignCustom }, settings, "/app", false, "/app");
    expect(claudeCustomArgs.args).not.toContain(foreignCustom);
  });
});
