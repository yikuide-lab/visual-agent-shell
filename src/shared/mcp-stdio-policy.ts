/**
 * MCP stdio `command` 白名单：设置 sanitize 与 probe/spawn 共用。
 * 允许常见包管理器/运行时 basename；绝对路径按 basename 判定（拒任意自定义二进制）。
 */
import path from "node:path";

/** 小写 basename（去 .exe/.cmd/.bat）。 */
export const MCP_STDIO_COMMAND_ALLOWLIST: ReadonlySet<string> = new Set([
  "npx",
  "npm",
  "node",
  "nodejs",
  "bun",
  "deno",
  "uvx",
  "uv",
  "python",
  "python3",
  "py",
  "docker",
  "podman",
]);

/** 命令行中出现这些字符则拒绝（防经 settings 注入 shell 元字符）。 */
const SHELL_META = /[;|&`$<>(){}[\]!\n\r]/;

export function normalizeMcpStdioBasename(command: string): string {
  const base = path.basename(command.trim());
  return base.replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
}

/**
 * @returns true 表示允许作为 MCP stdio 可执行文件名（非 shell 解释串）。
 */
export function isAllowedMcpStdioCommand(command: string): boolean {
  if (typeof command !== "string") return false;
  const cmd = command.trim();
  if (!cmd || cmd.includes("\0")) return false;
  if (SHELL_META.test(cmd)) return false;
  // 禁止显式 shell / 解释器当 MCP 入口（应直接写 npx/node 等）
  const base = normalizeMcpStdioBasename(cmd);
  if (!base) return false;
  return MCP_STDIO_COMMAND_ALLOWLIST.has(base);
}
