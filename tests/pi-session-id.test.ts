// @vitest-environment node
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const command = vi.fn();

vi.mock("../src/main/kernels/pi/client", () => ({
  PiRpcClient: class {
    constructor(
      _kernel: unknown,
      _args: unknown,
      _cwd: unknown,
      _env: unknown,
      _handlers: unknown,
    ) {}
    async start(): Promise<void> {}
    async command(cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
      return command(cmd);
    }
    writeRaw(): void {}
    async dispose(): Promise<void> {}
    stderr(): string[] {
      return [];
    }
    /** 死进程守卫：mock 客户端恒为存活态 */
    exited(): boolean {
      return false;
    }
  },
}));

import { PiKernelAdapter } from "../src/main/kernels/pi/adapter";

describe("pi get_state → kernelSessionId（恢复用）", () => {
  beforeEach(() => {
    command.mockReset();
    command.mockImplementation(async (cmd: Record<string, unknown>) => {
      if (cmd.type === "get_state") {
        return {
          success: true,
          data: {
            sessionId: "01a0d04b-bd3a-7699-8849-d2db5b8f7607",
            model: { id: "m", provider: "p", name: "M" },
          },
        };
      }
      if (cmd.type === "get_available_models") return { success: true, data: { models: [] } };
      return { success: true, data: {} };
    });
  });

  afterEach(() => {
    command.mockReset();
  });

  it("start 后 kernelSessionId 捕获 get_state.sessionId", async () => {
    const adapter = new PiKernelAdapter();
    await adapter.start({ cwd: "/tmp", kernel: "pi", args: [] });
    expect(adapter.kernelSessionId()).toBe("01a0d04b-bd3a-7699-8849-d2db5b8f7607");
    await adapter.dispose();
  });
});
