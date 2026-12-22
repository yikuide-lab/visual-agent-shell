#!/usr/bin/env node
/**
 * mcp-playwright.mjs — 业界 Playwright MCP 包装入口（可选增强）
 *
 * 透传 stdio 到官方 `@playwright/mcp`（npx -y）。
 * 首次运行需能访问 npm registry；需本机有 npx（随 Node.js 安装）。
 *
 * 环境变量：
 *   VAS_PLAYWRIGHT_MCP_ARGS  额外 args（空格分隔），如 "--headless --browser=chrome"
 */

import { spawn, spawnSync } from "node:child_process";

const log = (...a) => console.error("[mcp-playwright]", ...a);

function which(bin) {
  const r = spawnSync("which", [bin], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim().split("\n")[0] : null;
}

const npx = which("npx");
if (!npx) {
  log("未找到 npx。请安装 Node.js（含 npm/npx）后再启用 Playwright MCP。");
  process.stderr.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32000, message: "npx not found; install Node.js to use Playwright MCP" },
    }) + "\n",
  );
  process.exit(1);
}

const extra = (process.env.VAS_PLAYWRIGHT_MCP_ARGS || "")
  .split(/\s+/)
  .map((s) => s.trim())
  .filter(Boolean);

const args = ["-y", "@playwright/mcp@latest", ...extra];
log("启动:", npx, args.join(" "));

const child = spawn(npx, args, {
  stdio: ["pipe", "pipe", "inherit"],
  env: process.env,
});

process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout);

child.on("error", (err) => {
  log("子进程错误:", err.message);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});

process.on("SIGINT", () => child.kill("SIGINT"));
process.on("SIGTERM", () => child.kill("SIGTERM"));
