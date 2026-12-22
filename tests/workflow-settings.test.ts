import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CAPABILITY_PRESETS,
  defaultWorkflowSettings,
  normalizeWorkflowSettings,
  physicalBindingFingerprint,
  pickAvailableBindingModel,
  pruneUnavailableBindingModels,
  resolveDefaultCapability,
  resolveModelRoute,
} from "../src/shared/workflow-settings";
import {
  getWorkflowSettingsPath,
  listWorkflowModelRoutes,
  loadWorkflowSettings,
  pruneStaleWorkflowBindings,
  saveWorkflowSettings,
} from "../src/main/workflow-settings";
import type { ProviderEntry } from "../src/shared/providers";
import { pruneUnavailableModelProfileRoutes } from "../src/shared/model-profiles";

let userData = "";
beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-wf-settings-"));
});
afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true });
});

describe("pickAvailableBindingModel", () => {
  it("无白名单时取首条；有白名单时跳过失效并在空白名单时返回 undefined", () => {
    expect(pickAvailableBindingModel(["a/gone", "b/alive"])).toBe("a/gone");
    expect(pickAvailableBindingModel(["a/gone", "b/alive"], ["b/alive"])).toBe("b/alive");
    expect(pickAvailableBindingModel(["a/gone"], ["b/alive"])).toBeUndefined();
    expect(pickAvailableBindingModel(["a/gone"], [])).toBeUndefined();
    expect(pickAvailableBindingModel(["group:pool"], [])).toBeUndefined();
    expect(pickAvailableBindingModel(["group:pool"], new Set())).toBeUndefined();
    expect(pickAvailableBindingModel(["group:pool"], ["p/m"])).toBe("group:pool");
  });
});

describe("pruneUnavailableBindingModels", () => {
  it("保留可用与 group:x，剔除缺失路由；空 models 保留条目", () => {
    const base = {
      ...defaultWorkflowSettings(),
      routeBindings: [
        {
          domain: "general",
          difficulty: "standard",
          role: "coding",
          models: ["p/alive", "builtin:moonshot-kimi/k3-256k", "group:failover"],
        },
        {
          domain: "general",
          difficulty: "standard",
          role: "review",
          models: ["gone/dead"],
        },
      ],
      capabilityBindings: [
        {
          capability: "writing",
          difficulty: "standard" as const,
          models: ["p/alive", "gone/dead"],
        },
      ],
    };
    const { settings, removed } = pruneUnavailableBindingModels(base, ["p/alive", "group:failover"]);
    expect(removed).toEqual(["builtin:moonshot-kimi/k3-256k", "gone/dead"]);
    expect(settings.routeBindings).toEqual([
      {
        domain: "general",
        difficulty: "standard",
        role: "coding",
        models: ["p/alive", "group:failover"],
      },
      {
        domain: "general",
        difficulty: "standard",
        role: "review",
        models: [],
      },
    ]);
    expect(settings.capabilityBindings).toEqual([
      { capability: "writing", difficulty: "standard", models: ["p/alive"] },
    ]);
  });
});

describe("physicalBindingFingerprint", () => {
  it("绑定顺序无关且默认角色影响指纹", () => {
    const a = physicalBindingFingerprint({
      ...defaultWorkflowSettings(),
      routeBindings: [
        { domain: "general", difficulty: "standard", role: "coding", models: ["p/m1"] },
        { domain: "general", difficulty: "standard", role: "review", models: ["p/m2"] },
      ],
    });
    const b = physicalBindingFingerprint({
      ...defaultWorkflowSettings(),
      routeBindings: [
        { domain: "general", difficulty: "standard", role: "review", models: ["p/m2"] },
        { domain: "general", difficulty: "standard", role: "coding", models: ["p/m1"] },
      ],
    });
    expect(a).toBe(b);
    const c = physicalBindingFingerprint({
      ...defaultWorkflowSettings(),
      defaultRole: "review",
      routeBindings: [
        { domain: "general", difficulty: "standard", role: "coding", models: ["p/m1"] },
        { domain: "general", difficulty: "standard", role: "review", models: ["p/m2"] },
      ],
    });
    expect(c).not.toBe(a);
  });
});

