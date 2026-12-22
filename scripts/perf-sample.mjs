#!/usr/bin/env node
/**
 * 性能采样脚本（Linux）：任务期间逐秒采样 Electron 各进程 CPU，复刻
 * 「GPU 进程平均 CPU / Renderer 平均 CPU」对照口径。
 *
 * 用法：
 *   node scripts/perf-sample.mjs [--seconds 150] [--interval 1]
 *        [--match visual-agent-shell] [--pid <主进程 PID>] [--out <csv 路径>]
 *
 * 典型用法（应用已在跑压力回合时另开终端采样）：
 *   MOCK_STREAM_MS=150000 npx electron . --demo \
 *     --screenshot=/tmp/perf-shot.png --shot-delay=600000 \
 *     --user-data-dir=/tmp/vca-perf-profile &
 *   node scripts/perf-sample.mjs --seconds 150 --out /tmp/perf-baseline.csv
 *
 * 注：演示回合（--demo）当前内嵌在 --screenshot 分支内创建，故单独跑压力场景需带上
 * --screenshot=<丢弃路径> 与超大 --shot-delay（防止提前截图退出；采样完手动杀进程）。
 *
 * 进程归类：main / gpu（--type=gpu-process）/ renderer / utility /
 * child（内核子进程，如 mock-agent.mjs）；CPU 归一为「单核百分比」
 * （100% = 占满 1 个逻辑核，与 top / Activity Monitor 口径一致）。
 */
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
function flag(name, dflt) {
  const i = args.indexOf(name);
  if (i >= 0 && args[i + 1] && !args[i + 1].startsWith("--")) return args[i + 1];
  const pref = args.find((a) => a.startsWith(`${name}=`));
  return pref ? pref.slice(name.length + 1) : dflt;
}

const SECONDS = Number(flag("--seconds", "150")) || 150;
const INTERVAL = Number(flag("--interval", "1")) || 1;
const MATCH = flag("--match", "visual-agent-shell");
const OUT = flag("--out", "");
const PID_ARG = Number(flag("--pid", "0")) || 0;

const HZ = (() => {
  try {
    const r = spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8" });
    const v = Number(r.stdout?.trim());
    return Number.isFinite(v) && v > 0 ? v : 100;
  } catch {
    return 100;
  }
})();

function readCmdline(pid) {
  try {
    return fs
      .readFileSync(`/proc/${pid}/cmdline`, "utf8")
      .split("\0")
      .filter(Boolean)
      .join(" ");
  } catch {
    return null;
  }
}

/** /proc/<pid>/stat：comm 可能含空格/括号，取最后一个 ')' 之后按字段号定位。 */
function readStat(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
    // rest[0]=state(3) rest[1]=ppid(4) rest[11]=utime(14) rest[12]=stime(15) rest[21]=rss(24)
    return {
      ppid: Number(rest[1]),
      utime: Number(rest[11]),
      stime: Number(rest[12]),
      rssBytes: Number(rest[21]) * 4096,
    };
  } catch {
    return null;
  }
}

function allPids() {
  try {
    return fs
      .readdirSync("/proc")
      .filter((n) => /^\d+$/.test(n))
      .map(Number);
  } catch {
    return [];
  }
}

function findMainPid() {
  if (PID_ARG) return PID_ARG;
  const candidates = [];
  for (const pid of allPids()) {
    const cmd = readCmdline(pid);
    if (!cmd) continue;
    if (cmd.includes("--type=")) continue;
    // 排除 npx/node 包装脚本（electron/cli.js —— 它是真实主进程的父级）
    if (cmd.includes("cli.js")) continue;
    if (cmd.includes(MATCH) && cmd.includes("electron")) candidates.push({ pid, cmd });
  }
  if (candidates.length === 0) return 0;
  if (candidates.length > 1) {
    console.error(`[perf-sample] 匹配到多个主进程，请用 --pid 指定：`);
    for (const c of candidates) console.error(`  ${c.pid}  ${c.cmd.slice(0, 140)}`);
    process.exit(2);
  }
  return candidates[0].pid;
}

function classify(cmd, pid, mainPid) {
  if (cmd.includes("--type=gpu-process")) return "gpu";
  if (cmd.includes("--type=renderer")) return "renderer";
  if (cmd.includes("--type=utility")) return "utility";
  if (cmd.includes("--type=zygote")) return "misc";
  if (pid === mainPid) return "main";
  return "child";
}

