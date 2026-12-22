#!/usr/bin/env node
/**
 * mcp-computer-linux.mjs — 业界 computer-use-linux（AT-SPI）包装入口（可选增强）
 *
 * 透传 stdio 到 `@agent-sh/computer-use-linux`（优先 PATH 上的 computer-use-linux，
 * 否则 npx -y）。Wayland-first，无障碍树驱动，减少纯截图像素点击。
 *
 * 环境变量：
 *   VAS_COMPUTER_LINUX_ARGS  额外 args（默认 mcp）
 */

import { spawn, spawnSync } from "node:child_process";

const log = (...a) => console.error("[mcp-computer-linux]", ...a);

function which(bin) {
  const r = spawnSync("which", [bin], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim().split("\n")[0] : null;
}

const extra = (process.env.VAS_COMPUTER_LINUX_ARGS || "mcp")
  .split(/\s+/)
  .map((s) => s.trim())
  .filter(Boolean);

const bin = which("computer-use-linux");
let cmd;
let args;
if (bin) {
  cmd = bin;
  args = extra;
  log("启动本机二进制:", cmd, args.join(" "));
} else {
  const npx = which("npx");
  if (!npx) {
    log("未找到 computer-use-linux 或 npx。请: npm i -g @agent-sh/computer-use-linux");
    process.stderr.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32000,
          message: "computer-use-linux not found; install @agent-sh/computer-use-linux or ensure npx exists",
        },
      }) + "\n",
    );
    process.exit(1);
  }
  cmd = npx;
  args = ["-y", "@agent-sh/computer-use-linux", ...extra];
  log("经 npx 启动:", cmd, args.join(" "));
}

const child = spawn(cmd, args, {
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
