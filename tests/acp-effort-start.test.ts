// @vitest-environment node
import { describe, expect, it, afterEach, vi } from "vitest";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import { fixtureAcpStart } from "./acp-fixture";
import type { SessionStartOptions } from "../src/shared/protocol";

/**
 * 回归：启动时「切模型 + 设 effort」应串行生效。
 * 旧实现在 setModel 的 then 回调里读 pendingEffort，而外层同步把它置为 undefined，
 * 导致带 effort 的启动在切换模型后 effort 丢失。
 */

const CWD = "/tmp";
const LITE = "mock-group/mock-lite";

describe("启动时 model + effort 串行生效（回归）", () => {
  let adapter: AcpKernelAdapter | undefined;

  afterEach(async () => {
    vi.restoreAllMocks();
    await adapter?.dispose();
    adapter = undefined;
  });

  it("切换到非当前模型时，模型切完后仍会下发 effort", async () => {
    const spy = vi.spyOn(AcpKernelAdapter.prototype, "setEffort");
    adapter = new AcpKernelAdapter("opencode");
    const opts = {
      ...fixtureAcpStart(CWD, { model: LITE, env: { MOCK_ACP_CONFIG_OPTIONS: "1" } }),
      effort: "low",
    } as SessionStartOptions;
    await adapter.start(opts);
    expect(spy).toHaveBeenCalledWith("low");
  }, 15_000);

  it("模型已是当前模型时，effort 仍直接下发（既有路径不退化）", async () => {
    const spy = vi.spyOn(AcpKernelAdapter.prototype, "setEffort");
    adapter = new AcpKernelAdapter("opencode");
    const opts = {
      ...fixtureAcpStart(CWD, { env: { MOCK_ACP_CONFIG_OPTIONS: "1" } }),
      effort: "low",
    } as SessionStartOptions;
    await adapter.start(opts);
    expect(spy).toHaveBeenCalledWith("low");
  }, 15_000);
});
