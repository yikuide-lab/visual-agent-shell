import { launchKernelProcess } from "./launch-kernel";
import type { AllowedProgram, KernelId } from "../../shared/protocol";

/**
 * 一次性内核子进程（exec 型协议：codex exec / gemini -p）。
 * 生命周期：spawn → 写 stdin → 收集 stdout → 退出；复用 launch-kernel
 * 唯一 spawn 点（白名单 + shell:false）。cancel = SIGTERM/SIGKILL。
 */

export interface OnceResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}

export class OnceProcess {
  private proc: ReturnType<typeof launchKernelProcess> | null = null;

  /** 当前子进程 pid（无运行中进程时无值） */
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  run(opts: {
    kernel: KernelId;
    program: AllowedProgram;
    args: string[];
    cwd: string;
    env?: Record<string, string>;
    stdin?: string;
    timeoutMs?: number;
  }): Promise<OnceResult> {
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (code: number | null, signal: string | null): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve({ code, signal, stdout, stderr });
      };
      try {
        this.proc = launchKernelProcess(opts.kernel, opts.args, opts.cwd, opts.env, opts.program);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const p = this.proc;
      p.stdout.on("data", (c: Buffer) => {
        stdout += String(c);
      });
      p.stderr.on("data", (c: Buffer) => {
        stderr += String(c);
      });
      p.on("error", (err: Error) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
      p.on("close", (code: number | null, signal: string | null) => finish(code, signal));
      if (opts.stdin !== undefined) {
        p.stdin.write(opts.stdin);
      }
      p.stdin.end();
      if (opts.timeoutMs) {
        timer = setTimeout(() => {
          this.kill();
        }, opts.timeoutMs);
      }
    });
  }

  kill(): void {
    const p = this.proc;
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    p.kill("SIGTERM");
    setTimeout(() => {
      if (p.exitCode === null && p.signalCode === null) p.kill("SIGKILL");
    }, 2000);
  }

  get running(): boolean {
    return !!this.proc && this.proc.exitCode === null && this.proc.signalCode === null;
  }
}
