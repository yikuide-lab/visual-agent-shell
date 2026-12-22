import { describe, expect, it } from "vitest";
import { disableUninstalledKernels, kernelInstalledForToggle } from "../src/shared/kernels";

describe("kernelInstalledForToggle", () => {
  it("未安装的外部内核不能启用", () => {
    expect(kernelInstalledForToggle({ kernel: "pi", available: false })).toBe(false);
  });

  it("已安装但被设置禁用（available 被盖成 false）仍可再打开开关", () => {
    expect(
      kernelInstalledForToggle({
        kernel: "claude",
        available: false,
        resolvedPath: "/usr/bin/claude",
      }),
    ).toBe(true);
  });

  it("workflow / llm 即使探测 available 为 false 也可切换", () => {
    expect(kernelInstalledForToggle({ kernel: "workflow", available: false })).toBe(true);
    expect(kernelInstalledForToggle({ kernel: "llm", available: false })).toBe(true);
  });
});

describe("disableUninstalledKernels", () => {
  it("把仍为启用的未安装内核写回 false，已安装与恒可用内核不动", () => {
    const next = disableUninstalledKernels(
      [
        { kernel: "pi", available: false },
        { kernel: "claude", available: false, resolvedPath: "/usr/bin/claude" },
        { kernel: "workflow", available: true },
        { kernel: "llm", available: true, resolvedPath: "/usr/bin/node" },
        { kernel: "custom:mine", available: false },
      ],
      {
        pi: { enabled: true, args: ["--x"] },
        claude: { enabled: false },
        workflow: { enabled: true },
      },
    );
    expect(next?.pi).toEqual({ enabled: false, args: ["--x"] });
    expect(next?.claude).toEqual({ enabled: false });
    expect(next?.workflow).toEqual({ enabled: true });
    expect(next).not.toHaveProperty("mock");
    expect(next).not.toHaveProperty("custom:mine");
  });

  it("已经是 false 时不再产生补丁", () => {
    expect(
      disableUninstalledKernels([{ kernel: "pi", available: false }], { pi: { enabled: false } }),
    ).toBeNull();
  });
});
