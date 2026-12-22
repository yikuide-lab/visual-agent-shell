import { StringDecoder } from "node:string_decoder";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { launchKernelProcess } from "./launch-kernel";
import type { AllowedProgram, KernelId } from "../../shared/protocol";

/** 单行缓冲上限：无换行的失控输出超过此值即丢弃该行。 */
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * 严格 JSONL 内核子进程：LF 为唯一分隔符，剥离尾部 \r。
 * Node readline 会按 U+2028/U+2029 切行（合法 JSON 字符），不满足
 * pi RPC 的 framing 要求，因此自带 reader。
 *
 * 进程启动统一走 launch-kernel.ts（固定程序名 + 参数数组 + shell:false）。
 */
export class JsonlProcess {
  readonly proc: ChildProcessWithoutNullStreams;

  /** 子进程 pid（驾驶舱性能监控用；启动前无值） */
  get pid(): number | undefined {
    return this.proc?.pid;
  }
  private buffer = "";
  private decoder = new StringDecoder("utf8");
  private stderrTail: string[] = [];
  private exited = false;
  exit: Promise<{ code: number | null; signal: string | null }>;

  constructor(
    kernel: KernelId,
    args: string[],
    opts: { cwd: string; env?: Record<string, string>; program?: AllowedProgram },
    private readonly onLine: (line: string) => void,
    private readonly onCloseLine?: () => void,
  ) {
    this.proc = launchKernelProcess(kernel, args, opts.cwd, opts.env, opts.program);
    // 内核退出瞬间的写入会产生异步 EPIPE 'error' 事件；不监听会崩掉主进程
    this.proc.stdin.on("error", () => {
      this.stderrTail.push("[stdin] 写入失败（内核可能已退出）\n");
    });

    this.proc.stdout.on("data", (chunk: Buffer) => {
      this.buffer += typeof chunk === "string" ? chunk : this.decoder.write(chunk);
      let idx: number;
      while ((idx = this.buffer.indexOf("\n")) !== -1) {
        let line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.length > 0) this.onLine(line);
      }
      // 无换行的失控输出（进度条/二进制）不得无界占用内存
      if (this.buffer.length > MAX_BUFFER_BYTES) {
        this.buffer = "";
        this.onLine(JSON.stringify({ type: "__dropped_oversized_line" }));
      }
    });

    this.proc.stdout.on("end", () => {
      this.buffer += this.decoder.end();
      if (this.buffer.length > 0) {
        let line = this.buffer;
        this.buffer = "";
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.length > 0) this.onLine(line);
      }
      this.onCloseLine?.();
    });

    this.proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      this.stderrTail.push(text);
      if (this.stderrTail.length > 200) this.stderrTail.shift();
    });

    this.exit = new Promise((resolve) => {
      this.proc.on("exit", (code, signal) => {
        this.exited = true;
        resolve({ code, signal });
      });
      this.proc.on("error", () => {
        if (!this.exited) resolve({ code: null, signal: "spawn-error" });
      });
    });
  }

  write(obj: unknown): boolean {
    if (this.exited || this.proc.stdin.destroyed) return false;
    try {
      this.proc.stdin.write(JSON.stringify(obj) + "\n");
      return true;
    } catch {
      return false;
    }
  }

  stderr(): string[] {
    return [...this.stderrTail];
  }

  async kill(): Promise<void> {
    if (this.exited) return;
    try {
      this.proc.kill("SIGTERM");
    } catch {
      // 已退出
    }
    const timer = new Promise<void>((r) => setTimeout(r, 2000));
    const done = await Promise.race([this.exit, timer.then(() => null)]);
    if (done === null && !this.exited) {
      try {
        this.proc.kill("SIGKILL");
      } catch {
        // 已退出
      }
    }
    await this.exit;
  }
}
