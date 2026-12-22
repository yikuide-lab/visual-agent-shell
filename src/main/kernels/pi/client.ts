import { StdioJsonLineClient } from "../json-rpc-client";
import type { KernelId } from "../../../shared/protocol";

/**
 * pi RPC 模式客户端（`pi --mode rpc`）：JSONL over stdio。
 * 命令带可选 id → 对应 {type:"response", id, success}；事件无 id 异步流出。
 * 参考 docs: pi-coding-agent/docs/rpc.md
 * 进程生命周期与 pending 表见 StdioJsonLineClient。
 */

export interface PiModel {
  id: string;
  name?: string;
  provider: string;
  reasoning?: boolean;
  contextWindow?: number;
  [k: string]: unknown;
}

export interface PiHandlers {
  onEvent: (event: Record<string, unknown>) => void;
  onProcessExit: (info: { code: number | null; signal: string | null }) => void;
}

export class PiRpcClient extends StdioJsonLineClient {
  private readonly handlers: PiHandlers;
  private readonly timeoutMs: number;

  constructor(
    kernel: KernelId,
    args: string[],
    cwd: string,
    env: Record<string, string> | undefined,
    handlers: PiHandlers,
    timeoutMs = 120_000,
  ) {
    super({
      kernel,
      args,
      cwd,
      env,
      defaultTimeoutMs: timeoutMs,
      onProcessExit: (info) => handlers.onProcessExit(info),
    });
    this.handlers = handlers;
    this.timeoutMs = timeoutMs;
  }

  async start(): Promise<void> {
    await this.spawnProcess("pi");
  }

  /** 发送命令并等待 response。 */
  async command(cmd: Record<string, unknown>, timeoutMs = this.timeoutMs): Promise<Record<string, unknown>> {
    const id = this.allocIdString();
    const pending = this.trackPending(id, timeoutMs, `pi 命令超时: ${String(cmd.type)}`);
    if (!this.tryWrite({ ...cmd, id })) {
      this.cancelPending(id, new Error("pi 进程不可写（可能已退出）"));
    }
    return pending as Promise<Record<string, unknown>>;
  }

  /** 无响应命令（abort / extension_ui_response 等）：写入失败静默（与原实现一致）。 */
  writeRaw(cmd: Record<string, unknown>): void {
    this.tryWrite(cmd);
  }

  protected handleMessage(msg: Record<string, unknown>): void {
    if (msg.type === "response" && typeof msg.id === "string") {
      this.settlePending(msg.id, (entry) => {
        if (msg.success === true) entry.resolve(msg);
        else entry.reject(new Error(String(msg.error ?? "pi 命令失败")));
      });
      return;
    }

    if (typeof msg.type === "string") {
      this.handlers.onEvent(msg);
    }
  }
}
