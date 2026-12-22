import fs from "node:fs";
import path from "node:path";
import { traceSync } from "./perf-trace";
import { assertInsideCwd } from "./kernels/acp/fs-guard";
import { PLAN_EXCERPT_MAX } from "../shared/turn-phase";
import type { CheckpointPlan, CheckpointToolStep, CheckpointTurnInfo } from "../shared/ipc";

/**
 * 跨内核文件检查点（写前快照 copy-on-write）。
 *
 * checkpoint(K) 语义 =「第 K 回合开始前」被触碰文件的状态。turnNo 由渲染端
 * 按 user 消息序数（1 基）经 sessionPrompt 传入，保证与转写截断对齐。
 *
 * 快照素材：ACP `fs/write_text_file` 的写前内容（内核经壳写文件的唯一路径）。
 * 诚实边界：内核自写文件（pi 路径、或绕过 fs/write 直接落盘的 ACP 内核）不经
 * 壳，拿不到写前内容——这类文件不进快照，回滚时提示无法恢复。
 *
 * 约束：单文件 ≤2MB、单回合 ≤200 文件、每会话保留最近 50 回合、
 * 会话快照总量 ≤200MB（超限从最旧回合起淘汰）。
 * 存储：<cwd>/.vca/checkpoints/<sessionId>/<turnNo>/<relPath> + manifest.json。
 */

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_FILES_PER_TURN = 200;
export const MAX_TURNS = 50;
/** 期 2：单回合最多记录的工具步数 / 单步写集上限（防御性，正常回合远低于此）。 */
export const MAX_STEPS_PER_TURN = 100;
export const MAX_FILES_PER_STEP = 200;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

export type CheckpointFileKind = "snapshot" | "created" | "touched";

/** 写文件时携带的工具步身份（拿不到 id 时不记 step，退回回合级写集）。 */
export interface CheckpointStepRef {
  id?: string;
  name?: string;
  kind?: string;
}

export interface CheckpointManifest {
  version: 1;
  turns: {
    turnNo: number;
    ts: number;
    /** relPath → 记录类别 */
    files: Record<string, CheckpointFileKind>;
    /** 本回合快照文件字节合计（增量记账，免目录遍历） */
    bytes?: number;
    /** 回合离开思考阶段时定稿的计划摘录（回滚时可一并退回） */
    plan?: CheckpointPlan;
    /** 期 2：工具步写集（id → 首次触碰的文件） */
    steps?: CheckpointToolStep[];
  }[];
}



// CheckpointPlan / CheckpointTurnInfo 定义在 shared/ipc.ts（渲染端也要读），此处复用不重复定义
export type { CheckpointPlan, CheckpointTurnInfo };

export interface RewindResult {
  restored: string[];
  deleted: string[];
  /** 不经壳写入、无法恢复内容的文件 */
  unrestorable: string[];
  /**
   * 随本次回滚一并丢弃的计划（UI 据此告知用户）。
   * 带内容而非只有回合号 —— 用户需要看到「退回了哪份判断」，
   * 只有一个数字等于让用户事后去翻历史猜。
   */
  plansDropped: RewoundPlan[];
}

/** 被回滚丢弃的一份计划。 */
export interface RewoundPlan {
  turnNo: number;
  /** 计划摘录（可能因长度上限被截断，见 PLAN_EXCERPT_MAX） */
  excerpt: string;
  /** 原始思考字符数；大于 excerpt.length 即表示被截断过 */
  chars: number;
}

interface SessionRecord {
  cwd: string;
  manifest: CheckpointManifest;
  /** 当前（最近 beginTurn 的）回合号；0 = 尚未开始 */
  currentTurn: number;
  /**
   * 回合起始的文件状态基线（后续：确定性回滚）。
   * 仅内存：进程重启后丢失 → 校验式快照退化为 touched（诚实降级，不谎称可恢复）。
   */
  baseline?: TurnBaseline;
}

/** 回合起始时工作区的文件状态基线：rel → (mtimeMs, size)。 */
interface TurnBaseline {
  turnNo: number;
  /** rel → `${mtimeMs}:${size}`；null 表示基线不可用（扫描超限/失败） */
  stats: Map<string, string> | null;
}

