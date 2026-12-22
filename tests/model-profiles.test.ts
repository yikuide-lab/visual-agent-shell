import { describe, expect, it } from "vitest";
import {
  applyModelProfile,
  captureModelProfile,
  isModelProfileEnabled,
  sanitizeModelProfilesSettings,
  sanitizeModelSchemeProfile,
  setModelProfileEnabled,
  slugifyProfileId,
  upsertModelProfile,
} from "../src/shared/model-profiles";
import type { Settings } from "../src/shared/settings";
import type { ProviderEntry } from "../src/shared/providers";

function provider(over: Partial<ProviderEntry> & { id: string }): ProviderEntry {
  return {
    name: over.id,
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: "https://example.com" },
    models: { m1: {} },
    ...over,
  };
}

function baseSettings(over: Partial<Settings> = {}): Settings {
  return {
    defaultKernel: "claude",
    kernels: { claude: { provider: "p-a" }, codex: { provider: "p-b" } },
    customKernels: [],
    recentProjects: [],
    ui: { showThoughts: true, autoExpandTools: false, injectProjectContext: true },
    mcpServers: {},
    skills: { disabled: [], extraRoots: [] },
    plugins: { enabled: {}, sources: [] },
    awf: { baseUrl: "https://awf.example" },
    providers: {
      "p-a": provider({ id: "p-a", enabled: true }),
      "p-b": provider({ id: "p-b", enabled: false }),
      "p-c": provider({ id: "p-c", enabled: true }),
    },
    hooks: [],
    ...over,
  };
}

describe("sanitizeModelSchemeProfile", () => {
  it("拒绝非法 id / 缺 defaultKernel", () => {
    expect(sanitizeModelSchemeProfile({ id: "1bad", defaultKernel: "claude" })).toBeNull();
    expect(sanitizeModelSchemeProfile({ id: "ok", defaultKernel: "" })).toBeNull();
  });

  it("规范化启用集与内核绑定、routeBindings", () => {
    const p = sanitizeModelSchemeProfile({
      id: "Weekday",
      label: " 工作日 ",
      defaultKernel: "claude",
      enabledProviderIds: ["p-a", "p-a", "p-c", 1],
      kernelProviders: { claude: "p-a", "": "x", codex: "p-b" },
      routeBindings: [
        { domain: "general", difficulty: "standard", role: "coding", models: ["p-a/m1"] },
      ],
    });
    expect(p).toMatchObject({
      id: "weekday",
      label: "工作日",
      defaultKernel: "claude",
      enabledProviderIds: ["p-a", "p-c"],
      kernelProviders: { claude: "p-a", codex: "p-b" },
    });
    expect(p?.routeBindings).toHaveLength(1);
    expect(isModelProfileEnabled(p!)).toBe(true);
  });

  it("显式 enabled:false 保留；缺省视为启用", () => {
    const off = sanitizeModelSchemeProfile({
      id: "archived",
      defaultKernel: "claude",
      enabled: false,
      enabledProviderIds: [],
      kernelProviders: {},
    });
    expect(off?.enabled).toBe(false);
    expect(isModelProfileEnabled(off!)).toBe(false);

    const on = sanitizeModelSchemeProfile({
      id: "live",
      defaultKernel: "claude",
      enabled: true,
      enabledProviderIds: [],
      kernelProviders: {},
    });
    expect(on?.enabled).toBeUndefined();
    expect(isModelProfileEnabled(on!)).toBe(true);
  });
});

