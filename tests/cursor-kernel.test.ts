// @vitest-environment node
import { describe, expect, it } from "vitest";
import { descriptorFor, builtinProgram } from "../src/shared/kernels";
import { isAllowedProgram, isBuiltinKernelId } from "../src/shared/protocol";
import { buildStartArgs, createAdapter, probeKernels } from "../src/main/kernels/registry";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { kernelVisual } from "../src/renderer/components/KernelChips";

describe("cursor (Cursor Agent ACP 内核)", () => {
  it("协议与内核定义符合 BuiltinKernelId 与 ACP 标准", () => {
    expect(isBuiltinKernelId("cursor")).toBe(true);
    expect(isAllowedProgram("cursor-agent")).toBe(true);
    // agent 仍在白名单供自定义内核；内置 cursor 只启动 cursor-agent
    expect(isAllowedProgram("agent")).toBe(true);

    const desc = descriptorFor("cursor");
    expect(desc.kernel).toBe("cursor");
    expect(desc.protocol).toBe("acp");
    expect(desc.label).toContain("Cursor");
    expect(desc.homepage).toBe("https://cursor.com");
    expect(desc.hint).toContain("cursor-agent");
    expect(desc.hint).not.toMatch(/\/ agent/);
    expect(desc.loginHint).toContain("cursor-agent login");
    expect(builtinProgram("cursor")).toBe("cursor-agent");
  });

  it("createAdapter('cursor') 返回 AcpKernelAdapter 实例", () => {
    const adapter = createAdapter("cursor");
    expect(adapter).toBeInstanceOf(AcpKernelAdapter);
  });

  it("buildStartArgs: 固定 cursor-agent acp（不回退 agent）", () => {
    const startArgs = buildStartArgs(
      "cursor",
      { cwd: "/tmp" },
      DEFAULT_SETTINGS_FOR_TEST,
      "/mock/root",
      false,
      "/mock/resources",
    );
    expect(startArgs.program).toBe("cursor-agent");
    expect(startArgs.args[0]).toBe("acp");
  });

  it("buildStartArgs: 附加用户参数与环境变量", () => {
    const customSettings = {
      ...DEFAULT_SETTINGS_FOR_TEST,
      kernels: {
        cursor: {
          args: ["--verbose"],
          env: { CURSOR_TEST_VAR: "1" },
        },
      },
    };
    const startArgs = buildStartArgs(
      "cursor",
      { cwd: "/tmp" },
      customSettings,
      "/mock/root",
      false,
      "/mock/resources",
    );
    expect(startArgs.args).toContain("--verbose");
    expect(startArgs.args[0]).toBe("acp");
    expect(startArgs.env?.CURSOR_TEST_VAR).toBe("1");
  });

  it("probeKernels 能够探查 cursor-agent 可用性", () => {
    const res = probeKernels(DEFAULT_SETTINGS_FOR_TEST);
    const cursorAvail = res.find((k) => k.kernel === "cursor");
    expect(cursorAvail).toBeDefined();
    expect(cursorAvail?.protocol).toBe("acp");
    expect(cursorAvail?.defaultCommand).toBe("cursor-agent");
  });

  it("kernelVisual 提供视觉标识（icon + 色）", () => {
    const visual = kernelVisual("cursor");
    expect(visual).toBeDefined();
    expect(visual.color).toBe("#f54e00");
  });
});
