#!/usr/bin/env node
/**
 * mcp-browser.mjs — 浏览器控制（browser use）MCP stdio 服务器
 *
 * 通过 Chrome DevTools Protocol (CDP) 控制本机 Chrome/Chromium，零依赖
 * （仅使用 node 内置模块；WebSocket 客户端为内置手写实现，RFC6455）。
 *
 * 作为 MCP server 的配置示例（各编码智能体内核的 MCP 配置中）：
 *   {
 *     "mcpServers": {
 *       "browser": {
 *         "command": "node",
 *         "args": ["/path/to/resources/mcp-browser.mjs"]
 *       }
 *     }
 *   }
 *
 * 依赖说明：只需系统安装 Chrome / Chromium / Edge / Brave 之一；
 * 可用环境变量 VAS_BROWSER_BIN 指定浏览器可执行文件路径。
 * 无 DISPLAY/WAYLAND_DISPLAY 时自动以 --headless=new 启动。
 *
 * 连接已有 Chrome（复用登录态）：
 *   browser_connect({ port }) 或环境变量 VAS_BROWSER_CDP_URL / VAS_BROWSER_DEBUG_PORT
 *   目标 Chrome 需以 --remote-debugging-port=<port> 启动。
 *
 * 安全提示：browser_eval 可在页面上下文执行任意 JavaScript，
 * 等同于把当前浏览会话（含登录态）交给调用方，仅用于授权环境。
 *
 * 协议：stdio NDJSON，每行一个完整 JSON-RPC 2.0 消息。
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const log = (...a) => console.error('[mcp-browser]', ...a);

// ---------------------------------------------------------------------------
// 极简 WebSocket 客户端（RFC6455，仅文本消息，支持续帧/ping/pong/close）
// ---------------------------------------------------------------------------

class WsClient {
  constructor(url) {
    this.url = new URL(url);
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];       // 续帧缓冲
    this.fragmentOp = 0;
    this.onMessage = null;     // (string) => void
    this.onClose = null;       // () => void
    this.closed = false;
  }

  connect(timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const host = this.url.hostname;
      const port = Number(this.url.port) || 80;
      const pathPart = this.url.pathname + this.url.search;
      const sock = net.connect(port, host);
      this.socket = sock;
      let handshakeDone = false;
      let raw = Buffer.alloc(0);

      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error('WebSocket 握手超时'));
      }, timeoutMs);

      const fail = (err) => {
        clearTimeout(timer);
        sock.destroy();
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      sock.on('error', fail);
      sock.on('close', () => this.#handleClose());
      sock.on('data', (chunk) => {
        if (!handshakeDone) {
          raw = Buffer.concat([raw, chunk]);
          const idx = raw.indexOf('\r\n\r\n');
          if (idx === -1) return;
          const head = raw.slice(0, idx).toString('latin1');
          const rest = raw.slice(idx + 4);
          const statusLine = head.split('\r\n')[0] || '';
          if (!/^HTTP\/1\.1 101/.test(statusLine)) {
            return fail(new Error(`WebSocket 握手失败: ${statusLine}`));
          }
          const expect = crypto
            .createHash('sha1')
            .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
            .digest('base64');
          const m = /^sec-websocket-accept:\s*(\S+)$/im.exec(head);
          if (!m || m[1] !== expect) {
            return fail(new Error('Sec-WebSocket-Accept 校验失败'));
          }
          handshakeDone = true;
          clearTimeout(timer);
          sock.removeListener('error', fail);
          sock.on('error', () => this.#handleClose());
          if (rest.length) this.#feed(rest);
          resolve();
          return;
        }
        this.#feed(chunk);
      });

      const req =
        `GET ${pathPart} HTTP/1.1\r\n` +
        `Host: ${host}:${port}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`;
      sock.write(req);
    });
  }

  #handleClose() {
    if (this.closed) return;
    this.closed = true;
    if (this.onClose) this.onClose();
  }

  #feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const frame = this.#parseFrame();
      if (!frame) return;
      const { fin, op, payload } = frame;
      if (op === 0x8) {           // close
        this.sendFrame(0x8, payload);
        this.socket.end();
        this.#handleClose();
        return;
      } else if (op === 0x9) {    // ping -> pong
        this.sendFrame(0xA, payload);
      } else if (op === 0xA) {    // pong
        // ignore
      } else if (op === 0x1 || op === 0x0) { // text / continuation
        if (op === 0x1) {
          this.fragments = [payload];
          this.fragmentOp = 0x1;
        } else if (this.fragmentOp) {
          this.fragments.push(payload);
        }
        if (fin && this.fragmentOp === 0x1) {
          const msg = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          this.fragmentOp = 0;
          if (this.onMessage) {
            try { this.onMessage(msg); } catch (e) { log('onMessage 异常:', e); }
          }
        }
      }
    }
  }

  #parseFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const op = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (buf.length < off + 2) return null;
      len = buf.readUInt16BE(off);
      off += 2;
    } else if (len === 127) {
      if (buf.length < off + 8) return null;
      len = Number(buf.readBigUInt64BE(off));
      off += 8;
    }
    let mask = null;
    if (masked) {
      if (buf.length < off + 4) return null;
      mask = buf.slice(off, off + 4);
      off += 4;
    }
    if (buf.length < off + len) return null;
    let payload = buf.slice(off, off + len);
    if (mask) {
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i & 3];
      payload = out;
    }
    this.buffer = buf.slice(off + len);
    return { fin, op, payload };
  }

  sendFrame(op, payload) {
    if (this.closed || !this.socket) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = 0x80 | len;
    } else if (len <= 0xffff) {
      header = Buffer.allocUnsafe(4);
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | op; // FIN + opcode
    const mask = crypto.randomBytes(4);
    const masked = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i++) masked[i] = payload[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  sendText(text) {
    this.sendFrame(0x1, Buffer.from(text, 'utf8'));
  }

  close() {
    try { this.sendFrame(0x8, Buffer.alloc(0)); } catch { /* ignore */ }
    try { this.socket?.destroy(); } catch { /* ignore */ }
    this.#handleClose();
  }
}