/** 主进程的完整后代树（BFS）。 */
function treeOf(mainPid) {
  const children = new Map();
  const info = new Map();
  for (const pid of allPids()) {
    const stat = readStat(pid);
    if (!stat) continue;
    info.set(pid, stat);
    if (!children.has(stat.ppid)) children.set(stat.ppid, []);
    children.get(stat.ppid).push(pid);
  }
  const out = [];
  const queue = [mainPid];
  while (queue.length > 0) {
    const pid = queue.shift();
    out.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return out;
}

const mainPid = findMainPid();
if (!mainPid) {
  console.error(`[perf-sample] 未找到包含「${MATCH}」的 Electron 主进程；请先启动应用，或用 --pid 指定。`);
  process.exit(1);
}
console.log(
  `[perf-sample] 主进程 ${mainPid} · 采样 ${SECONDS}s / 每 ${INTERVAL}s · 匹配「${MATCH}」` +
    (OUT ? ` · CSV → ${OUT}` : ""),
);

const CLASSES = ["main", "gpu", "renderer", "utility", "child", "misc"];
const prevCpu = new Map(); // pid -> 累计秒
const rows = []; // { t, pct: {...}, rss: {...} }
const csvLines = ["t," + CLASSES.map((c) => `${c}_pct`).join(",") + "," + CLASSES.map((c) => `${c}_rss_mb`).join(",")];

function sampleOnce() {
  const tree = treeOf(mainPid);
  const pct = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  const rss = Object.fromEntries(CLASSES.map((c) => [c, 0]));
  for (const pid of tree) {
    const stat = readStat(pid);
    if (!stat) continue;
    const cmd = readCmdline(pid) ?? "";
    const cls = classify(cmd, pid, mainPid);
    const cpu = (stat.utime + stat.stime) / HZ;
    const prev = prevCpu.get(pid);
    if (prev !== undefined) pct[cls] += Math.max(0, ((cpu - prev) / INTERVAL) * 100);
    prevCpu.set(pid, cpu);
    rss[cls] += stat.rssBytes / (1024 * 1024);
  }
  return { pct, rss };
}

function fmt(n) {
  return n.toFixed(1).padStart(6);
}

let t = 0;
const timer = setInterval(() => {
  t += INTERVAL;
  const { pct, rss } = sampleOnce();
  rows.push({ t, pct, rss });
  csvLines.push(
    [
      t,
      ...CLASSES.map((c) => pct[c].toFixed(1)),
      ...CLASSES.map((c) => rss[c].toFixed(1)),
    ].join(","),
  );
  console.log(
    `t=${String(t).padStart(3)}s ` +
      `main ${fmt(pct.main)}%  gpu ${fmt(pct.gpu)}%  renderer ${fmt(pct.renderer)}%  ` +
      `child ${fmt(pct.child)}%  | rss main ${rss.main.toFixed(0)}MB gpu ${rss.gpu.toFixed(0)}MB renderer ${rss.renderer.toFixed(0)}MB`,
  );
  if (t >= SECONDS) finish();
}, INTERVAL * 1000);

function summary() {
  if (rows.length === 0) return;
  const avg = (c) => rows.reduce((s, r) => s + r.pct[c], 0) / rows.length;
  const max = (c) => Math.max(...rows.map((r) => r.pct[c]));
  // 活跃窗口：主进程/gpu/renderer 合计 ≥ 20% 的采样（近似「在执行任务」时段）
  const active = rows.filter((r) => r.pct.main + r.pct.gpu + r.pct.renderer >= 20);
  const avgActive = (c) =>
    active.length > 0 ? active.reduce((s, r) => s + r.pct[c], 0) / active.length : 0;
  console.log("\n── 汇总（单核百分比） ─────────────────────────────");
  console.log(`采样点 ${rows.length}（活跃 ${active.length}）`);
  console.log(`类目       平均    峰值   活跃平均`);
  for (const c of CLASSES) {
    if (avg(c) < 0.05 && avgActive(c) < 0.05) continue;
    console.log(`${c.padEnd(10)} ${fmt(avg(c))}  ${fmt(max(c))}   ${fmt(avgActive(c))}`);
  }
}

function finish() {
  clearInterval(timer);
  summary();
  if (OUT) {
    fs.writeFileSync(OUT, csvLines.join("\n") + "\n");
    console.log(`CSV 已写入 ${OUT}`);
  }
  process.exit(0);
}

process.on("SIGINT", () => {
  console.log("\n[perf-sample] 收到 SIGINT，提前汇总");
  finish();
});
