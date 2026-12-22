#!/usr/bin/env node
/**
 * UI token 守卫（UI 重设计）。
 * 规则只作用于 src/renderer/styles/ 下除 tokens.css 以外的文件：
 *   1. 不得出现 hex / rgb(a) 颜色字面量 —— 颜色一律走 tokens.css 变量
 *   2. font-size 只能是 var(--fs-*) / em / % / inherit 等相对值；≥24px 视为图标字形尺寸放行
 *   3. border-radius 不得写非 0 的 px —— 用 --radius-xs / -s / (默认) / -lg / -full
 *   4. padding / margin / gap 的 px 字面量须落在网格白名单内
 *   5. 只能引用 tokens.css 定义过的 var(--*)，或运行时注入的 --ui-* / --chat-* 等白名单前缀
 * 整文件做多行匹配（LESSONS 2026-10-15：逐行 rg 会漏掉多行声明）。
 * 用法：node scripts/check-ui-tokens.mjs [--stats]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "src/renderer/styles");
const tokensText = fs.readFileSync(path.join(dir, "tokens.css"), "utf8");
const defined = new Set([...tokensText.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
const SPACE_OK = new Set([0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80]);
// 运行时由 TS 注入（ui-tune / ThemePanel / 组件 style）或组件局部自定义的变量
const RUNTIME_PREFIX = /^--(ui-|chat-|composer-|notice-|wf-|rail-|panel-|kg-|sidebar-|surface-|morph-|term-|tl-|gauss-|pulse-|x$|y$|w$|h$|i$|p$|n$|d$)/;

const violations = [];
const stats = { files: 0, fontSizes: new Set(), hex: 0, rawZIndex: 0, rawZByFile: {}, inlineStyles: 0, windowConfirms: 0, giantFiles: [] };
/** 棘轮上限：只允许降低，禁止新增 */
const MAX_RAW_Z_INDEX = 0;
const MAX_INLINE_STYLES = 139;
const MAX_WINDOW_CONFIRM = 0;
const MAX_GIANT_FILES = 13;
const lineOf = (s, idx) => s.slice(0, idx).split("\n").length;

for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".css") && x !== "tokens.css").sort()) {
  stats.files++;
  const raw = fs.readFileSync(path.join(dir, f), "utf8");
  const s = raw.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")); // 去注释保留行号
  const locallyDefined = new Set([...s.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const add = (idx, rule, text) => violations.push(`${f}:${lineOf(s, idx)}  [${rule}]  ${text.trim().slice(0, 90)}`);

  for (const m of s.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) add(m.index, "hex", m[0]);
  for (const m of s.matchAll(/\brgba?\(/g)) add(m.index, "rgb", s.slice(m.index, m.index + 30));
  for (const m of s.matchAll(/font-size\s*:\s*([^;}]+)/g)) {
    const v = m[1].trim();
    stats.fontSizes.add(v);
    const px = v.match(/^([0-9.]+)px$/);
    if (px && Number(px[1]) < 24) add(m.index, "font-size", m[0]);
  }
  for (const m of s.matchAll(/border(?:-[a-z]+)*-radius\s*:\s*([^;}]+)/g)) {
    for (const px of m[1].matchAll(/\b([0-9.]+)px\b/g)) if (Number(px[1]) !== 0) add(m.index, "radius", m[0]);
  }
  for (const m of s.matchAll(/(?<![-\w])((?:padding|margin)(?:-[a-z]+)*|(?:row-|column-)?gap)\s*:\s*([^;}]+)/g)) {
    for (const px of m[2].matchAll(/-?\b([0-9.]+)px\b/g)) if (!SPACE_OK.has(Number(px[1]))) add(m.index, "spacing", m[0]);
  }
  for (const m of s.matchAll(/var\((--[a-z0-9-]+)/g)) {
    const v = m[1];
    if (!defined.has(v) && !locallyDefined.has(v) && !RUNTIME_PREFIX.test(v)) add(m.index, "undefined-var", v);
  }
  const fileRawZ = [...s.matchAll(/z-index\s*:\s*(-?\d+)\b/g)].length;
  if (fileRawZ > 0) {
    stats.rawZIndex += fileRawZ;
    stats.rawZByFile[f] = fileRawZ;
  }
}

if (stats.rawZIndex > MAX_RAW_Z_INDEX) {
  const breakdown = Object.entries(stats.rawZByFile)
    .map(([file, count]) => `${file}=${count}`)
    .join(", ");
  violations.push(
    `styles/*  [raw-z-index]  总计 ${stats.rawZIndex} > 棘轮上限 ${MAX_RAW_Z_INDEX}（请改用 var(--z-*)；分布：${breakdown}）`,
  );
}

// 5b. 渲染端代码棘轮：内联样式、原生 window.confirm、>1000 行巨石文件
const walkTs = (d) =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walkTs(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : [];
  });