// ---------------------------------------------------------------------------
// 浏览器启动与 CDP 会话
// ---------------------------------------------------------------------------

const BROWSER_NAMES = [
  'google-chrome', 'google-chrome-stable', 'chromium',
  'chromium-browser', 'microsoft-edge', 'brave-browser',
];

const state = {
  child: null,
  port: 0,
  ws: null,
  sessionId: null,
  targetId: null,
  headless: false,
  /** 附着到外部 Chrome 时为 true（browser_close 不断开用户浏览器进程） */
  attached: false,
  /** @type {Map<string, number>} ref → backendDOMNodeId */
  axRefs: new Map(),
};

function resetState() {
  state.child = null;
  state.port = 0;
  state.ws = null;
  state.sessionId = null;
  state.targetId = null;
  state.headless = false;
  state.attached = false;
  state.axRefs = new Map();
}

function findBrowserBin() {
  if (process.env.VAS_BROWSER_BIN && fs.existsSync(process.env.VAS_BROWSER_BIN)) {
    return process.env.VAS_BROWSER_BIN;
  }
  for (const name of BROWSER_NAMES) {
    const r = spawnSync('which', [name], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split('\n')[0];
  }
  return null;
}

function defaultHeadless() {
  return !(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

function httpGetJson(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('HTTP 请求超时')));
  });
}

async function waitForDevToolsPort(userDataDir, child, timeoutMs = 10000) {
  const file = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`浏览器进程已退出，退出码 ${child.exitCode}`);
    }
    try {
      const txt = fs.readFileSync(file, 'utf8');
      const [portLine] = txt.split('\n');
      const port = Number(portLine);
      if (port > 0) return port;
    } catch { /* 文件尚未生成 */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('等待 DevToolsActivePort 超时（10s）');
}

