import { JsonlProcess } from "./jsonl-process";
import type { AllowedProgram, KernelId } from "../../shared/protocol";

/**
 * AcpClient / PiRpcClient 共享的 stdio JSON-Line 客户端基类。
 *
 * 共性：JsonlProcess 生命周期、pending 请求表（超时/关闭/Dispose 清理）、
 * 启动即退出检测、stderr 透传、原始行日志。
 * 差性留在子类：帧格式（JSON-RPC id/method vs pi type/id）与消息分发。
 */
export interface StdioClientOptions {
  kernel: KernelId;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  /** spawn 程序白名单字面量（自定义内核由 registry 填入） */
  program?: AllowedProgram;
  /** 默认请求超时（子类可按方法覆盖） */
  defaultTimeoutMs: number;
  onProcessExit: (info: { code: number | null; signal: string | null }) => void;
  onRawLine?: (line: string) => void;
}

interface PendingCall {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export abstract class StdioJsonLineClient {
  protected proc!: JsonlProcess;
  private nextId = 1;
  private pending = new Map<string, PendingCall>();
  private started = false;
  private exitedFlag = false;

  constructor(protected readonly opts: StdioClientOptions) {}

  protected get defaultTimeoutMs(): number {
    return this.opts.defaultTimeoutMs;
  }

  /** 子进程是否已退出（适配器据此在握手/发送前快速失败并带出 stderr 真因） */
  exited(): boolean {
    return this.exitedFlag;
  }

  /** 启动子进程；启动即退出时抛错（含 stderr 尾部）。 */
  protected async spawnProcess(failLabel: string): Promise<void> {
    if (this.started) throw new Error("客户端已启动");
    this.started = true;
    this.proc = new JsonlProcess(
      this.opts.kernel,
      this.opts.args,
      { cwd: this.opts.cwd, env: this.opts.env, program: this.opts.program },
      (line) => this.onLine(line),
      () => this.failAllPending(new Error(`内核进程输出流已关闭${this.stderrTailSnippet()}`)),
    );
    void this.proc.exit.then((info) => {
      this.exitedFlag = true;
      this.opts.onProcessExit(info);
    });
    const exitInfo = await Promise.race([this.proc.exit, delay(50).then(() => null)]);
    if (exitInfo) {
      throw new Error(
        `${failLabel}进程启动即退出 (code=${exitInfo.code})，stderr: ${this.proc.stderr().join("").slice(-500)}`,
      );
    }
  }

  protected send(msg: Record<string, unknown>): void {
    if (!this.proc) throw new Error("客户端未启动");
    if (!this.proc.write(msg)) {
      throw new Error(`内核进程不可写（可能已退出）: ${this.opts.kernel}`);
    }
  }

  /** 尽力写入；返回 false 表示进程不可写（调用方决定抛错或取消 pending）。 */
  protected tryWrite(msg: Record<string, unknown>): boolean {
    return this.proc ? this.proc.write(msg) : false;
  }

  protected allocRequestId(): number {
    return this.nextId++;
  }

  protected allocIdString(): string {
    return `req-${this.nextId++}`;
  }

  /** 登记 pending 并返回 promise；写入失败时调用方须 cancelPending。 */
  protected trackPending(key: string, timeoutMs: number, timeoutLabel: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`${timeoutLabel} (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(key, { resolve, reject, timer });
    });
  }

  protected cancelPending(key: string, error: Error): void {
    const entry = this.pending.get(key);
    if (!entry) return;
    this.pending.delete(key);
    clearTimeout(entry.timer);
    entry.reject(error);
  }

  protected settlePending(key: string, settle: (entry: { resolve: (v: unknown) => void; reject: (e: Error) => void }) => void): boolean {
    const entry = this.pending.get(key);
    if (!entry) return false;
    this.pending.delete(key);
    clearTimeout(entry.timer);
    settle(entry);
    return true;
  }

  protected failAllPending(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  async dispose(): Promise<void> {
    this.failAllPending(new Error("客户端关闭"));
    if (this.proc) await this.proc.kill();
  }

  stderr(): string[] {
    return this.proc ? this.proc.stderr() : [];
  }

  /** 子进程 pid（驾驶舱性能监控用；未启动/已退出无值） */
  pid(): number | undefined {
    return this.proc?.pid;
  }

  private stderrTailSnippet(): string {
    const tail = this.proc ? this.proc.stderr().join("").slice(-500) : "";
    return tail ? `，stderr: ${tail}` : "";
  }

  private onLine(line: string): void {
    this.opts.onRawLine?.(line);
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return; // 非 JSON 行（有的内核会在 stdout 混入 banner），忽略
    }
    this.handleMessage(msg);
  }

  /** 子类：已解析的 JSON 消息（响应关联 / 事件分发）。 */
  protected abstract handleMessage(msg: Record<string, unknown>): void;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
