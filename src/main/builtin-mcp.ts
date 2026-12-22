import path from "node:path";
import type { McpServer } from "../shared/settings";

/**
 * 随应用分发的内置 MCP 服务器（browser / Playwright / computer / computer-linux）。
 * 脚本位于 resources/（打包后经 extraResources 置于 resourcesPath），由系统 node 运行。
 */
export type BuiltinMcpId =
  | "browser"
  | "browser-playwright"
  | "computer"
  | "computer-linux"
  | "shell";

export interface BuiltinMcpEntry {
  id: BuiltinMcpId;
  name: string;
  server: McpServer;
  defaultEnabled: boolean;
}

export const BUILTIN_MCP_NAMES: Record<BuiltinMcpId, string> = {
  browser: "vas-browser",
  "browser-playwright": "vas-browser-playwright",
  computer: "vas-computer",
  "computer-linux": "vas-computer-linux",
  shell: "vas-shell",
};

export function builtinMcpServers(
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
): BuiltinMcpEntry[] {
  const res = (file: string): string =>
    isPackaged ? path.join(resourcesPath, file) : path.join(appRoot, "resources", file);
  const stdio = (file: string, opts?: { enabled?: boolean; timeoutMs?: number }): McpServer => ({
    type: "stdio",
    enabled: opts?.enabled ?? true,
    command: "node",
    args: [res(file)],
    source: "builtin",
    timeoutMs: opts?.timeoutMs ?? 30_000,
  });
  return [
    {
      id: "browser",
      name: BUILTIN_MCP_NAMES.browser,
      defaultEnabled: true,
      server: stdio("mcp-browser.mjs", { enabled: true }),
    },
    {
      id: "browser-playwright",
      name: BUILTIN_MCP_NAMES["browser-playwright"],
      defaultEnabled: false,
      server: stdio("mcp-playwright.mjs", { enabled: false, timeoutMs: 120_000 }),
    },
    {
      id: "computer",
      name: BUILTIN_MCP_NAMES.computer,
      defaultEnabled: true,
      server: stdio("mcp-computer.mjs", { enabled: true }),
    },
    {
      id: "computer-linux",
      name: BUILTIN_MCP_NAMES["computer-linux"],
      defaultEnabled: false,
      // 业界 AT-SPI / Wayland 后端；默认关闭，需显式启用
      server: stdio("mcp-computer-linux.mjs", { enabled: false, timeoutMs: 120_000 }),
    },
    {
      // id「shell」为历史键；对外 MCP 名恒为 vas-shell（勿与工作目录 shell-entry 混淆）
      id: "shell",
      name: BUILTIN_MCP_NAMES.shell,
      defaultEnabled: false,
      // 经 loopback ControlPlane HTTP 武装/还原/prompt。
      // 启用 API 形态后需注入 env：VAS_CP_URL（默认 http://127.0.0.1:3920）、VAS_CP_TOKEN。
      // 设置 → 控制面 开启 MCP 时会自动写入；亦可手动配置。
      server: {
        ...stdio("mcp-vas-shell.mjs", { enabled: false, timeoutMs: 60_000 }),
        env: {
          VAS_CP_URL: process.env.VAS_CP_URL || "http://127.0.0.1:3920",
          ...(process.env.VAS_CP_TOKEN ? { VAS_CP_TOKEN: process.env.VAS_CP_TOKEN } : {}),
        },
      },
    },
  ];
}

/** 供设置/控制面把当前 API 凭证写入 vas-shell MCP env（不改名、不破坏既有 id=shell）。 */
export function vasShellMcpEnv(opts: { baseUrl: string; token: string }): Record<string, string> {
  return {
    VAS_CP_URL: opts.baseUrl.replace(/\/$/, ""),
    VAS_CP_TOKEN: opts.token,
  };
}
