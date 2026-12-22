#!/usr/bin/env node
/**
 * 开发模式：启动 Vite 渲染端 dev server，再拉起 Electron。
 * 两者都使用固定程序名的参数数组启动（与主进程安全边界一致）。
 * 启动前自动清理残留端口占用（避免 "Port 5183 is already in use"）。
 */
import { spawn, execSync, spawnSync } from "node:child_process";
import net from "node:net";

const PORT = 5183;

/** 检查端口是否被占用 */
function isPortInUse(port) {
  return new Promise((resolve) => {
    const tester = net.createConnection({ port, host: "127.0.0.1" });
    tester.once("connect", () => { tester.destroy(); resolve(true); });
    tester.once("error", () => resolve(false));
    tester.setTimeout(1000, () => { tester.destroy(); resolve(false); });
  });
}

/** 杀掉占用指定端口的进程 */
async function freePort(port) {
  if (!(await isPortInUse(port))) return;
  console.log(`端口 ${port} 被占用，正在清理…`);
  try {
    execSync(`lsof -ti :${port} | xargs -r kill -9`, { stdio: "pipe", shell: "/bin/bash" });
    await new Promise((r) => setTimeout(r, 500));
    if (await isPortInUse(port)) {
      console.error(`端口 ${port} 清理失败，请手动执行: lsof -ti :${port} | xargs kill -9`);
      process.exit(1);
    }
    console.log(`端口 ${port} 已释放`);
  } catch {
    // lsof 不可用时跳过（macOS/Linux 均有 lsof；Windows 不会走到这里）
  }
}

await freePort(PORT);

console.log("准备 pdfjs-dist 静态字体资源（cmaps / standard_fonts）…");
const pdfAssets = spawnSync("node", ["scripts/prepare-pdf-assets.mjs"], { stdio: "inherit", shell: false });
if (pdfAssets.status !== 0) {
  console.warn("⚠ pdfjs-dist 静态资源准备失败，冷门 CJK/非嵌入字体可能回退系统字体");
}

// 编译 node 侧（main/preload/shared → dist-electron）：渲染端走 vite 实时编译，
// 但 Electron 从 dist-electron 加载——不编译会出现「preload 版本过旧」错位
// （如 bridge.onAppNotice is not a function 一类启动崩溃）
console.log("编译 dist-electron（tsc -p tsconfig.node.json）…");
const tsc = spawnSync("npx", ["tsc", "-p", "tsconfig.node.json"], { stdio: "inherit", shell: false });
if (tsc.status !== 0) {
  console.error("✗ node 侧编译失败，中止启动");
  process.exit(1);
}

const vite = spawn("npx", ["vite", "--port", String(PORT), "--strictPort"], {
  cwd: process.cwd(),
  stdio: "pipe",
  shell: false,
});

let electron = null;
const viteReady = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("vite 启动超时")), 30_000);
  vite.stdout.on("data", (chunk) => {
    const text = String(chunk);
    process.stdout.write(text);
    if (text.includes("Local:") || text.includes("localhost:5183")) {
      clearTimeout(timer);
      resolve();
    }
  });
  vite.stderr.on("data", (c) => process.stderr.write(c));
});

try {
  await viteReady;
} catch (err) {
  console.error(String(err));
  vite.kill("SIGKILL");
  process.exit(1);
}

electron = spawn("npx", ["electron", ".", "--dev"], {
  cwd: process.cwd(),
  stdio: "inherit",
  shell: false,
  env: { ...process.env, VITE_DEV_SERVER_URL: "http://localhost:5183/" },
});

function shutdown() {
  vite.kill("SIGTERM");
  electron?.kill("SIGTERM");
  setTimeout(() => process.exit(0), 500);
}
electron.on("exit", () => {
  vite.kill("SIGTERM");
  setTimeout(() => process.exit(0), 300);
});
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
