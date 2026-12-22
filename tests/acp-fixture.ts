import path from "node:path";
import type { AllowedProgram, KernelId, SessionStartOptions } from "../src/shared/protocol";
import { assembleStartOptions } from "../src/main/kernels/registry";

const PROJECT_ROOT = path.resolve(__dirname, "..");

/** 测试用 ACP 夹具脚本（非产品内核）。 */
export const MOCK_AGENT_JS = path.join(PROJECT_ROOT, "resources", "mock-agent.mjs");

/** 用合法 KernelId + 覆盖 program/args 跑 mock-agent.mjs。 */
export function fixtureAcpStart(
  cwd: string,
  opts?: { resumeKernelSession?: string; model?: string; env?: Record<string, string> },
): SessionStartOptions {
  const startArgs = {
    args: [MOCK_AGENT_JS],
    program: "node" as AllowedProgram,
    env: opts?.env,
  };
  return {
    ...assembleStartOptions(
      "llm" as KernelId,
      {
        cwd,
        resumeKernelSession: opts?.resumeKernelSession,
        model: opts?.model,
      },
      startArgs,
    ),
    // 覆盖：用 node 跑 ACP 夹具脚本（llm 适配器本身不 spawn；测试侧仍用 AcpKernelAdapter）
    kernel: "opencode" as KernelId,
    args: startArgs.args,
    program: startArgs.program,
    env: opts?.env,
  };
}