describe("normalizeWorkflowSettings", () => {
  it("缺省返回 VAS 安全默认（workspace-only + heal）", () => {
    const d = defaultWorkflowSettings();
    expect(d.scriptPolicy).toBe("workspace-only");
    expect(d.defaultOnFailure).toBe("heal");
    expect(d.defaultRetries).toBe(2);
    expect(CAPABILITY_PRESETS).toContain("coding");
  });

  it("归一化非法字段并兼容 defaultBias → defaultCapability", () => {
    const n = normalizeWorkflowSettings({
      defaultBias: "review",
      defaultRetries: -1,
      defaultOnFailure: "nope",
      scriptPolicy: "weird",
      capabilityBindings: [
        { capability: "coding", model: "builtin:x/glm-5" },
        { capability: "coding", model: "dup/skip" },
        { capability: "  ", model: "a/b" },
        { capability: "analysis", model: "noid" },
      ],
    });
    expect(n.defaultCapability).toBe("review");
    expect(n.defaultBias).toBe("review");
    expect(n.defaultRetries).toBe(2);
    expect(n.defaultOnFailure).toBe("heal");
    expect(n.scriptPolicy).toBe("workspace-only");
    expect(n.capabilityBindings).toEqual([
      { capability: "coding", difficulty: "standard", models: ["builtin:x/glm-5"] },
    ]);
  });

  it("resolveDefaultCapability 优先 defaultCapability", () => {
    expect(resolveDefaultCapability({ defaultCapability: "writing", defaultBias: "coding" })).toBe(
      "writing",
    );
    expect(resolveDefaultCapability({ defaultBias: "analysis" })).toBe("analysis");
  });

  it("resolveModelRoute：step.model > capabilityBindings > providers bias", () => {
    const settings = normalizeWorkflowSettings({
      defaultCapability: "coding",
      capabilityBindings: [{ capability: "review", model: "p1/m-review" }],
      providers: [{ id: "legacy", model: "p2/m-code", bias: ["coding"] }],
    });
    expect(resolveModelRoute(settings, { model: "explicit/route" })).toEqual({
      provider: "explicit",
      model: "route",
    });
    expect(resolveModelRoute(settings, { capability: "review" })).toEqual({
      provider: "p1",
      model: "m-review",
    });
    expect(resolveModelRoute(settings, {})).toEqual({ provider: "p2", model: "m-code" });
  });
});

describe("load/saveWorkflowSettings", () => {
  it("缺文件返回默认；保存后可再读", () => {
    expect(loadWorkflowSettings(userData)).toEqual(defaultWorkflowSettings());
    const saved = saveWorkflowSettings(userData, {
      defaultCapability: "analysis",
      defaultRetries: 3,
      defaultOnFailure: "skip",
      scriptPolicy: "deny",
      capabilityBindings: [
        { capability: "analysis", difficulty: "standard", models: ["prov/model-a"] },
      ],
      maxRetainedRuns: 10,
      maxRunAgeDays: 7,
    });
    expect(saved.defaultCapability).toBe("analysis");
    expect(saved.scriptPolicy).toBe("deny");
    expect(fs.existsSync(getWorkflowSettingsPath(userData))).toBe(true);
    const loaded = loadWorkflowSettings(userData);
    expect(loaded.defaultRetries).toBe(3);
    expect(loaded.capabilityBindings).toEqual([
      { capability: "analysis", difficulty: "standard", models: ["prov/model-a"] },
    ]);
    expect(loaded.maxRetainedRuns).toBe(10);
  });

  it("损坏 JSON 回落默认", () => {
    const file = getWorkflowSettingsPath(userData);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not-json", "utf8");
    expect(loadWorkflowSettings(userData)).toEqual(defaultWorkflowSettings());
  });
});

