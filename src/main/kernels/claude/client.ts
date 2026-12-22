import { StdioJsonLineClient } from "../json-rpc-client";
import type { KernelId } from "../../../shared/protocol";

/**
 * Claude Code stream-json 客户端（`claude --print --input-format stream-json
 * --output-format stream-json --verbose`）：JSONL over stdio 的长驻会话。
 *
 * 帧：stdin 发 {type:"user", message:{content:[...]}}；stdout 流出
 * system(init) / assistant / user(tool_result) / result 事件；权限等控制流经
 * control_request（带 request_id）→ control_response 应答。
 * 生命周期/pending 复用 StdioJsonLineClient。
 */

export interface ClaudeStreamHandlers {
  /** 除 control_response 外的所有事件帧（system/assistant/user/result…） */
  onEvent: (msg: Record<string, unknown>) => void;
  /** control_request（权限请求等）；用 respondControl 应答 */
  onControlRequest: (msg: { requestId: string; request: Record<string, unknown> }) => void;
  onProcessExit: (info: { code: number | null; signal: string | null }) => void;
  onRawLine?: (line: string) => void;
}

export class ClaudeStreamClient extends StdioJsonLineClient {
  private readonly handlers: ClaudeStreamHandlers;

  constructor(
    kernel: KernelId,
    args: string[],
    cwd: string,
    env: Record<string, string> | undefined,
    handlers: ClaudeStreamHandlers,
    program: string = "claude",
  ) {
    super({
      kernel,
      args,
      cwd,
      env,
      defaultTimeoutMs: 600_000,
      program: program as never,
      onProcessExit: (info) => handlers.onProcessExit(info),
      onRawLine: handlers.onRawLine,
    });
    this.handlers = handlers;
  }

  async start(): Promise<void> {
    await this.spawnProcess("claude");
  }

  /** 发送用户消息（多轮：同一进程继续 write）。 */
  sendUserMessage(text: string): void {
    this.send({
      type: "user",
      message: { role: "user", content: [{ type: "text", text }] },
    });
  }

  /** 应答 control_request（权限 allow/deny、cancel 确认等）。 */
  respondControl(requestId: string, response: Record<string, unknown>): void {
    this.tryWrite({ type: "control_response", request_id: requestId, response });
  }

  /** 尽力中断当前回合（control_request interrupt；内核不支持时静默）。 */
  tryInterrupt(): void {
    this.tryWrite({ type: "control_request", request: { type: "interrupt" } });
  }

  protected handleMessage(msg: Record<string, unknown>): void {
    if (msg.type === "control_request" && typeof msg.request_id === "string") {
      this.handlers.onControlRequest({
        requestId: msg.request_id,
        request: (msg.request as Record<string, unknown>) ?? {},
      });
      return;
    }
    if (msg.type === "control_response" && typeof msg.request_id === "string") {
      this.settlePending(`ctrl-${msg.request_id}`, (entry) => entry.resolve(msg));
      return;
    }
    if (typeof msg.type === "string") {
      this.handlers.onEvent(msg);
    }
  }
}