const records = new Map<string, SessionRecord>();

function sessionDir(sessionId: string, cwd: string): string {
  return path.join(cwd, ".vca", "checkpoints", sessionId);
}

function turnDir(sessionId: string, cwd: string, turnNo: number): string {
  return path.join(sessionDir(sessionId, cwd), String(turnNo));
}

function manifestPath(sessionId: string, cwd: string): string {
  return path.join(sessionDir(sessionId, cwd), "manifest.json");
}

function loadRecord(sessionId: string, cwd: string): SessionRecord {
  const existing = records.get(sessionId);
  if (existing && existing.cwd === cwd) return existing;
  let manifest: CheckpointManifest = { version: 1, turns: [] };
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath(sessionId, cwd), "utf8")) as CheckpointManifest;
    if (manifest.version !== 1 || !Array.isArray(manifest.turns)) {
      manifest = { version: 1, turns: [] };
    }
  } catch {
    // 无 manifest（首回合）或损坏：从空清单开始
  }
  const record: SessionRecord = { cwd, manifest, currentTurn: 0 };
  records.set(sessionId, record);
  return record;
}

function persist(record: SessionRecord, sessionId: string): void {
  try {
    const dir = sessionDir(sessionId, record.cwd);
    fs.mkdirSync(dir, { recursive: true });
    const file = manifestPath(sessionId, record.cwd);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record.manifest));
    fs.renameSync(tmp, file);
  } catch {
    // 簿记失败不阻断会话；下次 noteWrite 会重试持久化
  }
}

// manifest 落盘防抖：record 在内存中就地更新，250ms 尾沿合并落盘——
// 高频写回合不再每个文件都全量重写 manifest（快照本体仍即时拷贝，不受影响）。
// 代价：崩溃前 250ms 内的登记可能丢失（回滚少认一两个文件），簿记历来 fail-open。
const PERSIST_DEBOUNCE_MS = 250;
const pendingPersist = new Map<string, NodeJS.Timeout>();

function schedulePersist(sessionId: string): void {
  const existing = pendingPersist.get(sessionId);
  if (existing) clearTimeout(existing);
  const t = setTimeout(() => {
    pendingPersist.delete(sessionId);
    const record = records.get(sessionId);
    if (record) persist(record, sessionId);
  }, PERSIST_DEBOUNCE_MS);
  t.unref?.();
  pendingPersist.set(sessionId, t);
}

/** 立即落盘（回滚/会话结束等需要清单与磁盘一致时调用）。 */
function flushPersist(sessionId: string): void {
  const t = pendingPersist.get(sessionId);
  if (t) {
    clearTimeout(t);
    pendingPersist.delete(sessionId);
  }
  const record = records.get(sessionId);
  if (record) persist(record, sessionId);
}

function dirSize(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else {
      try {
        total += fs.statSync(p).size;
      } catch {
        // 文件被并发删除：忽略
      }
    }
  }
  return total;
}

/** manifest 增量字节合计（缺失 bytes 的旧回合按 0 计，由 ensureBytes 校准）。 */
function manifestBytes(record: SessionRecord, sessionId: string): number {
  let total = 0;
  let missing = false;
  for (const t of record.manifest.turns) {
    if (typeof t.bytes === "number") total += t.bytes;
    else missing = true;
  }
  if (missing) {
    // 旧 manifest 无记账：一次性全量校准（仅在加载后首次触发，之后增量维护）
    const actual = dirSize(sessionDir(sessionId, record.cwd));
    const perFile = record.manifest.turns.length > 0 ? actual / record.manifest.turns.length : 0;
    for (const t of record.manifest.turns) {
      if (typeof t.bytes !== "number") t.bytes = Math.round(perFile);
    }
    return actual;
  }
  return total;
}