// ---- CDP 命令通道 ----------------------------------------------------------

let cdpSeq = 0;
const cdpPending = new Map();   // id -> {resolve, reject, timer}
const cdpListeners = new Map(); // `${sessionId||'*'}:${method}` -> Set<fn>

function cdpKey(sessionId, method) {
  return `${sessionId || '*'}:${method}`;
}

function onCdpEvent(method, fn, sessionId) {
  const key = cdpKey(sessionId, method);
  if (!cdpListeners.has(key)) cdpListeners.set(key, new Set());
  cdpListeners.get(key).add(fn);
  return () => cdpListeners.get(key)?.delete(fn);
}

function emitCdpEvent(msg) {
  for (const key of [cdpKey(msg.sessionId, msg.method), cdpKey(undefined, msg.method)]) {
    const set = cdpListeners.get(key);
    if (set) for (const fn of [...set]) {
      try { fn(msg.params, msg.sessionId); } catch (e) { log('事件处理异常:', e); }
    }
  }
}

function cdpSend(method, params = {}, sessionId, timeoutMs = 30000) {
  if (!state.ws || state.ws.closed) return Promise.reject(new Error('CDP WebSocket 未连接'));
  const id = ++cdpSeq;
  const msg = { id, method, params };
  if (sessionId) msg.sessionId = sessionId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cdpPending.delete(id);
      reject(new Error(`CDP 命令超时（30s）: ${method}`));
    }, timeoutMs);
    cdpPending.set(id, { resolve, reject, timer });
    state.ws.sendText(JSON.stringify(msg));
  });
}

function handleCdpMessage(text) {
  let msg;
  try { msg = JSON.parse(text); } catch { return; }
  if (msg.id !== undefined && cdpPending.has(msg.id)) {
    const p = cdpPending.get(msg.id);
    cdpPending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(`${msg.error.message || 'CDP 错误'} (code ${msg.error.code})`));
    else p.resolve(msg.result);
  } else if (msg.method) {
    emitCdpEvent(msg);
  }
}

// ---- 启动 / 复用 -----------------------------------------------------------

async function launchBrowser({ headless } = {}) {
  const bin = findBrowserBin();
  if (!bin) {
    throw new Error('未找到 Chrome/Chromium/Edge/Brave 可执行文件，可设置 VAS_BROWSER_BIN 指定');
  }
  const useHeadless = headless === undefined ? defaultHeadless() : !!headless;
  const userDataDir = path.join(os.tmpdir(), 'vas-browser-profile');
  fs.mkdirSync(userDataDir, { recursive: true });

  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    ...(useHeadless ? ['--headless=new'] : []),
    'about:blank',
  ];
  log('启动浏览器:', bin, useHeadless ? '(headless)' : '');
  const child = spawn(bin, args, { stdio: 'ignore', detached: false });
  child.on('exit', (code) => {
    log('浏览器进程退出，code =', code);
    resetState();
  });
  process.once('exit', () => { try { child.kill('SIGKILL'); } catch { /* ignore */ } });

  const port = await waitForDevToolsPort(userDataDir, child);
  const version = await httpGetJson(`http://127.0.0.1:${port}/json/version`);
  const wsUrl = version.webSocketDebuggerUrl;
  if (!wsUrl) throw new Error('未获取到 webSocketDebuggerUrl');

  const ws = new WsClient(wsUrl);
  await ws.connect();
  ws.onMessage = handleCdpMessage;
  ws.onClose = () => {
    log('CDP WebSocket 已断开');
    resetState();
  };

  state.child = child;
  state.port = port;
  state.ws = ws;
  state.headless = useHeadless;

  // 找到第一个 page target，没有则创建
  const { targetInfos } = await cdpSend('Target.getTargets');
  let page = (targetInfos || []).find((t) => t.type === 'page');
  if (!page) {
    const { targetId } = await cdpSend('Target.createTarget', { url: 'about:blank' });
    page = { targetId };
  }
  state.targetId = page.targetId;
  const { sessionId } = await cdpSend('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  state.sessionId = sessionId;
  await cdpSend('Page.enable', {}, sessionId);
  await cdpSend('Runtime.enable', {}, sessionId);
  log('CDP 会话就绪, target =', state.targetId);
}