describe("pruneStaleWorkflowBindings", () => {
  it("落盘剔除失效路由", () => {
    saveWorkflowSettings(userData, {
      ...defaultWorkflowSettings(),
      routeBindings: [
        {
          domain: "general",
          difficulty: "standard",
          role: "aquaculture-reviewer",
          models: ["builtin:moonshot-kimi/k3-256k", "p/alive"],
        },
      ],
    });
    const providers: Record<string, ProviderEntry> = {
      p: {
        id: "p",
        name: "P",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://x" },
        models: { alive: {} },
        defaultModelId: "alive",
      },
    };
    const { removed, settings } = pruneStaleWorkflowBindings(userData, providers);
    expect(removed).toEqual(["builtin:moonshot-kimi/k3-256k"]);
    expect(settings.routeBindings?.[0]?.models).toEqual(["p/alive"]);
    expect(loadWorkflowSettings(userData).routeBindings?.[0]?.models).toEqual(["p/alive"]);
  });
});

describe("pruneUnavailableModelProfileRoutes", () => {
  it("剔除方案草稿中的失效 routeBindings", () => {
    const { modelProfiles, removed, changed } = pruneUnavailableModelProfileRoutes(
      {
        activeId: "go",
        profiles: [
          {
            id: "go",
            defaultKernel: "pi",
            enabledProviderIds: ["p"],
            kernelProviders: {},
            routeBindings: [
              {
                domain: "general",
                difficulty: "standard",
                role: "coding",
                models: ["builtin:moonshot-kimi/k3-256k", "p/alive"],
              },
            ],
          },
        ],
      },
      ["p/alive"],
    );
    expect(changed).toBe(true);
    expect(removed).toEqual(["builtin:moonshot-kimi/k3-256k"]);
    expect(modelProfiles?.profiles[0]?.routeBindings?.[0]?.models).toEqual(["p/alive"]);
  });
});

describe("listWorkflowModelRoutes", () => {
  it("展开 enabled providers 的 models", () => {
    const providers: Record<string, ProviderEntry> = {
      "builtin:a": {
        id: "builtin:a",
        name: "套餐 A",
        kind: "anthropic",
        enabled: true,
        source: "builtin",
        options: { baseURL: "https://x" },
        models: { "m-1": {}, "m-2": {} },
        defaultModelId: "m-1",
      },
      off: {
        id: "off",
        name: "关闭",
        kind: "openai-compatible",
        enabled: false,
        source: "custom",
        options: { baseURL: "https://y" },
        models: { "m-x": {} },
      },
    };
    const routes = listWorkflowModelRoutes(providers);
    expect(routes.map((r) => r.value).sort()).toEqual(["builtin:a/m-1", "builtin:a/m-2"]);
    expect(routes.every((r) => r.label.includes("套餐 A"))).toBe(true);
    expect(routes[0]).toMatchObject({
      providerId: "builtin:a",
      providerName: "套餐 A",
      kind: "anthropic",
    });
    expect(routes.map((r) => r.modelId).sort()).toEqual(["m-1", "m-2"]);
  });

  it("跳过套餐内 enabled:false 的模型", () => {
    const providers: Record<string, ProviderEntry> = {
      p: {
        id: "p",
        name: "P",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://x" },
        models: { on: {}, off: { enabled: false } },
        defaultModelId: "on",
      },
    };
    expect(listWorkflowModelRoutes(providers).map((r) => r.value)).toEqual(["p/on"]);
  });

  it("附带 routeGroups 为 group:id 选项（排在物理模型前）", () => {
    const providers: Record<string, ProviderEntry> = {
      p: {
        id: "p",
        name: "P",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "https://x" },
        models: { m: {} },
        defaultModelId: "m",
      },
    };
    const routes = listWorkflowModelRoutes(providers, {
      routeGroups: [
        { id: "cheap", label: "廉价池", candidates: ["p/m", "q/n"] },
        { id: "off", enabled: false, candidates: ["p/m"] },
      ],
    });
    expect(routes[0]?.value).toBe("group:cheap");
    expect(routes[0]?.label).toContain("廉价池");
    expect(routes.some((r) => r.value === "group:off")).toBe(false);
    expect(routes.map((r) => r.value)).toContain("p/m");
  });
});