/** 淘汰超限回合：>MAX_TURNS 丢最旧；总量 >MAX_TOTAL_BYTES 再从最旧起删（至少保留最新 1 个）。 */
function prune(record: SessionRecord, sessionId: string): void {
  let changed = false;
  while (record.manifest.turns.length > MAX_TURNS) {
    dropTurnDir(record, sessionId, record.manifest.turns[0].turnNo);
    record.manifest.turns.shift();
    changed = true;
  }
  if (record.manifest.turns.length > 0) {
    // 增量记账（不再每次写文件都全目录 statSync）
    let total = manifestBytes(record, sessionId);
    while (total > MAX_TOTAL_BYTES && record.manifest.turns.length > 1) {
      const oldest = record.manifest.turns[0];
      dropTurnDir(record, sessionId, oldest.turnNo);
      record.manifest.turns.shift();
      total -= oldest.bytes ?? 0;
      changed = true;
    }
  }
  if (changed) schedulePersist(sessionId);
}

function dropTurnDir(record: SessionRecord, sessionId: string, turnNo: number): void {
  try {
    fs.rmSync(turnDir(sessionId, record.cwd, turnNo), { recursive: true, force: true });
  } catch {
    // 目录已不存在/被占用：忽略
  }
}

/**
 * 扫描工作区建立回合起始基线（后续）。
 *
 * 只记 (mtimeMs, size)，不拷内容 —— 目的是**判定**「工具事件到达时文件是否还没被改」，
 * 从而决定能否安全取写前快照。真正的拷贝推迟到确知未改时才做。
 *
 * 成本控制：跳过重目录（node_modules/.git/dist…）、文件数封顶；超限即置 null
 * 表示基线不可用，后续一律诚实降级为 touched。
 */
const BASELINE_SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", ".next", ".nuxt",
  "target", "vendor", "__pycache__", ".venv", "venv", ".cache", "coverage",
]);
/** 基线文件数上限：超过则本回合放弃基线（诚实降级，不硬撑）。 */
const MAX_BASELINE_FILES = 20_000;
/** 基线扫描的墙钟上限（ms）：超时即放弃基线，避免拖累回合启动。 */
const BASELINE_TIME_BUDGET_MS = 300;

function buildBaseline(cwd: string, turnNo: number): TurnBaseline {
  const stats = new Map<string, string>();
  const deadline = Date.now() + BASELINE_TIME_BUDGET_MS;
  let overflow = false;
  const root = path.resolve(cwd);
  const walk = (dir: string): void => {
    if (overflow || Date.now() > deadline) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // 不可读目录跳过（权限/竞态）
    }
    for (const e of entries) {
      if (overflow || Date.now() > deadline) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        // .vca 是壳自己的检查点目录，跳过（否则快照目录会被反复登记）
        if (BASELINE_SKIP_DIRS.has(e.name) || e.name === ".vca") continue;
        walk(full);
        continue;
      }
      if (!e.isFile()) continue;
      if (stats.size >= MAX_BASELINE_FILES) {
        overflow = true;
        return;
      }
      try {
        const st = fs.statSync(full);
        if (st.size > MAX_FILE_BYTES) continue; // 超大文件本就不可快照，无需进基线
        const rel = path.relative(root, full);
        if (rel && !rel.startsWith("..")) stats.set(rel, `${st.mtimeMs}:${st.size}`);
      } catch {
        // 文件可能刚被删/改名：跳过
      }
    }
  };
  try {
    walk(root);
  } catch {
    overflow = true;
  }
  return { turnNo, stats: overflow ? null : stats };
}

/**
 * 取（或创建）本回合的 manifest 记录。noteWrite / noteToolTouched / notePlan 共用，
 * 避免三处重复「push + sort」逻辑走样。
 */
function ensureTurn(
  record: SessionRecord,
  turnNo: number,
): CheckpointManifest["turns"][number] {
  const existing = record.manifest.turns.find((t) => t.turnNo === turnNo);
  if (existing) return existing;
  const turn: CheckpointManifest["turns"][number] = {
    turnNo,
    ts: Date.now(),
    files: {} as Record<string, CheckpointFileKind>,
  };
  record.manifest.turns.push(turn);
  record.manifest.turns.sort((a, b) => a.turnNo - b.turnNo);
  return turn;
}

/**
 * 把一次文件触碰挂到工具步上（期 2）。
 * 只做簿记：拿不到 toolCallId 时静默跳过（回合级 files 已记录，不丢信息）。
 */