/**
 * 附着到已运行的 Chrome（远程调试端口 / CDP WebSocket URL），复用登录态。
 * @param {{ port?: number, cdpUrl?: string, targetUrl?: string }} opts
 */
async function attachBrowser(opts = {}) {
  let wsUrl = opts.cdpUrl || process.env.VAS_BROWSER_CDP_URL || '';
  let port = Number(opts.port) || Number(process.env.VAS_BROWSER_DEBUG_PORT) || 0;

  if (!wsUrl) {
    if (!(port > 0)) {
      throw new Error(
        '需要 port 或 cdpUrl（也可设 VAS_BROWSER_DEBUG_PORT / VAS_BROWSER_CDP_URL）。' +
          '请先用 --remote-debugging-port=<port> 启动 Chrome。',
      );
    }
    const version = await httpGetJson(`http://127.0.0.1:${port}/json/version`);
    wsUrl = version.webSocketDebuggerUrl;
    if (!wsUrl) throw new Error(`无法从 127.0.0.1:${port} 获取 webSocketDebuggerUrl`);
  } else if (!(port > 0)) {
    try {
      const u = new URL(wsUrl);
      port = Number(u.port) || 0;
    } catch { /* ignore */ }
  }

  // 断开旧会话；若是我们自己启动的进程则杀掉
  if (state.ws || state.child) {
    await killBrowser();
  }

  log('附着 CDP:', wsUrl);
  const ws = new WsClient(wsUrl);
  await ws.connect();
  ws.onMessage = handleCdpMessage;
  ws.onClose = () => {
    log('CDP WebSocket 已断开（附着模式）');
    resetState();
  };

  state.child = null;
  state.port = port;
  state.ws = ws;
  state.headless = false;
  state.attached = true;

  const { targetInfos } = await cdpSend('Target.getTargets');
  let page = null;
  const want = opts.targetUrl ? String(opts.targetUrl) : '';
  const pages = (targetInfos || []).filter((t) => t.type === 'page');
  if (want) {
    page = pages.find((t) => (t.url || '').includes(want)) || null;
  }
  if (!page) page = pages[0] || null;
  if (!page) {
    const { targetId } = await cdpSend('Target.createTarget', { url: 'about:blank' });
    page = { targetId };
  }
  state.targetId = page.targetId;
  const { sessionId } = await cdpSend('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  state.sessionId = sessionId;
  await cdpSend('Page.enable', {}, sessionId);
  await cdpSend('Runtime.enable', {}, sessionId);
  log('已附着 CDP 会话, target =', state.targetId);
}

async function ensureBrowser(opts = {}) {
  if (state.ws && !state.ws.closed && state.sessionId) return;
  const envPort = Number(process.env.VAS_BROWSER_DEBUG_PORT) || 0;
  const envCdp = process.env.VAS_BROWSER_CDP_URL || '';
  if (envCdp || envPort > 0) {
    await attachBrowser({ port: envPort || undefined, cdpUrl: envCdp || undefined });
    return;
  }
  await launchBrowser(opts);
}

async function killBrowser() {
  try { state.ws?.close(); } catch { /* ignore */ }
  const child = state.child;
  const wasAttached = state.attached;
  resetState();
  // 附着模式不杀用户浏览器
  if (!wasAttached && child && child.exitCode === null) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

// ---- 页面辅助 --------------------------------------------------------------

async function jsEval(expression) {
  await ensureBrowser();
  const r = await cdpSend('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  }, state.sessionId);
  if (r.exceptionDetails) {
    const ex = r.exceptionDetails;
    const desc = ex.exception?.description || ex.text || 'JS 执行异常';
    return { ok: false, error: desc };
  }
  return { ok: true, value: r.result?.value };
}

async function pageInfo() {
  const t = await jsEval('document.title');
  const u = await jsEval('location.href');
  return { title: t.ok ? String(t.value ?? '') : '', url: u.ok ? String(u.value ?? '') : '' };
}

// ---------------------------------------------------------------------------
// 工具定义
// ---------------------------------------------------------------------------

const tools = [
  {
    name: 'browser_launch',
    description: '启动（或复用已启动的）浏览器实例；幂等。headless 参数与当前状态不一致时会先关闭再重启浏览器。返回当前页标题与 URL。后续浏览器工具在未启动时会自动以默认参数启动，一般无需显式调用。若需复用用户已登录 Chrome，请用 browser_connect。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '启动后要打开的 URL（可选）' },
        headless: { type: 'boolean', description: '是否无头模式；缺省按有无 DISPLAY 自动判断' },
      },
      required: [],
    },
  },
  {
    name: 'browser_connect',
    description:
      '附着到已运行的 Chrome（远程调试端口），复用 cookies/登录态。需目标以 --remote-debugging-port=<port> 启动。也可设环境变量 VAS_BROWSER_DEBUG_PORT 或 VAS_BROWSER_CDP_URL。browser_close 只断开 CDP，不退出用户浏览器。',
    inputSchema: {
      type: 'object',
      properties: {
        port: { type: 'number', description: '远程调试端口，如 9222' },
        cdpUrl: { type: 'string', description: '完整 webSocketDebuggerUrl（优先于 port）' },
        targetUrl: { type: 'string', description: '优先附着 URL 包含此子串的标签页' },
        url: { type: 'string', description: '附着后可选导航到此 URL' },
      },
      required: [],
    },
  },
  {
    name: 'browser_navigate',
    description: '将当前页导航到指定 URL，等待加载完成（最多 15 秒），返回 {url, title}。浏览器未启动时自动启动。',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: '目标 URL' } },
      required: ['url'],
    },
  },
  {
    name: 'browser_eval',
    description: '在当前页执行 JavaScript 表达式（支持 Promise），返回 JSON 序列化结果（截断 20000 字符）或异常信息。',
    inputSchema: {
      type: 'object',
      properties: { expression: { type: 'string', description: '要执行的 JS 表达式' } },
      required: ['expression'],
    },
  },
  {
    name: 'browser_snapshot',
    description:
      '获取当前页无障碍（a11y）树快照，为可交互节点分配短 ref（e1、e2…）。优先用 snapshot + browser_click(ref=…) 操作页面，避免猜测 CSS。返回 YAML 风格文本（默认最多 120 个节点）。',
    inputSchema: {
      type: 'object',
      properties: {
        interestingOnly: {
          type: 'boolean',
          description: '仅保留有名称或常见控件角色的节点（默认 true）',
        },
        maxNodes: { type: 'number', description: '最多输出节点数，默认 120' },
      },
      required: [],
    },
  },
  {
    name: 'browser_click',
    description:
      '点击页面元素。优先传 ref（来自 browser_snapshot）；也可传 CSS selector。找不到时报错。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'browser_snapshot 返回的短引用，如 e3' },
        selector: { type: 'string', description: 'CSS 选择器（无 ref 时使用）' },
      },
      required: [],
    },
  },  {
    name: 'browser_type',
    description: '向匹配选择器的输入框/文本域输入文本（触发 input/change 事件）；clear=true 时先清空。',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器' },
        text: { type: 'string', description: '要输入的文本' },
        clear: { type: 'boolean', description: '输入前是否清空原内容' },
      },
      required: ['selector', 'text'],
    },
  },
  {
    name: 'browser_press',
    description: '向当前聚焦元素派发键盘按键（如 "Enter"、"Escape"、"a"）；Enter 且元素在表单内时提交表单。',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string', description: 'KeyboardEvent.key 值' } },
      required: ['key'],
    },
  },
  {
    name: 'browser_text',
    description: '提取页面（或指定选择器元素）的可见文本 innerText，默认截断 8000 字符。',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器，缺省为整个 body' },
        maxChars: { type: 'number', description: '最大返回字符数，默认 8000' },
      },
      required: [],
    },
  },
  {
    name: 'browser_screenshot',
    description: '截取当前页面 PNG 截图，保存到指定路径（缺省为系统临时目录），返回文件路径与图片内容。',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: '截图保存路径（可选）' } },
      required: [],
    },
  },
  {
    name: 'browser_tabs',
    description: '列出所有页面标签页（id/url/title），并标注当前激活的标签。',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'browser_close',
    description:
      '断开 CDP 并清理会话。若由本 MCP 启动的浏览器则退出进程；若经 browser_connect 附着则不退出用户 Chrome。',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
];

