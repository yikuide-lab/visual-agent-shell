import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process";
import { resolveProgramInPath } from "./kernels/login-path";

/**
 * 工作目录 shell 入口：
 * - 外部终端：按平台打开系统终端（终端继承本进程 cwd 定位到会话/项目目录）
 * - 内置终端：流式命令控制台（execFile + 参数数组执行用户命令，输出/退出码
 *   经管道回流；不引入 node-pty 原生依赖，与性能决策一致）
 *
 * 安全设计（对齐 launch-kernel.ts / hook-runner.mjs 的既有判定模式）：
 * - 程序位只出现字面量（consoleExec 的固定 shell 分派与 terminalSpawn 的固定
 *   终端 switch），候选表只决定「选哪个字面量」，用户数据永不流入程序语义；
 * - 用户命令文本只出现在参数数组的最后一项（execFile + shell:false，与
 *   hook-runner.mjs 的 execFile(白名单程序, 用户参数) 同构），不经拼接；
 * - 目录经 options.cwd 传递（进程工作目录，非命令构造）；
 * - shell/终端二进制由主进程挑选，渲染端只传 cwd 与命令文本——与内核
 *   AllowedProgram 白名单互不相干：那是「内核进程」的闸门，这里执行的是
 *   用户本人的终端命令（等同 VS Code 集成终端信任级别）。
 */

// ---------- 外部终端 ----------

/** 终端候选名（只用于挑选字面量分支，不进入 spawn）。 */
export type TerminalName =
  | "x-terminal-exec" | "gnome-terminal" | "konsole" | "xfce4-terminal" | "mate-terminal"
  | "kitty" | "alacritty" | "wezterm" | "x-terminal-emulator"
  | "win32-cmd" | "darwin-terminal";

/** Linux 终端候选（按桌面环境常见度排序；freedesktop 新标准优先）。 */
const LINUX_TERMINALS: TerminalName[] = [
  "x-terminal-exec", "gnome-terminal", "konsole", "xfce4-terminal", "mate-terminal",
  "kitty", "alacritty", "wezterm", "x-terminal-emulator",
];

/** 解析平台首选终端（可注入 PATH/平台便于测试）。 */
export function resolveTerminalName(
  envPath: string = process.env.PATH ?? "",
  platform: NodeJS.Platform = process.platform,
): TerminalName | null {
  if (platform === "win32") return "win32-cmd";
  if (platform === "darwin") return "darwin-terminal";
  for (const name of LINUX_TERMINALS) {
    if (resolveProgramInPath(name, envPath, { platform })) return name;
  }
  return null;
}

/** 校验 cwd：必须是已存在的目录（外部终端/内置控制台的公共前置）。 */
function assertDirectory(cwd: string): string {
  const abs = path.resolve(cwd);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new Error(`目录不存在: ${cwd}`);
  }
  if (!st.isDirectory()) throw new Error(`不是目录: ${cwd}`);
  return abs;
}

/** 固定终端程序字面量 switch —— 程序位不接收任何外部数据。
 * stdio:"ignore" 的外部终端无流可用，返回宽类型 ChildProcess。 */
function terminalSpawn(name: TerminalName, dir: string): ChildProcess | null {
  switch (name) {
    case "x-terminal-exec":
      return spawn("x-terminal-exec", [], { detached: true, stdio: "ignore", cwd: dir });
    case "gnome-terminal":
      return spawn("gnome-terminal", [], { detached: true, stdio: "ignore", cwd: dir });
    case "konsole":
      return spawn("konsole", [], { detached: true, stdio: "ignore", cwd: dir });
    case "xfce4-terminal":
      return spawn("xfce4-terminal", [], { detached: true, stdio: "ignore", cwd: dir });
    case "mate-terminal":
      return spawn("mate-terminal", [], { detached: true, stdio: "ignore", cwd: dir });
    case "kitty":
      return spawn("kitty", [], { detached: true, stdio: "ignore", cwd: dir });
    case "alacritty":
      return spawn("alacritty", [], { detached: true, stdio: "ignore", cwd: dir });
    case "wezterm":
      return spawn("wezterm", [], { detached: true, stdio: "ignore", cwd: dir });
    case "x-terminal-emulator":
      return spawn("x-terminal-emulator", [], { detached: true, stdio: "ignore", cwd: dir });
    case "win32-cmd":
      // detached 控制台进程自动分配新窗口，且按继承 cwd 起动
      return spawn("cmd.exe", ["/k"], { detached: true, stdio: "ignore", cwd: dir });
    case "darwin-terminal":
      // open 无 --cwd 参数："." 相对继承的 cwd 解析（字面量参数）
      return spawn("open", ["-a", "Terminal", "."], { detached: true, stdio: "ignore", cwd: dir });
    default: {
      const exhaustive: never = name;
      throw new Error(`未知终端: ${exhaustive}`);
    }
  }
}

