#!/usr/bin/env node
/**
 * mcp-computer.mjs — 电脑控制（computer use, Linux）MCP stdio 服务器
 *
 * 用系统工具控制 Linux 桌面：截图、鼠标、键盘、窗口管理，零依赖
 * （仅使用 node 内置模块，外部能力通过 spawnSync 调用系统命令）。
 *
 * 作为 MCP server 的配置示例：
 *   {
 *     "mcpServers": {
 *       "computer": {
 *         "command": "node",
 *         "args": ["/path/to/resources/mcp-computer.mjs"]
 *       }
 *     }
 *   }
 *
 * 依赖安装（Debian/Ubuntu，X11 会话）：
 *   sudo apt install xdotool wmctrl scrot
 * Wayland 会话的输入控制需要 ydotool（并运行 ydotoold），截图需要 grim 或 spectacle。
 *
 * 安全提示：本服务可操作用户桌面上的任意窗口（点击/输入/按键/截屏），
 * 仅应在授权会话中使用。
 *
 * 协议：stdio NDJSON，每行一个完整 JSON-RPC 2.0 消息。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const log = (...a) => console.error('[mcp-computer]', ...a);

// ---------------------------------------------------------------------------
// 环境探测（惰性 + 缓存）
// ---------------------------------------------------------------------------

let envCache = null;

function which(bin) {
  const r = spawnSync('which', [bin], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim().split('\n')[0] : null;
}

function detectEnv() {
  if (envCache) return envCache;
  const sessionType = (process.env.XDG_SESSION_TYPE || '').toLowerCase()
    || (process.env.WAYLAND_DISPLAY ? 'wayland' : process.env.DISPLAY ? 'x11' : 'unknown');
  const toolNames = [
    'xdotool', 'ydotool', 'wmctrl', 'scrot', 'import', 'gnome-screenshot',
    'grim', 'spectacle', 'xdpyinfo', 'identify',
  ];
  const tools = {};
  for (const t of toolNames) tools[t] = which(t);
  envCache = {
    sessionType,
    display: process.env.DISPLAY || null,
    waylandDisplay: process.env.WAYLAND_DISPLAY || null,
    tools,
  };
  log('环境探测:', sessionType, JSON.stringify(Object.fromEntries(
    Object.entries(tools).map(([k, v]) => [k, !!v]))));
  return envCache;
}

// 输入后端：X11 -> xdotool；Wayland -> ydotool
function inputBackend() {
  const env = detectEnv();
  if (env.sessionType === 'wayland') {
    if (env.tools.ydotool) return 'ydotool';
    return null;
  }
  if (env.tools.xdotool) return 'xdotool';
  if (env.tools.ydotool) return 'ydotool';
  return null;
}

function inputUnavailableError() {
  const env = detectEnv();
  if (env.sessionType === 'wayland') {
    return 'Wayland 会话：输入控制需要 ydotool（或改用 X11 会话）。安装后请确保 ydotoold 已运行：`systemctl --user start ydotool` 或 sudo 运行 ydotoold';
  }
  return '缺少输入控制工具：请安装 xdotool（`sudo apt install xdotool`）';
}

// ---------------------------------------------------------------------------
// 安全门禁 + AT-SPI 快照（轻量回落；完整能力请启用 vas-computer-linux）
// ---------------------------------------------------------------------------

const REQUIRE_CONFIRM =
  process.env.VAS_COMPUTER_REQUIRE_CONFIRM === '1' ||
  process.env.VAS_COMPUTER_REQUIRE_CONFIRM === 'true';
const DENY_TOOLS = new Set(
  String(process.env.VAS_COMPUTER_DENY_TOOLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);
/** 可变桌面操作（截图/列表只读除外） */
const MUTATING = new Set([
  'computer_click', 'left_click', 'computer_move', 'mouse_move',
  'computer_scroll', 'scroll', 'computer_type', 'type', 'computer_key', 'key',
  'computer_activate',
]);
let confirmedUntil = 0;
/** @type {Map<string, { x: number, y: number }>} */
const axRefs = new Map();

