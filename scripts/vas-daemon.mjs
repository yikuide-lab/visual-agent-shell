#!/usr/bin/env node
/**
 * VAS Headless Daemon 入口脚本。
 *
 * 优先加载编译产物 `dist-electron/main/vas-daemon-core.js`，驱动真实的
 * `SessionManager`、`SettingsStore`、`WorkspaceManager` 与 12+ 内核。
 * 若尚未执行 `tsc -p tsconfig.node.json`，给出清晰提示。
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CORE_ENTRY = path.join(REPO_ROOT, "dist-electron", "main", "vas-daemon-core.js");

if (!fs.existsSync(CORE_ENTRY)) {
  console.error(
    "[vas-daemon] 未找到编译产物 dist-electron/main/vas-daemon-core.js，请先运行: npx tsc -p tsconfig.node.json",
  );
  process.exit(1);
}

const require = createRequire(import.meta.url);
const { startStdioDaemon } = require(CORE_ENTRY);

startStdioDaemon({ appRoot: REPO_ROOT });