function attachStep(
  turn: CheckpointManifest["turns"][number],
  step: CheckpointStepRef | undefined,
  rel: string,
  kind: CheckpointFileKind,
): void {
  const id = typeof step?.id === "string" ? step.id.trim() : "";
  if (!id) return;
  const steps = (turn.steps ??= []);
  let entry = steps.find((s) => s.id === id);
  if (!entry) {
    if (steps.length >= MAX_STEPS_PER_TURN) return;
    entry = {
      id: id.slice(0, 200),
      ...(step?.name ? { name: step.name.slice(0, 160) } : {}),
      ...(step?.kind ? { kind: step.kind.slice(0, 40) } : {}),
      ts: Date.now(),
      files: [],
    };
    steps.push(entry);
  }
  if (entry.files.length >= MAX_FILES_PER_STEP) return;
  if (entry.files.some((f) => f.path === rel)) return;
  entry.files.push({ path: rel, kind });
}

/** 渲染端在发送 prompt 前声明回合号（= user 消息序数，1 基）。 */
export function beginTurn(sessionId: string, cwd: string, turnNo: number): void {
  if (!SAFE_SESSION_ID.test(sessionId) || !Number.isInteger(turnNo) || turnNo < 1) return;
  const record = loadRecord(sessionId, cwd);
  record.currentTurn = Math.max(record.currentTurn, turnNo);
  // 基线只在「真正开新回合」时重建；同一回合重复调用不重复扫盘
  if (record.baseline?.turnNo !== record.currentTurn) {
    record.baseline = buildBaseline(cwd, record.currentTurn);
  }
  prune(record, sessionId);
}

/**
 * 写前登记：回合内首次触碰某文件时调用。fail-open——簿记异常一律不阻断写入。
 * - 文件存在且 ≤2MB → 拷贝快照（kind=snapshot，可恢复）
 * - 文件不存在 → 记 created（回滚时删除）
 * - 超大 / 超单回合文件数上限 / 越界 → 记 touched（仅记录，不可恢复）
 */
export function noteWrite(
  sessionId: string,
  cwd: string,
  file: string,
  step?: CheckpointStepRef,
): string | null {
  // noteWrite 内含 ≤2MB copyFileSync，回合中在主进程执行——打点收集 Rust 决策数据
  return traceSync("checkpoints.noteWrite", () => {
  let resolved: string | null = null;
  try {
    if (!SAFE_SESSION_ID.test(sessionId)) return null;
    const record = loadRecord(sessionId, cwd);
    const turnNo = record.currentTurn;
    if (turnNo < 1) return null; // 会话外的迟到写（无回合上下文）：不快照
    // 越界/非法路径直接放弃登记（写本身也会被 fs-guard 拒绝）
    const target = assertInsideCwd(cwd, file);
    resolved = target; // 已校验：回传给调用方复用，省去 writeWithinCwd 的二次校验
    const rel = path.relative(path.resolve(cwd), target);
    const turn = ensureTurn(record, turnNo);

    const known = turn.files[rel];
    if (known !== undefined) {
      // 本回合已登记过：保留首次（写前）状态，但把后续工具步也挂上（同一文件可被多步触碰）
      attachStep(turn, step, rel, known);
      schedulePersist(sessionId);
      return resolved;
    }

    if (Object.keys(turn.files).length >= MAX_FILES_PER_TURN) {
      turn.files[rel] = "touched";
      attachStep(turn, step, rel, "touched");
      schedulePersist(sessionId);
      return resolved;
    }

    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(target);
    } catch {
      st = null;
    }
    let kind: CheckpointFileKind;
    if (st === null) {
      kind = "created";
    } else if (!st.isFile() || st.size > MAX_FILE_BYTES) {
      kind = "touched";
    } else {
      const dest = path.join(turnDir(sessionId, cwd, turnNo), rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(target, dest);
      kind = "snapshot";
      turn.bytes = (turn.bytes ?? 0) + st.size; // 增量记账
    }
    turn.files[rel] = kind;
    attachStep(turn, step, rel, kind);
    schedulePersist(sessionId);
    // 登记新回合后再淘汰（beginTurn 的淘汰在登记前，二者叠加保证不超限）
    prune(record, sessionId);
    return resolved;
  } catch {
    // fail-open：快照失败不影响内核写入；路径已校验过则仍回传复用
    return resolved;
  }
  });
}