const ATSPI_PY = `
import json, sys
try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except Exception as e:
    print(json.dumps({"ok": False, "error": "需要 python3-gi + atspi: " + str(e)}))
    sys.exit(0)

def role_name(obj):
    try:
        r = obj.get_role_name()
        return r or "unknown"
    except Exception:
        return "unknown"

def node_name(obj):
    try:
        n = obj.get_name()
        return (n or "").strip()
    except Exception:
        return ""

def extents(obj):
    try:
        e = obj.get_extents(Atspi.CoordType.SCREEN)
        if e and e.width > 0 and e.height > 0:
            return int(e.x), int(e.y), int(e.width), int(e.height)
    except Exception:
        pass
    return None

Atspi.init()
desktop = Atspi.get_desktop(0)
max_nodes = int(sys.argv[1]) if len(sys.argv) > 1 else 80
out = []
ref_i = 0

def walk(obj, depth=0):
    global ref_i
    if len(out) >= max_nodes or obj is None or depth > 14:
        return
    role = role_name(obj)
    name = node_name(obj)
    ext = extents(obj)
    interesting = bool(name) or role in (
        "push button", "button", "check box", "radio button", "combo box",
        "text", "entry", "password text", "link", "menu item", "tab",
        "heading", "list item", "frame", "window", "dialog",
    )
    if interesting:
        item = {"role": role, "name": name[:80], "depth": depth}
        if ext:
            x, y, w, h = ext
            ref_i += 1
            item["ref"] = "e%d" % ref_i
            item["x"] = x + w // 2
            item["y"] = y + h // 2
            item["bounds"] = [x, y, w, h]
        out.append(item)
    try:
        n = obj.get_child_count()
    except Exception:
        n = 0
    for i in range(max(0, n)):
        try:
            walk(obj.get_child_at_index(i), depth + 1)
        except Exception:
            pass

try:
    n = desktop.get_child_count()
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)}))
    sys.exit(0)
for i in range(max(0, n)):
    try:
        walk(desktop.get_child_at_index(i), 0)
    except Exception:
        pass
print(json.dumps({"ok": True, "nodes": out}))
`;

