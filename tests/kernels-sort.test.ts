import { describe, expect, it } from "vitest";
import {
  isWorkflowEphemeralEligibleKernel,
  sortKernelsForUi,
} from "../src/shared/kernels";

describe("sortKernelsForUi", () => {
  it("workflow 置顶，llm 第二，其余保持相对顺序", () => {
    const input = [
      { kernel: "pi" },
      { kernel: "claude" },
      { kernel: "llm" },
      { kernel: "workflow" },
      { kernel: "codex" },
    ];
    expect(sortKernelsForUi(input).map((k) => k.kernel)).toEqual([
      "workflow",
      "llm",
      "pi",
      "claude",
      "codex",
    ]);
  });
});

describe("isWorkflowEphemeralEligibleKernel", () => {
  it("允许主流 ACP / 非 ACP，排除 workflow 自身", () => {
    expect(isWorkflowEphemeralEligibleKernel("claude")).toBe(true);
    expect(isWorkflowEphemeralEligibleKernel("agy")).toBe(true);
    expect(isWorkflowEphemeralEligibleKernel("cursor")).toBe(true);
    expect(isWorkflowEphemeralEligibleKernel("llm")).toBe(true);
    expect(isWorkflowEphemeralEligibleKernel("workflow")).toBe(false);
    expect(isWorkflowEphemeralEligibleKernel("")).toBe(false);
  });
});