/**
 * 登记「已知被内核改写、但拿不到写前内容」的文件。
 *
 * 用于不经壳写通道的内核（pi / claude / codex 等）：壳只能从工具事件里得知
 * 「某个文件将被改写」，但事件与实际落盘之间**没有跨进程屏障**，此刻取到的内容
 * 很可能已经是改写后的新内容。
 *
 * 此时刻意**不做快照**，只登记为 `touched`（回滚时进 unrestorable）：
 * - 若抢在落盘前拷到了旧内容，恢复是锦上添花；
 * - 若晚于落盘，恢复的将是**新内容** —— 回滚「看起来成功」却没真的退回，
 *   比明说「这个文件恢复不了」危险得多。
 *
 * 宁可诚实报不可恢复，也不要给出无法兑现的回滚承诺。确定性可回滚需要内核侧
 * 写通道配合（ACP 的 fs/write_text_file）或回合起始基线，属架构级改动。
 */
export function noteVerifiedToolWrite(
  sessionId: string,
  cwd: string,
  file: string,
  step?: CheckpointStepRef,
): void {
  if (!SAFE_SESSION_ID.test(sessionId)) return;
  try {
    const record = loadRecord(sessionId, cwd);
    const turnNo = record.currentTurn;
    if (turnNo < 1) return;
    const base = record.baseline?.turnNo === turnNo ? record.baseline.stats : null;
    if (!base) {
      // 无基线（未扫描/超限/重启后丢失）：无法判定时序 → 诚实降级
      noteToolTouched(sessionId, cwd, file, step);
      return;
    }
    const target = assertInsideCwd(cwd, file);
    const rel = path.relative(path.resolve(cwd), target);
    if (!rel || rel.startsWith("..")) return;

    let current: string | null = null;
    try {
      const st = fs.statSync(target);
      current = `${st.mtimeMs}:${st.size}`;
    } catch {
      current = null; // 文件不存在
    }
    const before = base.get(rel) ?? null;

    if (current !== before) {
      // 已经和回合起始时不一样 → 可能已被改写，此刻拷贝只会拷到新内容。
      // 谎称可恢复比明说恢复不了危险得多，降级为 touched。
      noteToolTouched(sessionId, cwd, file, step);
      return;
    }
    // 与回合起始完全一致 → 证明内核尚未落盘，此刻快照拿到的是**写前内容**，
    // 可给出与 ACP 通道同等的确定性恢复（Claude Code 的逐次拦截等价物）。
    noteWrite(sessionId, cwd, file, step);
  } catch {
    // fail-open
    noteToolTouched(sessionId, cwd, file, step);
  }
}

export function noteToolTouched(
  sessionId: string,
  cwd: string,
  file: string,
  step?: CheckpointStepRef,
): void {
  if (!SAFE_SESSION_ID.test(sessionId)) return;
  try {
    const record = loadRecord(sessionId, cwd);
    const turnNo = record.currentTurn;
    if (turnNo < 1) return; // 无回合上下文（如 queue 模式的迟到事件）：不硬造回合
    const target = assertInsideCwd(cwd, file); // 越界路径直接放弃登记
    const rel = path.relative(path.resolve(cwd), target);
    if (!rel || rel.startsWith("..")) return;
    const turn = ensureTurn(record, turnNo);
    // 同一回合已登记过（多半是 fs 通道拿到了写前快照）：保留首次状态，但补挂工具步
    if (turn.files[rel] !== undefined) {
      attachStep(turn, step, rel, turn.files[rel]);
      schedulePersist(sessionId);
      return;
    }
    if (Object.keys(turn.files).length >= MAX_FILES_PER_TURN) return;
    turn.files[rel] = "touched";
    attachStep(turn, step, rel, "touched");
    schedulePersist(sessionId);
    prune(record, sessionId);
  } catch {
    // fail-open：簿记异常不影响内核运行
  }
}