const rendererDir = path.join(root, "src/renderer");
const compDir = path.join(rendererDir, "components");
for (const f of walkTs(compDir)) {
  const s = fs.readFileSync(f, "utf8");
  stats.inlineStyles += (s.match(/\bstyle=\{\{/g) || []).length;
}
for (const f of walkTs(rendererDir)) {
  const s = fs.readFileSync(f, "utf8");
  stats.windowConfirms += (s.match(/\bwindow\.confirm\s*\(/g) || []).length;
  const lines = s.split("\n").length;
  if (lines > 1000 && !/i18n/.test(path.basename(f))) {
    stats.giantFiles.push(`${path.relative(rendererDir, f)}:${lines}`);
  }
}
if (stats.inlineStyles > MAX_INLINE_STYLES) {
  violations.push(
    `src/renderer/components/*  [inline-style]  总计 ${stats.inlineStyles} > 棘轮上限 ${MAX_INLINE_STYLES}（请优先改用样式类与 tokens）`,
  );
}
if (stats.windowConfirms > MAX_WINDOW_CONFIRM) {
  violations.push(
    `src/renderer/*  [window-confirm]  总计 ${stats.windowConfirms} > 棘轮上限 ${MAX_WINDOW_CONFIRM}（请改用 useConfirm()）`,
  );
}
if (stats.giantFiles.length > MAX_GIANT_FILES) {
  violations.push(
    `src/renderer/*  [giant-file]  >1000 行文件 ${stats.giantFiles.length} > 棘轮上限 ${MAX_GIANT_FILES}（${stats.giantFiles.join(", ")}）`,
  );
}

if (process.argv.includes("--stats")) {
  console.log(
    `files=${stats.files} rawZ=${stats.rawZIndex}/${MAX_RAW_Z_INDEX} inlineStyle=${stats.inlineStyles}/${MAX_INLINE_STYLES} windowConfirm=${stats.windowConfirms}/${MAX_WINDOW_CONFIRM} giantFiles=${stats.giantFiles.length}/${MAX_GIANT_FILES} fontSizes=${stats.fontSizes.size}`,
  );
}

// 6. WCAG 相对亮度对比度门禁（v1.1 §3 / §7）
const relLum = (hex) => {
  const h = hex.replace("#", "").trim();
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a, b) => {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
const rootTokens = Object.fromEntries(
  [...tokensText.matchAll(/(--(?:bg-[0-3]|text-[0-2]|border(?:-soft|-1|-strong|-card)?))\s*:\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => [m[1], m[2]]),
);
const checkPalette = (label, p) => {
  const req = [
    ["bg-1/bg-0", contrast(p["--bg-1"], p["--bg-0"]), 1.15],
    ["text-2/bg-0", contrast(p["--text-2"], p["--bg-0"]), 4.5],
    ["text-2/bg-1", contrast(p["--text-2"], p["--bg-1"]), 4.5],
    ["text-2/bg-2", contrast(p["--text-2"], p["--bg-2"]), 4.5],
    ["text-2/bg-3", contrast(p["--text-2"], p["--bg-3"]), 4.5],
    ["text-1/text-2", contrast(p["--text-1"], p["--text-2"]), 1.25],
    ["border/bg-1", contrast(p["--border"], p["--bg-1"]), 1.35],
    ["border-card/bg-1", contrast(p["--border-card"], p["--bg-1"]), 1.6],
  ];
  for (const [pair, val, min] of req) {
    if (!(val >= min)) violations.push(`tokens(${label})  [contrast]  ${pair}=${val.toFixed(3)} < ${min}`);
  }
};
checkPalette("root", rootTokens);

const themeText = fs.readFileSync(path.join(root, "src/renderer/components/ThemePanel.tsx"), "utf8");
const breezeBlock = themeText.match(/id:\s*"breeze"[\s\S]*?surfaces:\s*\{([\s\S]*?)\}/);
if (breezeBlock) {
  const breezeTokens = {
    ...rootTokens,
    ...Object.fromEntries([...breezeBlock[1].matchAll(/"(--[a-z0-9-]+)"\s*:\s*"(#[0-9a-fA-F]{6})"/g)].map((m) => [m[1], m[2]])),
  };
  checkPalette("breeze", breezeTokens);
}

if (violations.length) {
  console.error(`check-ui-tokens: ${violations.length} 处违规\n` + violations.join("\n"));
  process.exit(1);
}
console.log(`check-ui-tokens: OK (${stats.files} files, contrast verified)`);
