// @vitest-environment node
import { spawnSync } from "node:child_process";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PiKernelAdapter } from "../src/main/kernels/pi/adapter";

/**
 * 审计补齐：真 pi 端到端冒烟。
 * 此前两轮「修好了」均基于手动终端验证 + mock 测试——第二翻车（kimi-coding OAuth
 * 失效 → pi accept 回合后永久静默/turn_end(error) 静默收尾）正是对真 pi 行为的
 * 假设错误。本测试把真实 `pi` 二进制跑完整回合，锚定核心不变量：
 * **回合永不静默收尾**——要么有助手输出 + 正常收尾，要么有可见的错误报错。
 * （无 pi 的环境自动跳过，同回滚演练之于 git。）
 */

const hasPi = spawnSync("which", ["pi"], { encoding: "utf8" }).status === 0;
const PROJECT_ROOT = path.resolve(__dirname, "..");

describe.skipIf(!hasPi)("真 pi 端到端（adapter → pi --mode rpc → 完整回合）", () => {
  const adapter = new PiKernelAdapter();

  afterAll(() => {
    void adapter.dispose();
  });

  it(
    "回合永不静默：助手输出 + end_turn，或可见错误报错（其一必须成立）",
    async () => {
      const chunks: string[] = [];
      const notices: string[] = [];
      let stop: string | null = null;
      adapter.onEvent((e) => {
        if (e.type === "assistant.chunk") chunks.push((e as { text: string }).text);
        if (e.type === "turn.completed") stop = (e as { stopReason: string }).stopReason;
        if (e.type === "notify") notices.push((e as { message: string }).message);
      });
      // 真实启动参数（registry defaultArgs 同款）
      await adapter.start({ cwd: PROJECT_ROOT, args: ["--mode", "rpc"] } as never);
      await adapter.prompt([{ type: "text", text: "只回答一个字：好" }]);

      const happy = chunks.join("").trim().length > 0 && stop === "end_turn";
      const loudFailure = stop === "error" && notices.some((n) => n.length > 0);
      expect(happy || loudFailure).toBe(true);
      // 无论哪条路，都不允许既无输出又无报错的静默收尾
      if (!happy) {
        expect(notices.join("\n")).toMatch(/错误|失败|超时|无内核事件/);
      }
    },
    // 真网络回合在全套并行下偶发超时边缘：retry 1 稳定 verify 门
    { timeout: 180_000, retry: 1 },
  );
});