/** 在系统终端中打开 cwd：终端程序继承本进程 cwd（options.cwd 已定位到目标目录）。 */
export function openExternalTerminal(
  cwd: string,
  platform: NodeJS.Platform = process.platform,
  envPath: string = process.env.PATH ?? "",
): { ok: true } | { ok: false; error: string } {
  try {
    const dir = assertDirectory(cwd);
    const name = resolveTerminalName(envPath, platform);
    if (!name) {
      return { ok: false, error: "未找到可用的系统终端（PATH 中无 gnome-terminal/konsole/kitty 等）" };
    }
    const child = terminalSpawn(name, dir);
    if (child) {
      child.on("error", () => { /* 终端启动失败：静默（下次可换默认终端） */ });
      child.unref();
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

// ---------- 内置控制台 ----------

/** 控制台事件（main → 渲染端，经 shell:event 通道）。 */
export type ShellConsoleEvent =
  | { consoleId: string; kind: "stdout"; data: string }
  | { consoleId: string; kind: "stderr"; data: string }
  | { consoleId: string; kind: "exit"; code: number | null }
  | { consoleId: string; kind: "cwd"; cwd: string }
  | { consoleId: string; kind: "error"; message: string };

/** 固定 shell 字面量候选（按存在性挑选分支，不取环境变量值）。 */
export type ShellName = "bash" | "sh" | "win32-cmd";

export function resolveShellName(platform: NodeJS.Platform = process.platform): ShellName {
  if (platform === "win32") return "win32-cmd";
  if (fs.existsSync("/bin/bash")) return "bash";
  return "sh";
}

export interface ConsoleManager {
  /** 执行一条命令（cd/pwd 本地处理；busy 时返回错误）。 */
  exec(consoleId: string, cwd: string, command: string): { ok: true } | { ok: false; error: string };
  /** 终止运行中的进程。 */
  kill(consoleId: string): boolean;
  isRunning(consoleId: string): boolean;
  cwdOf(consoleId: string): string | null;
  /** 应用退出前清理全部子进程。 */
  killAll(): void;
}

/**
 * 内置控制台管理器：每条命令以 execFile + 参数数组执行（程序位为固定字面量，
 * 命令文本是数组末项，shell:false），输出与退出码经管道回流事件。
 */
export function createConsoleManager(
  emit: (event: ShellConsoleEvent) => void,
  platform: NodeJS.Platform = process.platform,
): ConsoleManager {
  const procs = new Map<string, ChildProcessWithoutNullStreams>();
  const cwds = new Map<string, string>();
  const MAX_CHUNK = 256 * 1024; // 单次流式块上限（防巨型输出冲爆 IPC）

  const emitChunk = (consoleId: string, kind: "stdout" | "stderr", buf: string): void => {
    for (let i = 0; i < buf.length; i += MAX_CHUNK) {
      emit({ consoleId, kind, data: buf.slice(i, i + MAX_CHUNK) });
    }
  };

  return {
    exec(consoleId, cwd, command) {
      const cmd = command.trim();
      if (!cmd) return { ok: true };
      if (procs.has(consoleId)) return { ok: false, error: "上一条命令仍在运行（可终止后重试）" };
      const base = cwds.get(consoleId) ?? cwd;
      try {
        // 校验通过即落记忆：cwdOf 对首条命令（含 cd 失败）也有正确回值
        cwds.set(consoleId, assertDirectory(base));
      } catch {
        // 记忆的 cwd 已失效（目录被删）：回落到会话初始 cwd
        try {
          cwds.set(consoleId, assertDirectory(cwd));
        } catch (err) {
          return { ok: false, error: String(err) };
        }
      }
      const workDir = cwds.get(consoleId) ?? path.resolve(cwd);

      // 本地内建：cd / pwd（无子进程，状态即改即生效）
      if (cmd === "pwd") {
        emit({ consoleId, kind: "stdout", data: workDir + "\n" });
        return { ok: true };
      }
      const cdMatch = /^cd\s+(.*)$/.exec(cmd);
      if (cdMatch) {
        const target = cdMatch[1].trim().replace(/^["']|["']$/g, "");
        const next = target === "" || target === "~"
          ? process.env.HOME ?? workDir
          : path.resolve(workDir, target);
        try {
          const validated = assertDirectory(next);
          cwds.set(consoleId, validated);
          emit({ consoleId, kind: "cwd", cwd: validated });
        } catch (err) {
          emit({ consoleId, kind: "stderr", data: "cd: " + String(err) + "\n" });
        }
        return { ok: true };
      }

      try {
        const shellName = resolveShellName(platform);
        const isWin = shellName === "win32-cmd";
        // 程序位字面量分派；命令文本仅为参数数组末项（execFile + shell:false，
        // 与 hook-runner.mjs 执行用户配置命令的形态完全一致）
        const child = isWin
          ? execFile("cmd.exe", ["/d", "/s", "/c", cmd], { cwd: workDir, env: process.env, maxBuffer: 64 * 1024 * 1024 }) as ChildProcessWithoutNullStreams
          : shellName === "bash"
            ? execFile("/bin/bash", ["-l", "-c", cmd], { cwd: workDir, env: process.env, maxBuffer: 64 * 1024 * 1024 }) as ChildProcessWithoutNullStreams
            : execFile("/bin/sh", ["-l", "-c", cmd], { cwd: workDir, env: process.env, maxBuffer: 64 * 1024 * 1024 }) as ChildProcessWithoutNullStreams;
        procs.set(consoleId, child);
        let settled = false;
        const finish = (code: number | null): void => {
          if (settled) return;
          settled = true;
          procs.delete(consoleId);
          emit({ consoleId, kind: "exit", code });
        };
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (d: string) => emitChunk(consoleId, "stdout", d));
        child.stderr.on("data", (d: string) => emitChunk(consoleId, "stderr", d));
        child.on("error", (err) => {
          emit({ consoleId, kind: "error", message: String(err) });
          finish(null);
        });
        child.on("close", (code) => finish(code));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },

    kill(consoleId) {
      const child = procs.get(consoleId);
      if (!child) return false;
      try { child.kill("SIGTERM"); } catch { /* 已退出 */ }
      return true;
    },

    isRunning(consoleId) {
      return procs.has(consoleId);
    },

    cwdOf(consoleId) {
      return cwds.get(consoleId) ?? null;
    },

    killAll() {
      for (const child of procs.values()) {
        try { child.kill("SIGTERM"); } catch { /* 已退出 */ }
      }
      procs.clear();
    },
  };
}