function atspiAvailable() {
  const py = which('python3');
  if (!py) return false;
  const r = spawnSync(py, ['-c', 'import gi; gi.require_version("Atspi","2.0"); from gi.repository import Atspi'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  return r.status === 0;
}

function runAtspiSnapshot(maxNodes = 80) {
  const py = which('python3');
  if (!py) return { ok: false, error: '未找到 python3（AT-SPI 快照需要 python3-gi）' };
  const r = spawnSync(py, ['-c', ATSPI_PY, String(maxNodes)], {
    encoding: 'utf8',
    timeout: 15_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (r.error) return { ok: false, error: r.error.message };
  const text = (r.stdout || '').trim();
  if (!text) return { ok: false, error: (r.stderr || 'AT-SPI 无输出').slice(0, 400) };
  try {
    return JSON.parse(text);
  } catch {
    return { ok: false, error: 'AT-SPI 输出不是 JSON: ' + text.slice(0, 200) };
  }
}

function gateMutating(toolName) {
  if (!REQUIRE_CONFIRM) return null;
  if (!MUTATING.has(toolName)) return null;
  if (Date.now() <= confirmedUntil) return null;
  return {
    isError: true,
    text:
      '安全门禁：已设置 VAS_COMPUTER_REQUIRE_CONFIRM。请先调用 computer_confirm（可传 durationSec），' +
      '再执行点击/键入等可变操作。网页任务请改用浏览器 MCP。',
  };
}

// ---------------------------------------------------------------------------
// 子进程执行
// ---------------------------------------------------------------------------

function run(cmd, args, timeoutMs = 10000) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: timeoutMs, shell: false });
  if (r.error) {
    return { ok: false, error: `${cmd} 执行失败: ${r.error.message}` };
  }
  if (r.status !== 0) {
    const stderr = (r.stderr || '').trim().slice(0, 500);
    return { ok: false, error: `${cmd} 退出码 ${r.status}${stderr ? ': ' + stderr : ''}` };
  }
  return { ok: true, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function errText(msg) {
  return { isError: true, text: msg };
}

// ---------------------------------------------------------------------------
// ydotool 键码映射（Linux input event codes）
// ---------------------------------------------------------------------------

const YDOTOOL_MODS = {
  ctrl: 29, control: 29,
  shift: 42,
  alt: 56,
  super: 125, meta: 125, win: 125, cmd: 125,
};

const YDOTOOL_KEYS = {
  a: 30, b: 48, c: 46, d: 32, e: 18, f: 33, g: 34, h: 35, i: 23, j: 36,
  k: 37, l: 38, m: 50, n: 49, o: 24, p: 25, q: 16, r: 19, s: 31, t: 20,
  u: 22, v: 47, w: 17, x: 45, y: 21, z: 44,
  '1': 2, '2': 3, '3': 4, '4': 5, '5': 6, '6': 7, '7': 8, '8': 9, '9': 10, '0': 11,
  return: 28, enter: 28,
  tab: 15,
  escape: 1, esc: 1,
  backspace: 14,
  delete: 111, del: 111,
  up: 103, down: 108, left: 105, right: 106,
  space: 57,
  f1: 59, f2: 60, f3: 61, f4: 62, f5: 63, f6: 64,
  f7: 65, f8: 66, f9: 67, f10: 68, f11: 87, f12: 88,
  home: 102, end: 107, pageup: 104, pagedown: 109,
};

// 把 "ctrl+s" 风格按键串映射为 ydotool key 参数（code:1 按下 / code:0 释放）
function ydotoolKeyArgs(keys) {
  const parts = String(keys).toLowerCase().split('+').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { error: '空按键串' };
  const mods = [];
  let main = null;
  for (const p of parts) {
    if (YDOTOOL_MODS[p] !== undefined) {
      mods.push(YDOTOOL_MODS[p]);
    } else if (main === null && YDOTOOL_KEYS[p] !== undefined) {
      main = YDOTOOL_KEYS[p];
    } else {
      return { error: `无法识别的键名: "${p}"（支持 ctrl/shift/alt/super + 字母数字/Return/Tab/Escape/Backspace/Delete/方向键/space/F1-F12 等）` };
    }
  }
  if (main === null) return { error: `按键串缺少主键: "${keys}"` };
  const seq = [...mods, main];
  const args = [];
  for (const c of seq) args.push(`${c}:1`);
  for (const c of [...seq].reverse()) args.push(`${c}:0`);
  return { args };
}

// ---------------------------------------------------------------------------
// 截图后端
// ---------------------------------------------------------------------------

function tryScreenshot(file) {
  const env = detectEnv();
  const candidates = [];
  if (env.sessionType !== 'wayland') {
    if (env.tools.scrot) candidates.push([env.tools.scrot, [file]]);
    if (env.tools.import) candidates.push([env.tools.import, ['-window', 'root', file]]);
    if (env.tools['gnome-screenshot']) candidates.push([env.tools['gnome-screenshot'], ['-f', file]]);
  }
  if (env.tools.grim) candidates.push([env.tools.grim, [file]]);
  if (env.tools.spectacle) candidates.push([env.tools.spectacle, ['-b', '-n', '-o', file]]);
  if (env.sessionType === 'wayland' && env.tools['gnome-screenshot']) {
    candidates.push([env.tools['gnome-screenshot'], ['-f', file]]);
  }

  const tried = [];
  for (const [cmd, args] of candidates) {
    const r = run(cmd, args, 15000);
    if (r.ok && fs.existsSync(file) && fs.statSync(file).size > 0) {
      return { ok: true, backend: path.basename(cmd) };
    }
    tried.push(`${path.basename(cmd)}: ${r.error || '未生成文件'}`);
  }
  const hint = env.sessionType === 'wayland'
    ? '请安装 grim 或 spectacle（Wayland）'
    : '请安装 scrot / imagemagick / gnome-screenshot（如 `sudo apt install scrot`）';
  return {
    ok: false,
    error: tried.length
      ? `所有截图后端均失败 — ${tried.join('；')}。${hint}`
      : `无可用截图工具。${hint}`,
  };
}

function screenResolution() {
  const env = detectEnv();
  if (env.tools.xdpyinfo) {
    const r = run(env.tools.xdpyinfo, [], 5000);
    const m = /dimensions:\s*(\d+x\d+)/.exec(r.stdout || '');
    if (m) return m[1];
  }
  return null;
}

function imageDimensions(file) {
  const env = detectEnv();
  if (env.tools.identify) {
    const r = run(env.tools.identify, ['-format', '%wx%h', file], 5000);
    if (r.ok && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

// ---------------------------------------------------------------------------
// 工具定义
// ---------------------------------------------------------------------------

const tools = [
  {
    name: 'computer_info',
    description:
      '返回当前桌面环境信息（会话类型 X11/Wayland、DISPLAY、可用/缺失的控制工具及安装建议）的 JSON。网页任务请优先使用浏览器 MCP（vas-browser / vas-browser-playwright），不要用桌面坐标点网页。',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'computer_screenshot',
    description: '对整个屏幕截图（PNG），保存到指定路径（缺省为系统临时目录），返回路径、分辨率与图片内容。别名：screenshot。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '截图保存路径（可选）' } },
      required: [],
    },
  },
  {
    name: 'screenshot',
    description: 'Anthropic computer-use 兼容别名 → computer_screenshot。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '截图保存路径（可选）' } },
      required: [],
    },
  },
  {
    name: 'computer_click',
    description:
      '点击：优先传 ref（来自 computer_snapshot 的 eN）；也可传屏幕坐标 (x, y)。默认左键。别名：left_click。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'computer_snapshot 返回的短引用，如 e3' },
        x: { type: 'number', description: '屏幕 X 坐标（无 ref 时必填）' },
        y: { type: 'number', description: '屏幕 Y 坐标（无 ref 时必填）' },
        button: { type: 'string', enum: ['left', 'middle', 'right'], description: '鼠标按键，默认 left' },
      },
      required: [],
    },
  },
  {
    name: 'left_click',
    description: 'Anthropic computer-use 兼容别名 → computer_click（左键；支持 ref 或坐标）。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'computer_snapshot 返回的短引用' },
        x: { type: 'number', description: '屏幕 X 坐标' },
        y: { type: 'number', description: '屏幕 Y 坐标' },
      },
      required: [],
    },
  },
  {
    name: 'computer_move',
    description: '把鼠标指针移动到屏幕坐标 (x, y)。别名：mouse_move。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '屏幕 X 坐标' },
        y: { type: 'number', description: '屏幕 Y 坐标' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'mouse_move',
    description: 'Anthropic computer-use 兼容别名 → computer_move。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number', description: '屏幕 X 坐标' },
        y: { type: 'number', description: '屏幕 Y 坐标' },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'computer_scroll',
    description: '在当前鼠标位置滚动滚轮，direction 为 up 或 down，clicks 默认 3。别名：scroll。',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'], description: '滚动方向' },
        clicks: { type: 'number', description: '滚动格数，默认 3' },
        // Anthropic 风格：scroll_direction / scroll_amount
        scroll_direction: { type: 'string', enum: ['up', 'down'] },
        scroll_amount: { type: 'number' },
      },
      required: [],
    },
  },
  {
    name: 'scroll',
    description: 'Anthropic computer-use 兼容别名 → computer_scroll。',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'] },
        clicks: { type: 'number' },
        scroll_direction: { type: 'string', enum: ['up', 'down'] },
        scroll_amount: { type: 'number' },
      },
      required: [],
    },
  },
  {
    name: 'computer_type',
    description: '在当前焦点位置键入一段文本（逐字符模拟键盘输入）。别名：type。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要键入的文本' } },
      required: ['text'],
    },
  },
  {
    name: 'type',
    description: 'Anthropic computer-use 兼容别名 → computer_type。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要键入的文本' } },
      required: ['text'],
    },
  },
  {
    name: 'computer_key',
    description: '按下组合键，xdotool 语法，如 "ctrl+s"、"alt+Tab"、"Return"。别名：key（可用 key 参数）。',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string', description: '组合键，如 "ctrl+s"' },
        key: { type: 'string', description: 'Anthropic 风格单键/组合键' },
      },
      required: [],
    },
  },
  {
    name: 'key',
    description: 'Anthropic computer-use 兼容别名 → computer_key。',
    inputSchema: {
      type: 'object',
      properties: {
        keys: { type: 'string' },
        key: { type: 'string' },
      },
      required: [],
    },
  },
  {
    name: 'computer_windows',
    description: '列出所有桌面窗口（id、桌面号、主机、标题）。需要 wmctrl。',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'computer_activate',
    description: '激活（聚焦并置顶）指定窗口：优先按窗口 id（wmctrl -i -a），否则按标题匹配（wmctrl -a）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '窗口 id（如 0x03e00003，来自 computer_windows）' },
        title: { type: 'string', description: '窗口标题（子串匹配）' },
      },
      required: [],
    },
  },
  {
    name: 'computer_snapshot',
    description:
      'AT-SPI 无障碍树快照（需 python3-gi + at-spi2）。为可点击节点分配 eN ref，随后可用 computer_click(ref=eN)。完整 Wayland/AT-SPI 体验请启用 vas-computer-linux。',
    inputSchema: {
      type: 'object',
      properties: { maxNodes: { type: 'number', description: '最多节点数，默认 80' } },
      required: [],
    },
  },
  {
    name: 'computer_confirm',
    description:
      '安全门禁放行：当环境变量 VAS_COMPUTER_REQUIRE_CONFIRM=1 时，必须先调用本工具，才允许点击/键入等可变操作。durationSec 默认 120。',
    inputSchema: {
      type: 'object',
      properties: { durationSec: { type: 'number', description: '放行秒数，默认 120，最大 600' } },
      required: [],
    },
  },
];
/** Anthropic computer-use 风格别名 → 内部 handler */
const TOOL_ALIASES = {
  screenshot: 'computer_screenshot',
  left_click: 'computer_click',
  mouse_move: 'computer_move',
  scroll: 'computer_scroll',
  type: 'computer_type',
  key: 'computer_key',
};