const handlers = {
  async browser_launch(args) {
    const wantHeadless = args.headless === undefined ? undefined : !!args.headless;
    if (state.ws && !state.ws.closed && state.sessionId &&
        wantHeadless !== undefined && wantHeadless !== state.headless && !state.attached) {
      await killBrowser();
    }
    await ensureBrowser({ headless: wantHeadless });
    if (args.url) return handlers.browser_navigate({ url: args.url });
    const info = await pageInfo();
    const mode = state.attached ? 'attached' : `headless=${state.headless}`;
    return `浏览器已就绪 (${mode})\ntitle: ${info.title}\nurl: ${info.url}`;
  },

  async browser_connect(args) {
    await attachBrowser({
      port: args.port,
      cdpUrl: args.cdpUrl,
      targetUrl: args.targetUrl,
    });
    if (args.url) return handlers.browser_navigate({ url: args.url });
    const info = await pageInfo();
    return `已附着 Chrome (port=${state.port || 'ws'})\ntitle: ${info.title}\nurl: ${info.url}`;
  },

  async browser_navigate(args) {
    await ensureBrowser();
    let loaded = false;
    const off = onCdpEvent('Page.loadEventFired', () => { loaded = true; }, state.sessionId);
    try {
      await cdpSend('Page.navigate', { url: args.url }, state.sessionId);
      const deadline = Date.now() + 15000;
      while (!loaded && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      off();
    }
    const info = await pageInfo();
    const note = loaded ? '' : '\n（注意：等待 load 事件超时 15s，页面可能仍在加载）';
    return JSON.stringify({ url: info.url, title: info.title }) + note;
  },

  async browser_eval(args) {
    const r = await jsEval(args.expression);
    if (!r.ok) return { isError: true, text: `JS 执行异常: ${r.error}` };
    let out = JSON.stringify(r.value);
    if (out === undefined) out = 'undefined';
    if (out.length > 20000) out = out.slice(0, 20000) + '...（截断）';
    return out;
  },

  async browser_snapshot(args) {
    await ensureBrowser();
    const interestingOnly = args.interestingOnly !== false;
    const maxNodes = Number(args.maxNodes) > 0 ? Math.min(Math.floor(Number(args.maxNodes)), 400) : 120;
    try {
      await cdpSend('Accessibility.enable', {}, state.sessionId);
    } catch {
      // 部分浏览器已启用
    }
    let nodes;
    try {
      const r = await cdpSend('Accessibility.getFullAXTree', {}, state.sessionId);
      nodes = r.nodes || [];
    } catch (e) {
      return { isError: true, text: `无法获取无障碍树: ${e?.message || e}` };
    }

    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const INTERESTING = new Set([
      'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox',
      'listbox', 'option', 'menuitem', 'tab', 'switch', 'slider', 'heading',
      'img', 'image', 'text', 'StaticText', 'generic',
    ]);

    const lines = [];
    state.axRefs = new Map();
    let refSeq = 0;
    let emitted = 0;

    const walk = (nodeId, depth) => {
      if (emitted >= maxNodes) return;
      const n = byId.get(nodeId);
      if (!n) return;
      const role = n.role?.value || n.role || 'unknown';
      const name = (n.name?.value || n.name || '').toString().trim();
      const interesting =
        !interestingOnly ||
        name.length > 0 ||
        INTERESTING.has(String(role)) ||
        depth === 0;
      const kids = n.childIds || [];
      if (interesting) {
        const indent = '  '.repeat(Math.min(depth, 12));
        let ref = '';
        if (n.backendDOMNodeId && (name || INTERESTING.has(String(role)))) {
          refSeq += 1;
          ref = `e${refSeq}`;
          state.axRefs.set(ref, n.backendDOMNodeId);
        }
        const refPart = ref ? ` [ref=${ref}]` : '';
        const namePart = name ? ` ${JSON.stringify(name.slice(0, 80))}` : '';
        lines.push(`${indent}- ${role}${refPart}${namePart}`);
        emitted += 1;
      }
      for (const c of kids) walk(c, depth + (interesting ? 1 : 0));
    };

    const roots = nodes.filter((n) => !n.parentId);
    for (const r of roots.length ? roots : nodes.slice(0, 1)) walk(r.nodeId, 0);

    const info = await pageInfo();
    const header = `page: ${info.title || '(no title)'}\nurl: ${info.url}\nrefs: ${state.axRefs.size}\n`;
    return header + (lines.length ? lines.join('\n') : '(empty tree)');
  },

  async browser_click(args) {
    if (args.ref) {
      const backendNodeId = state.axRefs.get(String(args.ref));
      if (!backendNodeId) {
        return { isError: true, text: `未知 ref: ${args.ref}（请先调用 browser_snapshot）` };
      }
      try {
        const resolved = await cdpSend(
          'DOM.resolveNode',
          { backendNodeId },
          state.sessionId,
        );
        const objectId = resolved?.object?.objectId;
        if (!objectId) return { isError: true, text: `无法解析 ref ${args.ref} 对应节点` };
        await cdpSend(
          'Runtime.callFunctionOn',
          {
            objectId,
            functionDeclaration: `function() {
              this.scrollIntoView({ block: 'center', inline: 'center' });
              if (typeof this.click === 'function') this.click();
              else this.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
              return { ok: true, tag: this.tagName || '', text: (this.innerText || this.value || '').slice(0, 80) };
            }`,
            returnByValue: true,
          },
          state.sessionId,
        );
        return `已点击 ref=${args.ref}`;
      } catch (e) {
        return { isError: true, text: `按 ref 点击失败: ${e?.message || e}` };
      }
    }
    if (!args.selector) {
      return { isError: true, text: '需要提供 ref（来自 browser_snapshot）或 selector' };
    }
    const sel = JSON.stringify(args.selector);
    const expr = `(() => {
      const el = document.querySelector(${sel});
      if (!el) return { __err: '元素未找到: ' + ${sel} };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return { ok: true, tag: el.tagName, text: (el.innerText || el.value || '').slice(0, 80) };
    })()`;
    const r = await jsEval(expr);
    if (!r.ok) return { isError: true, text: `JS 执行异常: ${r.error}` };
    if (r.value && r.value.__err) return { isError: true, text: r.value.__err };
    return `已点击 <${r.value?.tag || '?'}> ${r.value?.text || ''}`.trim();
  },

  async browser_type(args) {
    const sel = JSON.stringify(args.selector);
    const text = JSON.stringify(args.text);
    const expr = `(() => {
      const el = document.querySelector(${sel});
      if (!el) return { __err: '元素未找到: ' + ${sel} };
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
        : el instanceof HTMLInputElement ? HTMLInputElement.prototype : null;
      if (${args.clear ? 'true' : 'false'} && proto) {
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, '');
      }
      if (proto) {
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, el.value + ${text});
      } else if (el.isContentEditable) {
        if (${args.clear ? 'true' : 'false'}) el.textContent = '';
        el.textContent += ${text};
      } else {
        return { __err: '目标元素不是 input/textarea/contentEditable: ' + ${sel} };
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true };
    })()`;
    const r = await jsEval(expr);
    if (!r.ok) return { isError: true, text: `JS 执行异常: ${r.error}` };
    if (r.value && r.value.__err) return { isError: true, text: r.value.__err };
    return `已输入 ${args.text.length} 个字符`;
  },

  async browser_press(args) {
    const key = JSON.stringify(args.key);
    const expr = `(() => {
      const el = document.activeElement;
      if (!el || el === document.body && !document.hasFocus()) return { __err: '当前无聚焦元素' };
      const opts = { key: ${key}, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent('keydown', opts));
      el.dispatchEvent(new KeyboardEvent('keyup', opts));
      if (${key} === 'Enter') {
        const f = el.form || el.closest('form');
        if (f && f.requestSubmit) f.requestSubmit();
      }
      return { ok: true, target: el.tagName + (el.id ? '#' + el.id : '') };
    })()`;
    const r = await jsEval(expr);
    if (!r.ok) return { isError: true, text: `JS 执行异常: ${r.error}` };
    if (r.value && r.value.__err) return { isError: true, text: r.value.__err };
    return `已按键 ${args.key}（目标 ${r.value?.target || '?'}）`;
  },

  async browser_text(args) {
    const max = Number(args.maxChars) > 0 ? Math.floor(Number(args.maxChars)) : 8000;
    const sel = args.selector ? JSON.stringify(args.selector) : 'null';
    const expr = `(() => {
      const root = ${sel} ? document.querySelector(${sel}) : document.body;
      if (!root) return { __err: '元素未找到: ' + ${sel} };
      let t = root.innerText || '';
      if (t.length > ${max}) t = t.slice(0, ${max}) + '\\n...（截断，共 ' + t.length + ' 字符）';
      return t;
    })()`;
    const r = await jsEval(expr);
    if (!r.ok) return { isError: true, text: `JS 执行异常: ${r.error}` };
    if (typeof r.value === 'object' && r.value?.__err) return { isError: true, text: r.value.__err };
    return String(r.value ?? '');
  },

  async browser_screenshot(args) {
    await ensureBrowser();
    const r = await cdpSend('Page.captureScreenshot', { format: 'png' }, state.sessionId);
    const b64 = r.data;
    const file = args.path
      || path.join(os.tmpdir(), 'vas-browser-shots', `shot-${Date.now()}.png`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(b64, 'base64'));
    return {
      text: `截图已保存: ${file}`,
      image: { data: b64, mimeType: 'image/png' },
    };
  },

  async browser_tabs() {
    await ensureBrowser();
    const { targetInfos } = await cdpSend('Target.getTargets');
    const pages = (targetInfos || []).filter((t) => t.type === 'page');
    const lines = pages.map((t) =>
      `${t.targetId === state.targetId ? '* ' : '  '}${t.targetId}  ${t.url}  ${t.title || ''}`);
    return `标签页（* 为当前激活）:\n${lines.join('\n') || '（无）'}`;
  },

  async browser_close() {
    const wasAttached = state.attached;
    await killBrowser();
    return wasAttached ? '已断开 CDP（用户 Chrome 仍在运行）' : '浏览器已关闭';
  },
};

// ---------------------------------------------------------------------------
// MCP stdio 服务器（NDJSON / JSON-RPC 2.0）
// ---------------------------------------------------------------------------

const SERVER_NAME = 'vas-browser';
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
      const name = params?.name;
      const handler = handlers[name];
      if (!handler) {
        okResult(id, {
          content: [{ type: 'text', text: `未知工具: ${name}` }],
          isError: true,
        });
        return;
      }
      try {
        const out = await handler(params?.arguments || {});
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
