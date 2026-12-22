import { describe, expect, it } from "vitest";
import {
  providerIsUsable,
  resolveFallbackKernel,
  resolvePickerKernel,
} from "../src/shared/default-kernel";
import type { ProviderEntry } from "../src/shared/providers";

function entry(partial: Partial<ProviderEntry> & Pick<ProviderEntry, "options">): ProviderEntry {
  return {
    id: "p",
    name: "P",
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    models: {},
    ...partial,
  };
}

describe("providerIsUsable", () => {
  it("仅 Base URL、无 API Key 仍可用（本机网关）", () => {
    expect(
      providerIsUsable(entry({ options: { baseURL: "http://127.0.0.1:8080" } })),
    ).toBe(true);
  });

  it("缺 Base URL 或未启用则不可用", () => {
    expect(providerIsUsable(entry({ options: { apiKey: "k" } }))).toBe(false);
    expect(
      providerIsUsable(
        entry({ enabled: false, options: { baseURL: "http://127.0.0.1:8080", apiKey: "k" } }),
      ),
    ).toBe(false);
  });
});

const kernels = [
  { kernel: "workflow", available: true },
  { kernel: "llm", available: true },
  { kernel: "claude", available: true },
  { kernel: "pi", available: false },
];

describe("resolvePickerKernel", () => {
  it("有可用外部 CLI 时用列表第一项，不选已移除 mock / workflow / llm", () => {
    expect(
      resolvePickerKernel({
        kernels,
        settingsDefault: "mock",
        hasUsableProvider: true,
        hasEnabledWorkflow: true,
      }),
    ).toBe("claude");
  });

  it("没有外部 CLI 但有可用套餐时用 llm", () => {
    expect(
      resolvePickerKernel({
        kernels: kernels.filter((k) => k.kernel !== "claude"),
        settingsDefault: "mock",
        hasUsableProvider: true,
        hasEnabledWorkflow: true,
      }),
    ).toBe("llm");
  });

  it("仅有已启用工作流时用 workflow，三条都空则不预选", () => {
    const bare = kernels.filter((k) => k.kernel !== "claude");
    expect(
      resolvePickerKernel({
        kernels: bare,
        settingsDefault: undefined,
        hasUsableProvider: false,
        hasEnabledWorkflow: true,
      }),
    ).toBe("workflow");
    expect(
      resolvePickerKernel({
        kernels: bare,
        settingsDefault: "mock",
        hasUsableProvider: false,
        hasEnabledWorkflow: false,
      }),
    ).toBeNull();
  });

  it("已保存且当前可用的默认不被覆盖", () => {
    expect(
      resolvePickerKernel({
        kernels,
        settingsDefault: "pi",
        hasUsableProvider: true,
        hasEnabledWorkflow: false,
      }),
    ).toBe("claude");
    expect(
      resolvePickerKernel({
        kernels: kernels.map((k) => (k.kernel === "pi" ? { ...k, available: true } : k)),
        settingsDefault: "pi",
        hasUsableProvider: true,
        hasEnabledWorkflow: false,
      }),
    ).toBe("pi");
  });

  it("已保存 llm 但无可用套餐时让出给外部 CLI", () => {
    expect(
      resolvePickerKernel({
        kernels,
        settingsDefault: "llm",
        hasUsableProvider: false,
        hasEnabledWorkflow: false,
      }),
    ).toBe("claude");
  });
});

describe("resolveFallbackKernel", () => {
  it("picker 为空时回落 llm", () => {
    expect(
      resolveFallbackKernel({
        kernels: [{ kernel: "workflow", available: false }, { kernel: "llm", available: false }],
        settingsDefault: "mock",
        hasUsableProvider: false,
        hasEnabledWorkflow: false,
      }),
    ).toBe("llm");
  });
});