function normalizeArgs(name, args) {
  const a = { ...(args || {}) };
  if (name === 'left_click') a.button = a.button || 'left';
  if (name === 'scroll' || name === 'computer_scroll') {
    if (!a.direction && a.scroll_direction) a.direction = a.scroll_direction;
    if (a.clicks === undefined && a.scroll_amount !== undefined) a.clicks = a.scroll_amount;
    if (!a.direction) a.direction = 'down';
  }
  if (name === 'key' || name === 'computer_key') {
    if (!a.keys && a.key) a.keys = a.key;
  }
  return a;
}
// ---------------------------------------------------------------------------
// 工具实现
// ---------------------------------------------------------------------------

const handlers = {
  async computer_info() {
    const env = detectEnv();
    const missing = [];
    const suggestions = [];
    if (!env.tools.xdotool && env.sessionType !== 'wayland') {
      missing.push('xdotool');
      suggestions.push('sudo apt install xdotool');
    }
    if (env.sessionType === 'wayland' && !env.tools.ydotool) {
      missing.push('ydotool');
      suggestions.push('安装 ydotool 并运行 ydotoold（或改用 X11 会话）');
    }
    if (!env.tools.wmctrl) {
      missing.push('wmctrl');
      suggestions.push('sudo apt install wmctrl');
    }
    const shotTools = ['scrot', 'import', 'gnome-screenshot', 'grim', 'spectacle'];
    if (!shotTools.some((t) => env.tools[t])) {
      missing.push('截图工具(scrot/imagemagick/gnome-screenshot/grim/spectacle 任一)');
      suggestions.push(env.sessionType === 'wayland' ? 'sudo apt install grim' : 'sudo apt install scrot');
    }
    const atspi = atspiAvailable();
    if (!atspi) {
      suggestions.push('可选：sudo apt install python3-gi gir1.2-atspi-2.0（启用 computer_snapshot）');
      suggestions.push('推荐：启用内置 vas-computer-linux（@agent-sh/computer-use-linux，AT-SPI/Wayland）');
    }
    return JSON.stringify({
      sessionType: env.sessionType,
      display: env.display,
      waylandDisplay: env.waylandDisplay,
      inputBackend: inputBackend(),
      tools: Object.fromEntries(Object.entries(env.tools).map(([k, v]) => [k, v || false])),
      missing,
      installSuggestions: suggestions,
      atspiAvailable: atspi,
      security: {
        requireConfirm: REQUIRE_CONFIRM,
        denyTools: [...DENY_TOOLS],
        confirmedUntil: confirmedUntil || null,
        note: '网页任务请优先浏览器 MCP（vas-browser / vas-browser-playwright），勿用桌面坐标点网页。',
      },
    }, null, 2);
  },

  async computer_confirm(args) {
    const sec = Math.min(600, Math.max(1, Number(args.durationSec) || 120));
    confirmedUntil = Date.now() + sec * 1000;
    return `已放行可变桌面操作 ${sec} 秒（至 ${new Date(confirmedUntil).toISOString()}）`;
  },

  async computer_snapshot(args) {
    const maxNodes = Number(args.maxNodes) > 0 ? Math.min(Math.floor(Number(args.maxNodes)), 200) : 80;
    const snap = runAtspiSnapshot(maxNodes);
    if (!snap.ok) {
      return {
        isError: true,
        text:
          `${snap.error}\n提示：安装 python3-gi gir1.2-atspi-2.0，或启用内置 MCP vas-computer-linux（业界 AT-SPI 后端）。`,
      };
    }
    axRefs.clear();
    const lines = [];
    for (const n of snap.nodes || []) {
      const indent = '  '.repeat(Math.min(n.depth || 0, 10));
      const ref = n.ref ? ` [ref=${n.ref}]` : '';
      if (n.ref && typeof n.x === 'number' && typeof n.y === 'number') {
        axRefs.set(n.ref, { x: n.x, y: n.y });
      }
      const namePart = n.name ? ` ${JSON.stringify(n.name)}` : '';
      lines.push(`${indent}- ${n.role}${ref}${namePart}`);
    }
    return `AT-SPI snapshot · refs=${axRefs.size}\n` + (lines.join('\n') || '(empty)');
  },

  async computer_screenshot(args) {
    const file = args.path
      || path.join(os.tmpdir(), 'vas-computer-shots', `shot-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const r = tryScreenshot(file);
    if (!r.ok) return errText(r.error);
    const res = imageDimensions(file) || screenResolution();
    const b64 = fs.readFileSync(file).toString('base64');
    return {
      text: `截图已保存: ${file}（后端 ${r.backend}${res ? `，分辨率 ${res}` : ''}）`,
      image: { data: b64, mimeType: 'image/png' },
    };
  },

  async computer_click(args) {
    const backend = inputBackend();
    if (!backend) return errText(inputUnavailableError());
    let x = args.x;
    let y = args.y;
    if (args.ref) {
      const pt = axRefs.get(String(args.ref));
      if (!pt) {
        return errText(`未知 ref: ${args.ref}（请先调用 computer_snapshot）`);
      }
      x = pt.x;
      y = pt.y;
    }
    if (typeof x !== 'number' || typeof y !== 'number' || Number.isNaN(x) || Number.isNaN(y)) {
      return errText('需要提供 ref（来自 computer_snapshot）或坐标 x/y');
    }
    const button = args.button || 'left';
    if (backend === 'xdotool') {
      const btnMap = { left: '1', middle: '2', right: '3' };
      const r = run('xdotool', ['mousemove', String(x), String(y), 'click', btnMap[button] || '1']);
      if (!r.ok) return errText(r.error);
      return `已在 (${x}, ${y}) 点击${button}键${args.ref ? ` [ref=${args.ref}]` : ''}`;
    }
    // ydotool: 0xC0 左键 / 0xC1 右键 / 0xC2 中键
    const btnMap = { left: '0xC0', right: '0xC1', middle: '0xC2' };
    let r = run('ydotool', ['mousemove', '--xpos', String(x), '--ypos', String(y)]);
    if (!r.ok) return errText(`${r.error}（ydotool 需要 ydotoold 运行：systemctl --user start ydotool 或 sudo ydotoold）`);
    r = run('ydotool', ['click', btnMap[button] || '0xC0']);
    if (!r.ok) return errText(`${r.error}（ydotool 需要 ydotoold 运行：systemctl --user start ydotool 或 sudo ydotoold）`);
    return `已在 (${x}, ${y}) 点击${button}键${args.ref ? ` [ref=${args.ref}]` : ''}`;
  },

  async computer_move(args) {
    const backend = inputBackend();
    if (!backend) return errText(inputUnavailableError());
    const { x, y } = args;
    const r = backend === 'xdotool'
      ? run('xdotool', ['mousemove', String(x), String(y)])
      : run('ydotool', ['mousemove', '--xpos', String(x), '--ypos', String(y)]);
    if (!r.ok) return errText(r.error);
    return `鼠标已移动到 (${x}, ${y})`;
  },

  async computer_scroll(args) {
    const backend = inputBackend();
    if (!backend) return errText(inputUnavailableError());
    if (backend !== 'xdotool') {
      return errText('当前输入后端（ydotool）暂不支持滚动；请在 X11 会话下使用 xdotool');
    }
    const clicks = Number(args.clicks) > 0 ? Math.floor(Number(args.clicks)) : 3;
    const btn = args.direction === 'up' ? '4' : '5';
    const r = run('xdotool', ['click', '--repeat', String(clicks), '--delay', '80', btn]);
    if (!r.ok) return errText(r.error);
    return `已向${args.direction === 'up' ? '上' : '下'}滚动 ${clicks} 格`;
  },

  async computer_type(args) {
    const backend = inputBackend();
    if (!backend) return errText(inputUnavailableError());
    // 注意 `--` 防止文本被解析为选项
    const r = backend === 'xdotool'
      ? run('xdotool', ['type', '--delay', '12', '--', args.text])
      : run('ydotool', ['type', '--', args.text]);
    if (!r.ok) return errText(r.error);
    return `已键入 ${String(args.text).length} 个字符`;
  },

  async computer_key(args) {
    const backend = inputBackend();
    if (!backend) return errText(inputUnavailableError());
    const keys = args.keys || args.key;
    if (!keys) return errText('需要提供 keys 或 key');
    if (backend === 'xdotool') {
      const r = run('xdotool', ['key', '--', keys]);
      if (!r.ok) return errText(r.error);
      return `已按下 ${keys}`;
    }
    const m = ydotoolKeyArgs(keys);
    if (m.error) return errText(m.error);
    const r = run('ydotool', ['key', ...m.args]);
    if (!r.ok) return errText(`${r.error}（ydotool 需要 ydotoold 运行：systemctl --user start ydotool 或 sudo ydotoold）`);
    return `已按下 ${keys}`;
  },

  async computer_windows() {
    const env = detectEnv();
    if (!env.tools.wmctrl) {
      return errText('缺少 wmctrl，无法列出窗口。安装：`sudo apt install wmctrl`');
    }
    const r = run('wmctrl', ['-l']);
    if (!r.ok) return errText(r.error);
    const wins = [];
    for (const line of r.stdout.split('\n')) {
      if (!line.trim()) continue;
      const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/.exec(line);
      if (m) wins.push({ id: m[1], desktop: m[2], host: m[3], title: m[4] });
    }
    if (!wins.length) return '当前没有列出任何窗口';
    const lines = wins.map((w) => `${w.id}  [桌面 ${w.desktop}]  ${w.title}  (${w.host})`);
    return `共 ${wins.length} 个窗口:\n${lines.join('\n')}`;
  },

  async computer_activate(args) {
    const env = detectEnv();
    if (!env.tools.wmctrl) {
      return errText('缺少 wmctrl，无法激活窗口。安装：`sudo apt install wmctrl`');
    }
    if (args.id) {
      const r = run('wmctrl', ['-i', '-a', String(args.id)]);
      if (!r.ok) return errText(r.error);
      return `已激活窗口 id=${args.id}`;
    }
    if (args.title) {
      const r = run('wmctrl', ['-a', String(args.title)]);
      if (!r.ok) return errText(r.error);
      return `已按标题激活窗口: ${args.title}`;
    }
    return errText('需要提供 id 或 title 参数之一');
  },
};

// ---------------------------------------------------------------------------
// MCP stdio 服务器（NDJSON / JSON-RPC 2.0）
// ---------------------------------------------------------------------------

const SERVER_NAME = 'vas-computer';
const SERVER_VERSION = '0.1.0';

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function okResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function errResult(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  if (typeof method !== 'string') return;
  if (method.startsWith('notifications/') || id === undefined || id === null) return;

  switch (method) {
    case 'initialize':
      okResult(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });
      return;
    case 'ping':
      okResult(id, {});
      return;
    case 'tools/list':
      okResult(id, { tools });
      return;
    case 'tools/call': {
      const rawName = params?.name;
      const name = TOOL_ALIASES[rawName] || rawName;
      if (DENY_TOOLS.has(rawName) || DENY_TOOLS.has(name)) {
        okResult(id, {
          content: [{
            type: 'text',
            text: `工具已被 VAS_COMPUTER_DENY_TOOLS 拒绝: ${rawName}`,
          }],
          isError: true,
        });
        return;
      }
      const gate = gateMutating(name) || gateMutating(rawName);
      if (gate) {
        okResult(id, {
          content: [{ type: 'text', text: gate.text }],
          isError: true,
        });
        return;
      }
      const handler = handlers[name];
      if (!handler) {
        okResult(id, {
          content: [{ type: 'text', text: `未知工具: ${rawName}` }],
          isError: true,
        });
        return;
      }
      try {
        const out = await handler(normalizeArgs(rawName, params?.arguments || {}));
        const content = [];
        if (out && typeof out === 'object' && (out.text !== undefined || out.image)) {
          if (out.text !== undefined) content.push({ type: 'text', text: String(out.text) });
          if (out.image) content.push({ type: 'image', data: out.image.data, mimeType: out.image.mimeType });
          const res = { content };
          if (out.isError) res.isError = true;
          okResult(id, res);
        } else {
          okResult(id, { content: [{ type: 'text', text: String(out) }] });
        }
      } catch (e) {
        okResult(id, {
          content: [{ type: 'text', text: `工具执行失败: ${e?.message || e}` }],
          isError: true,
        });
      }
      return;
    }
    default:
      errResult(id, -32601, `方法未实现: ${method}`);
  }
}

function main() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      errResult(null, -32700, 'JSON 解析失败');
      return;
    }
    handleMessage(msg).catch((e) => log('消息处理异常:', e));
  });
  rl.on('close', () => process.exit(0));
  process.stdin.on('end', () => process.exit(0));
  log(`${SERVER_NAME} v${SERVER_VERSION} 已启动，等待 stdio 消息`);
}

main();