/**
 * 登记回合的计划摘录：回合离开思考阶段、动手在即时调用。
 *
 * 幂等：同一回合重复调用只保留第一次定稿（重试不应覆盖已生效的计划）。
 * fail-open：簿记异常不阻断回合。回合号取自最近一次 beginTurn。
 */
export function notePlan(sessionId: string, cwd: string, excerpt: string): void {
  const text = excerpt.trim();
  if (!text) return;
  if (!SAFE_SESSION_ID.test(sessionId)) return;
  try {
    const record = loadRecord(sessionId, cwd);
    const turnNo = record.currentTurn;
    if (turnNo < 1) return;
    const turn = ensureTurn(record, turnNo);
    if (turn.plan) return; // 已定稿：重试不覆盖
    turn.plan = { excerpt: text.slice(0, PLAN_EXCERPT_MAX), chars: text.length, ts: Date.now() };
    schedulePersist(sessionId);
  } catch {
    // 计划留档失败不影响回合：文件回滚仍是可用的安全网
  }
}

/** 列出会话可回滚的回合（有快照记录的回合；无写入的回合不出现）。 */
export function listCheckpoints(sessionId: string, cwd: string): CheckpointTurnInfo[] {
  if (!SAFE_SESSION_ID.test(sessionId)) return [];
  const record = loadRecord(sessionId, cwd);
  return record.manifest.turns.map((t) => ({
    turnNo: t.turnNo,
    ts: t.ts,
    files: Object.entries(t.files).map(([path, kind]) => ({ path, kind })),
    ...(t.plan ? { plan: t.plan } : {}),
    ...(t.steps && t.steps.length > 0 ? { steps: t.steps } : {}),
  }));
}

/**
 * 回滚到第 turnNo 回合开始前：恢复所有 turn ≥ turnNo 的快照文件、删除该范围
 * 内新建的文件；touched 文件无法恢复（返回在 unrestorable）。回滚后丢弃这些
 * 回合的检查点（不可二次回滚到更晚的状态）。
 */
export function rewind(sessionId: string, cwd: string, turnNo: number): RewindResult {
  if (!SAFE_SESSION_ID.test(sessionId)) throw new Error("无效的会话 id");
  if (!Number.isInteger(turnNo) || turnNo < 1) throw new Error("无效的回合号");
  const record = loadRecord(sessionId, cwd);
  const affected = record.manifest.turns.filter((t) => t.turnNo >= turnNo);
  if (affected.length === 0) throw new Error(`回合 ${turnNo} 没有可回滚的检查点`);

  const result: RewindResult = { restored: [], deleted: [], unrestorable: [], plansDropped: [] };
  for (const t of affected) {
    if (!t.plan) continue;
    result.plansDropped.push({ turnNo: t.turnNo, excerpt: t.plan.excerpt, chars: t.plan.chars });
  }
  // 按 turnNo 升序：每个文件以其首次出现（最早的 turn ≥ turnNo）的记录为准
  const planned = new Map<string, { kind: CheckpointFileKind; turnNo: number }>();
  for (const t of affected) {
    for (const [rel, kind] of Object.entries(t.files)) {
      if (!planned.has(rel)) planned.set(rel, { kind, turnNo: t.turnNo });
    }
  }
  for (const [rel, plan] of planned) {
    const target = path.join(path.resolve(cwd), rel);
    if (plan.kind === "snapshot") {
      const src = path.join(turnDir(sessionId, cwd, plan.turnNo), rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(src, target);
      result.restored.push(rel);
    } else if (plan.kind === "created") {
      try {
        fs.rmSync(target, { force: true });
        result.deleted.push(rel);
      } catch {
        result.unrestorable.push(rel);
      }
    } else {
      result.unrestorable.push(rel);
    }
  }

  for (const t of affected) dropTurnDir(record, sessionId, t.turnNo);
  record.manifest.turns = record.manifest.turns.filter((t) => t.turnNo < turnNo);
  record.currentTurn = record.manifest.turns.at(-1)?.turnNo ?? 0;
  flushPersist(sessionId); // 破坏性操作后清单必须立即与磁盘一致（不吃 250ms 防抖窗口）
  return result;
}

/** 测试用：清空内存登记（不动磁盘）。 */
export function resetForTest(): void {
  records.clear();
}
