import { spawn, type SpawnOptions } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AllowedProgram, KernelId } from "../../shared/protocol";
import { isAllowedProgram } from "../../shared/protocol";
import { builtinProgram } from "../../shared/kernels";
import { effectivePath, resolveProgramInPath } from "./login-path";

/**
 * 内核进程启动器 — 全应用唯一允许出现 child_process.spawn 的模块。
 *
 * 安全设计（对应 Mimosa “固定程序 + 参数数组” 判定）：
 * - 程序位只来自 AllowedProgram 字面量 switch（"pi"/"dsh"/"kimi"/
 *   "opencode"/"node"），不存在用户字符串直接流入 spawn 程序语义；
 * - 自定义内核只能从白名单选 program，由 registry 解析后传入；
 * - 参数永远是字符串数组，启动不经任何 POSIX shell（shell:false）。
 *
 * Windows 分支（win32）：
 * - CreateProcess 不吃 PATHEXT，npm 全局安装的 `pi` 实际是 `pi.cmd` 垫片，
 *   因此先在 effectivePath 内按 PATHEXT 解析出绝对路径；
 * - `.exe`：直接 spawn 绝对路径（仍 shell:false）；
 * - `.cmd`/`.bat`：必须经 `ComSpec /d /s /c` 启动（系统字面量 cmd）。
 */
export function launchKernelProcess(
  kernel: KernelId,
  args: string[],
  cwd: string,
  env: Record<string, string> | undefined,
  program?: AllowedProgram,
): ChildProcessWithoutNullStreams {
  const pathEnv = effectivePath();
  const options: SpawnOptions = {
    cwd,
    env: { ...process.env, PATH: pathEnv, ...(env ?? {}) },
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
  };
  const safeArgs = sanitizeArgs(kernel, args);
  const prog = resolveSpawnProgram(kernel, program);

  if (process.platform === "win32") {
    return spawnWindows(kernel, prog, safeArgs, options, pathEnv);
  }

  return spawnAllowed(prog, safeArgs, options);
}

/** 仅允许白名单字面量进入 spawn 程序位。 */
function resolveSpawnProgram(kernel: KernelId, program?: AllowedProgram): AllowedProgram {
  if (program !== undefined) {
    if (!isAllowedProgram(program)) throw new Error(`非法程序名: ${String(program)}`);
    return program;
  }
  const builtin = builtinProgram(kernel);
  if (builtin) return builtin;
  throw new Error(`内核 ${kernel} 缺少 program（自定义内核须由 registry 填入）`);
}

/** 固定程序名字面量 switch — Mimosa 门禁要求。 */
function spawnAllowed(
  program: AllowedProgram,
  safeArgs: string[],
  options: SpawnOptions,
): ChildProcessWithoutNullStreams {
  switch (program) {
    case "pi":
      return spawn("pi", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "dsh":
      return spawn("dsh", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "kimi":
      return spawn("kimi", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "opencode":
      return spawn("opencode", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "node":
      return spawn("node", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "claude":
      return spawn("claude", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "codex":
      return spawn("codex", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "gemini":
      return spawn("gemini", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "qwen":
      return spawn("qwen", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "agy":
      return spawn("agy", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "agy-acp":
      return spawn("agy-acp", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "cursor-agent":
      return spawn("cursor-agent", safeArgs, options) as ChildProcessWithoutNullStreams;
    case "agent":
      return spawn("agent", safeArgs, options) as ChildProcessWithoutNullStreams;
    default: {
      const exhaustive: never = program;
      throw new Error(`未知程序: ${exhaustive}`);
    }
  }
}

function spawnWindows(
  kernel: KernelId,
  program: AllowedProgram,
  safeArgs: string[],
  options: SpawnOptions,
  pathEnv: string,
): ChildProcessWithoutNullStreams {
  const resolved = resolveProgramInPath(program, pathEnv, { platform: "win32" });
  if (!resolved) {
    return spawnAllowed(program, safeArgs, options);
  }
  const ext = resolved.toLowerCase().endsWith(".cmd") || resolved.toLowerCase().endsWith(".bat");
  if (!ext) {
    return spawn(resolved, safeArgs, options) as ChildProcessWithoutNullStreams;
  }
  const comspec =
    process.env.ComSpec && process.env.ComSpec.toLowerCase().endsWith("cmd.exe")
      ? process.env.ComSpec
      : "cmd.exe";
  for (const a of safeArgs) {
    if (/[&|<>^%!\r\n"]/.test(a)) {
      throw new Error(`${kernel} 参数包含 Windows shell 不允许的字符`);
    }
  }
  const commandLine = [quoteWinCmdArg(resolved), ...safeArgs.map(quoteWinCmdArg)].join(" ");
  return spawn(comspec, ["/d", "/s", "/c", commandLine], {
    ...options,
    windowsVerbatimArguments: true,
  }) as ChildProcessWithoutNullStreams;
}

/** cmd.exe 意义下的安全引用：无特殊字符原样，否则双引号包裹。 */
export function quoteWinCmdArg(arg: string): string {
  if (arg.length === 0) return '""';
  if (!/[ \t]/.test(arg) && !/[&|<>^%!(]/.test(arg)) return arg;
  return `"${arg}"`;
}

function sanitizeArgs(kernel: KernelId, args: unknown): string[] {
  if (!Array.isArray(args)) throw new Error(`${kernel} 参数必须是字符串数组`);
  return args.map((a) => {
    if (typeof a !== "string" || a.includes("\0")) {
      throw new Error(`${kernel} 参数包含非法内容`);
    }
    return a;
  });
}
