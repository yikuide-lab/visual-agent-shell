// @vitest-environment node
import { describe, expect, it } from "vitest";
import { descriptorFor, builtinProgram } from "../src/shared/kernels";
import { isAllowedProgram, isBuiltinKernelId } from "../src/shared/protocol";
import { buildStartArgs, createAdapter, probeKernels } from "../src/main/kernels/registry";
import {
  AcpKernelAdapter,
  pickAcpModelTable,
  stripAgyModelSuffix,
} from "../src/main/kernels/acp/adapter";
import type { AcpConfigOption } from "../src/main/kernels/acp/client";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { kernelVisual } from "../src/renderer/components/KernelChips";

describe("agy (Google Antigravity ACP 内核)", () => {
  it("协议与内核定义符合 BuiltinKernelId 与 ACP 标准", () => {
    expect(isBuiltinKernelId("agy")).toBe(true);
    expect(isAllowedProgram("agy")).toBe(true);
    // agy-acp 仍留在白名单供自定义内核，但内置 agy 不再优先它
    expect(isAllowedProgram("agy-acp")).toBe(true);

    const desc = descriptorFor("agy");
    expect(desc.kernel).toBe("agy");
    expect(desc.protocol).toBe("acp");
    expect(desc.label).toContain("agy");
    expect(desc.homepage).toBe("https://antigravity.google");
    expect(desc.hint).toContain("bin: agy");
    expect(desc.hint).not.toContain("agy-acp");
    expect(desc.loginHint).toContain("agy acp --login");
    expect(builtinProgram("agy")).toBe("agy");
    expect(desc.argPresets?.some((p) => p.args.includes("--sandbox"))).toBe(true);
  });

  it("createAdapter('agy') 返回 AcpKernelAdapter 实例", () => {
    const adapter = createAdapter("agy");
    expect(adapter).toBeInstanceOf(AcpKernelAdapter);
  });

  it("buildStartArgs: 固定原生 agy acp（不优先 agy-acp）", () => {
    const startArgs = buildStartArgs(
      "agy",
      { cwd: "/tmp" },
      DEFAULT_SETTINGS_FOR_TEST,
      "/mock/root",
      false,
      "/mock/resources",
    );
    expect(startArgs.program).toBe("agy");
    expect(startArgs.args[0]).toBe("acp");
  });

  it("buildStartArgs: --settings 前置到 acp 之前，其余参数在后", () => {
    const customSettings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: {
        agy: {
          args: ["--settings", '{"permissions":{"deny":["write(*)"]}}', "--sandbox"],
          env: { AGY_TEST_VAR: "1" },
        },
      },
    };
    const startArgs = buildStartArgs(
      "agy",
      { cwd: "/tmp" },
      customSettings,
      "/mock/root",
      false,
      "/mock/resources",
    );
    expect(startArgs.program).toBe("agy");
    expect(startArgs.args).toEqual([
      "--settings",
      '{"permissions":{"deny":["write(*)"]}}',
      "acp",
      "--sandbox",
    ]);
    expect(startArgs.env?.AGY_TEST_VAR).toBe("1");
  });

  it("probeKernels 能够探查 agy 可用性", () => {
    const res = probeKernels(DEFAULT_SETTINGS_FOR_TEST);
    const agyAvail = res.find((k) => k.kernel === "agy");
    expect(agyAvail).toBeDefined();
    expect(agyAvail?.protocol).toBe("acp");
    expect(agyAvail?.defaultCommand).toBe("agy");
  });

  it("kernelVisual 提供视觉标识（icon + 色）", () => {
    const visual = kernelVisual("agy");
    expect(visual).toBeDefined();
    expect(visual.color).toBe("#ea4335");
  });

  it("stripAgyModelSuffix 拆分基础 id 与 thought_level", () => {
    expect(stripAgyModelSuffix("gemini-4-argon-high")).toEqual({
      base: "gemini-4-argon",
      level: "high",
    });
    expect(stripAgyModelSuffix("gemini-4-argon-xhigh")).toEqual({
      base: "gemini-4-argon",
      level: "xhigh",
    });
    expect(stripAgyModelSuffix("gemini-4-argon")).toEqual({ base: "gemini-4-argon" });
  });

  it("pickAcpModelTable: 同时有旧 models 与 configOptions 时以 configOptions 为准", () => {
    const configOptions: AcpConfigOption[] = [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: "gemini-4-argon",
        options: [
          { value: "gemini-4-argon", name: "Argon" },
          { value: "gemini-4-flash", name: "Flash" },
        ],
      },
    ];
    const picked = pickAcpModelTable({
      models: {
        currentModelId: "gemini-4-argon-medium",
        availableModels: [
          { modelId: "gemini-4-argon-low" },
          { modelId: "gemini-4-argon-medium" },
          { modelId: "gemini-4-argon-high" },
        ],
      },
      configOptions,
    });
    expect(picked.fromConfig).toBe(true);
    expect(picked.currentModel).toBe("gemini-4-argon");
    expect(picked.models.map((m) => m.id)).toEqual(["gemini-4-argon", "gemini-4-flash"]);
  });
});
