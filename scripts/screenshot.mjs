#!/usr/bin/env node
/**
 * 截图脚本：恢复 `npm run screenshot` 断链。
 * 用法：
 *   npm run screenshot [-- <输出路径> <附加 Electron 参数>]
 *   例：npm run screenshot -- shots/05.png --demo --auto-allow --shot-delay=3000
 *
 * 常用旗标（主进程 src/main/index.ts 截图分支）：
 *   --demo / --demo-kernel=<id>   创建演示会话；`mock` 会临时注入 custom:shot-mock
 *   --demo-workflow               工作流内核 + 自然语言（seedless）
 *   --demo-workflow-seeded        同 --shot-workflow-nodes：写入有步骤的 YAML 并 startWorkflow
 *   --shot-workflow               打开工作流库；与 --demo* 同用时演示目录预写入 recentProjects（有项目态）
 *   --shot-permission             mock 回合，停在 PermissionModal（不要加 --auto-allow）
 *   --shot-streaming              mock 回合，短延迟截工具卡 running
 *   --shot-kernel-menu            打开 Composer 座位弹层 + 内核下拉（别名 --shot-composer-seat）
 *   --shot-palette                打开命令面板
 *   --shot-kernel-missing         Welcome 展开内核菜单（尽量点「未安装」项）
 *   --shot-lang=zh-CN|en          切换界面语言选择器
 *   --shot-delay=<ms>             截图前等待（默认 1500）
 *   --user-data-dir=<dir>         独立实例，避开单实例锁
 *
 * 无 DISPLAY 时自动尝试 xvfb-run（Linux CI/无头环境）。
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const out = args[0] && !args[0].startsWith("--") ? args[0] : "shots/screenshot.png";
const electronArgs = [
  ".",
  `--screenshot=${path.resolve(root, out)}`,
  ...(args[0] && !args[0].startsWith("--") ? args.slice(1) : args),
];

const electronBin = path.join(root, "node_modules", ".bin", "electron");
if (!fs.existsSync(path.join(root, "dist-renderer", "index.html"))) {
  console.error("未找到 dist-renderer，请先运行 npm run build");
  process.exit(1);
}

let cmd = electronBin;
let cmdArgs = electronArgs;
if (!process.env.DISPLAY && process.platform === "linux") {
  const hasXvfb = spawnSync("which", ["xvfb-run"], { encoding: "utf8" }).status === 0;
  if (hasXvfb) {
    cmd = "xvfb-run";
    cmdArgs = ["-a", electronBin, ...electronArgs];
  } else {
    console.warn("无 DISPLAY 且未找到 xvfb-run，截图可能失败");
  }
}

const child = spawn(cmd, cmdArgs, { cwd: root, stdio: "inherit" });
child.on("exit", (code) => {
  if (code === 0) {
    // 单实例锁会让第二个实例静默退出（exit 0 但不截图）：检测产物并提示绕法
    if (fs.existsSync(path.resolve(root, out))) {
      console.log(`截图已保存: ${out}`);
    } else {
      console.error(
        `[shot] 未生成 ${out} —— 应用单实例锁被占用（dev 实例正在运行？）。` +
          ` 加 --user-data-dir=/tmp/vca-shot-profile 用独立实例重试`,
      );
      process.exit(1);
    }
  }
  process.exit(code ?? 1);
});
