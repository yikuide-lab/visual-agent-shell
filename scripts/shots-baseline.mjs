#!/usr/bin/env node
/**
 * 视觉基线截图一键重拍脚本（v2 第 4 期）。
 * 用法：
 *   npm run shots:baseline -- [--out-dir=shots/baseline] [--only=welcome,chat]
 *
 * 每个场景使用独立 --user-data-dir，绝不污染本机用户配置。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const outArg = argv.find((a) => a.startsWith("--out-dir="))?.split("=")[1];
const onlyArg = argv.find((a) => a.startsWith("--only="))?.split("=")[1];
const outDir = path.resolve(root, outArg ?? "shots/baseline");
const onlySet = onlyArg ? new Set(onlyArg.split(",").map((s) => s.trim()).filter(Boolean)) : null;

const SCENARIOS = [
  { name: "welcome-en", args: ["--shot-lang=en", "--shot-delay=3000"] },
  { name: "welcome-zh", args: ["--shot-lang=zh-CN", "--shot-delay=3000"] },
  { name: "chat", args: ["--demo", "--auto-allow", "--shot-delay=4000"] },
  { name: "permission", args: ["--demo", "--shot-permission", "--shot-delay=4000"] },
  { name: "workflow", args: ["--demo", "--shot-workflow", "--shot-workflow-nodes", "--shot-delay=4000"] },
  { name: "kernelmenu", args: ["--demo", "--shot-kernel-menu", "--shot-delay=4000"] },
  { name: "palette", args: ["--shot-palette", "--shot-delay=3000"] },
  { name: "narrow-960", args: ["--demo", "--auto-allow", "--shot-width=960", "--shot-height=700", "--shot-delay=4000"] },
  { name: "settings", args: ["--shot-settings", "--shot-delay=3000"] },
  { name: "dashboard", args: ["--demo", "--auto-allow", "--shot-dashboard", "--shot-delay=4000"] },
];

fs.mkdirSync(outDir, { recursive: true });
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vas-shots-baseline-"));
let failed = 0;

for (const sc of SCENARIOS) {
  if (onlySet && !onlySet.has(sc.name)) continue;
  const outPath = path.join(outDir, `${sc.name}.png`);
  const profileDir = path.join(tmpRoot, sc.name);
  const res = spawnSync(
    process.execPath,
    [path.join(root, "scripts/screenshot.mjs"), outPath, ...sc.args, `--user-data-dir=${profileDir}`],
    { cwd: root, stdio: "inherit", env: { ...process.env, DISPLAY: "" } },
  );
  const ok = res.status === 0 && fs.existsSync(outPath);
  console.log(`[shots:baseline] ${sc.name}: ${ok ? "OK" : "FAIL"} (${outPath})`);
  if (!ok) failed++;
}

fs.rmSync(tmpRoot, { recursive: true, force: true });
process.exit(failed > 0 ? 1 : 0);