describe("capture / apply / upsert", () => {
  it("capture 当前启用套餐与内核绑定", () => {
    const settings = baseSettings({
      ui: { showThoughts: true, autoExpandTools: false, injectProjectContext: true, modelCostBias: "cheap" },
    });
    const captured = captureModelProfile({
      id: "cheap",
      label: "廉价",
      settings,
      routeBindings: [
        { domain: "general", difficulty: "easy", role: "coding", models: ["p-a/m1"] },
      ],
    });
    expect(captured).toMatchObject({
      id: "cheap",
      defaultKernel: "claude",
      enabledProviderIds: ["p-a", "p-c"],
      kernelProviders: { claude: "p-a", codex: "p-b" },
      modelCostBias: "cheap",
    });
    expect(captured?.routeBindings?.[0]?.models).toEqual(["p-a/m1"]);
  });

  it("upsert 同 id 覆盖含 routeBindings，并保留 enabled", () => {
    const settings = baseSettings();
    const first = captureModelProfile({
      id: "cheap",
      label: "廉价",
      enabled: false,
      settings,
      routeBindings: [
        { domain: "general", difficulty: "easy", role: "coding", models: ["p-a/m1"] },
      ],
    })!;
    const second = captureModelProfile({
      id: "cheap",
      label: "廉价-v2",
      enabled: false,
      settings,
      routeBindings: [
        { domain: "general", difficulty: "hard", role: "review", models: ["p-c/m1"] },
      ],
    })!;
    const list = upsertModelProfile(upsertModelProfile([], first), second);
    expect(list).toHaveLength(1);
    expect(list[0]?.label).toBe("廉价-v2");
    expect(list[0]?.enabled).toBe(false);
    expect(list[0]?.routeBindings?.[0]?.difficulty).toBe("hard");
  });

  it("apply 切换启用集、内核绑定与 activeId", () => {
    const settings = baseSettings({
      modelProfiles: {
        profiles: [
          {
            id: "night",
            defaultKernel: "codex",
            enabledProviderIds: ["p-b"],
            kernelProviders: { claude: "p-b", codex: "p-b" },
            modelCostBias: "ignore",
            routeBindings: [
              { domain: "general", difficulty: "hard", role: "review", models: ["p-b/m1"] },
            ],
          },
        ],
      },
    });
    const profile = settings.modelProfiles!.profiles[0]!;
    const { settingsPatch, routeBindings, rejected } = applyModelProfile(profile, settings);
    expect(rejected).toBeUndefined();
    expect(settingsPatch.defaultKernel).toBe("codex");
    expect(settingsPatch.providers?.["p-a"]?.enabled).toBe(false);
    expect(settingsPatch.providers?.["p-b"]?.enabled).toBe(true);
    expect(settingsPatch.providers?.["p-c"]?.enabled).toBe(false);
    expect(settingsPatch.kernels?.claude?.provider).toBe("p-b");
    expect(settingsPatch.modelProfiles?.activeId).toBe("night");
    expect(settingsPatch.ui?.modelCostBias).toBe("ignore");
    expect(routeBindings).toEqual(profile.routeBindings);
  });

  it("停用 profile 不可 apply", () => {
    const settings = baseSettings({
      modelProfiles: {
        profiles: [
          {
            id: "night",
            enabled: false,
            defaultKernel: "codex",
            enabledProviderIds: ["p-b"],
            kernelProviders: { codex: "p-b" },
          },
        ],
      },
    });
    const profile = settings.modelProfiles!.profiles[0]!;
    const result = applyModelProfile(profile, settings);
    expect(result.rejected).toBe("disabled");
    expect(result.settingsPatch).toEqual({});
    expect(result.routeBindings).toBeUndefined();
  });
});

describe("setModelProfileEnabled / sanitize activeId", () => {
  it("停用 active 后清除 activeId，不要求回滚其它字段", () => {
    const next = setModelProfileEnabled(
      {
        activeId: "a",
        profiles: [
          { id: "a", defaultKernel: "claude", enabledProviderIds: [], kernelProviders: {} },
          { id: "b", defaultKernel: "codex", enabledProviderIds: [], kernelProviders: {} },
        ],
      },
      "a",
      false,
    );
    expect(next.activeId).toBeUndefined();
    expect(next.profiles.find((p) => p.id === "a")?.enabled).toBe(false);
    expect(isModelProfileEnabled(next.profiles.find((p) => p.id === "b")!)).toBe(true);
  });

  it("sanitize 丢弃指向停用方案的 activeId", () => {
    const s = sanitizeModelProfilesSettings({
      activeId: "a",
      profiles: [
        {
          id: "a",
          enabled: false,
          defaultKernel: "claude",
          enabledProviderIds: [],
          kernelProviders: {},
        },
      ],
    });
    expect(s.activeId).toBeUndefined();
    expect(s.profiles[0]?.enabled).toBe(false);
  });
});

describe("sanitizeModelProfilesSettings / slugify", () => {
  it("去重并校验 activeId", () => {
    const s = sanitizeModelProfilesSettings({
      activeId: "missing",
      profiles: [
        { id: "a", defaultKernel: "claude", enabledProviderIds: [], kernelProviders: {} },
        { id: "a", defaultKernel: "codex", enabledProviderIds: [], kernelProviders: {} },
        { id: "b", defaultKernel: "claude", enabledProviderIds: ["x"], kernelProviders: {} },
      ],
    });
    expect(s.profiles.map((p) => p.id)).toEqual(["a", "b"]);
    expect(s.activeId).toBeUndefined();

    const s2 = sanitizeModelProfilesSettings({
      activeId: "B",
      profiles: [{ id: "b", defaultKernel: "claude", enabledProviderIds: [], kernelProviders: {} }],
    });
    expect(s2.activeId).toBe("b");
  });

  it("slugify 冲突时加后缀", () => {
    expect(slugifyProfileId("工作日廉价", new Set())).toMatch(/^p-/);
    expect(slugifyProfileId("weekday-cheap", new Set(["weekday-cheap"]))).toBe("weekday-cheap-2");
  });
});
