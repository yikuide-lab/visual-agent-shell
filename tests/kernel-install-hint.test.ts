import { describe, expect, it } from "vitest";
import { PI_INSTALL_CMD, kernelInstallHint, kernelRouteMissingHint } from "../src/shared/kernel-install-hint";

describe("kernel install hint", () => {
  it("点名内核用该 hint；没点名用 pi", () => {
    expect(kernelInstallHint(null)).toBe(PI_INSTALL_CMD);
    expect(kernelInstallHint("kimi")).toContain("kimi-cli");
    expect(kernelInstallHint("custom:missing")).toBe(PI_INSTALL_CMD);
  });

  it("工作流路由缺 hint 时附上 pi，有 hint 时用该内核说明", () => {
    expect(kernelRouteMissingHint("kimi")).toContain("kimi-cli");
    expect(kernelRouteMissingHint("kimi")).not.toContain(PI_INSTALL_CMD);
    const missing = kernelRouteMissingHint("custom:gone");
    expect(missing).toContain("custom:gone");
    expect(missing).toContain(PI_INSTALL_CMD);
  });
});