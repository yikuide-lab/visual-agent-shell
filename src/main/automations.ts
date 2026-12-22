import fs from "node:fs";
import path from "node:path";
import { WORKFLOW_NAME_RE, type WorkflowScope } from "../shared/workflow-scope";

/**
 * 自动化中心：定时执行工作流/提示词。
 * 支持本地时区计划、跨重启持久化、启用/停用、立即运行，
 * 并显示运行状态和历史。
 *
 * 计划用结构化形态（interval/daily/weekly）而非 cron 字符串：免解析歧义，
 * nextRun 计算是纯函数可直测；UI 用自然语言展示。执行体由调用方注入
 * （index.ts 用 workflow 内核建会话并 startWorkflow），本模块只管
 * 计划、持久化与历史。
 *
 * 持久化：userData/automations.json（tmp+rename 原子写，同 session-archive 模式）。
 */

// ---------- 数据模型 ----------

export type AutomationSchedule =
  | { kind: "interval"; minutes: number }
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: number; hour: number; minute: number }
  /** 仅手动运行（时间大师预定义任务）：tick 永不自动触发 */
  | { kind: "manual" };

export interface AutomationRule {
  id: string;
  name: string;
  /** 目标项目（工作流从 <cwd>/.vca/workflows 解析） */
  cwd: string;
  /**
   * 工作流名（与 prompt 二选一）。作用域由 workflowScope 决定：
   * - project（默认，存量规则无此字段即 project）：<cwd>/.vca/workflows/<name>.yaml
   * - global：userData/workflow-global/<name>.yaml，**运行时仍绑 rule.cwd**
   *   （全局工作流不带自己的 cwd，产物/记忆落在 rule.cwd，与手动运行同构）
   */
  workflowName?: string;
  /**
   * workflowName 的作用域。缺省=project，向后兼容存量规则。
   * global 引用不随项目删除而失效；project 引用在项目被删/改名时标记失效。
   */
  workflowScope?: WorkflowScope;
  /** 自由提示词（与 workflowName 二选一） */
  prompt?: string;
  schedule: AutomationSchedule;
  enabled: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: "ok" | "failed" | "running";
  lastSessionId?: string;
}

export interface AutomationRunRecord {
  id: string;
  ruleId: string;
  ruleName: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "ok" | "failed";
  sessionId?: string;
  error?: string;
}

interface AutomationStoreData {
  version: 1;
  rules: AutomationRule[];
  history: AutomationRunRecord[];
}

const HISTORY_CAP = 50;
// 文件名口径统一到 workflow-scope：允许点号，与 AWF 导入一致
const SAFE_WF_NAME = WORKFLOW_NAME_RE;

// ---------- 计划数学（纯函数） ----------

/** 下次触发时刻（ms）。interval 以 lastRunAt/createdAt 为基准；daily/weekly 取下一个未来时刻。 */
export function nextRunAt(rule: AutomationRule, now: Date): number {
  switch (rule.schedule.kind) {
    case "interval": {
      const base = rule.lastRunAt ?? rule.createdAt;
      const next = base + rule.schedule.minutes * 60_000;
      return next > now.getTime() ? next : now.getTime();
    }
    case "daily": {
      const d = new Date(now);
      d.setHours(rule.schedule.hour, rule.schedule.minute, 0, 0);
      if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    case "weekly": {
      const d = new Date(now);
      d.setHours(rule.schedule.hour, rule.schedule.minute, 0, 0);
      // 本周目标日（0=周日，与 Date.getDay 一致）
      const delta = (rule.schedule.weekday - d.getDay() + 7) % 7;
      if (delta > 0 || d.getTime() <= now.getTime()) d.setDate(d.getDate() + (delta === 0 ? 7 : delta));
      return d.getTime();
    }
    case "manual":
      return Number.POSITIVE_INFINITY;
  }
}

/** 计划的自然语言描述（UI 直显）。 */
export function describeSchedule(s: AutomationSchedule): string {
  switch (s.kind) {
    case "interval":
      return s.minutes % 60 === 0 && s.minutes >= 60
        ? `每 ${s.minutes / 60} 小时`
        : `每 ${s.minutes} 分钟`;
    case "daily":
      return `每天 ${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
    case "weekly":
      return `每周${"日一二三四五六"[s.weekday]} ${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`;
    case "manual":
      return "手动运行";
  }
}

// ---------- 校验 ----------

const clamp = (v: unknown, min: number, max: number, dflt: number): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : dflt;
  return Math.max(min, Math.min(max, n));
};

/** 渲染端提交的规则校验/裁剪；非法返回 null。 */
export function sanitizeRule(v: unknown): AutomationRule | null {
  if (typeof v !== "object" || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.name !== "string" || !r.name.trim() || r.name.length > 80) return null;
  if (typeof r.cwd !== "string" || !path.isAbsolute(r.cwd)) return null;
  const workflowName =
    typeof r.workflowName === "string" && SAFE_WF_NAME.test(r.workflowName) ? r.workflowName : undefined;
  // scope 缺省=project（存量兼容）；只接受已知值，非法值不静默当 global（fail-closed）
  const workflowScope: WorkflowScope =
    r.workflowScope === "global" ? "global" : "project";
  const prompt = typeof r.prompt === "string" && r.prompt.trim() ? r.prompt.slice(0, 4000) : undefined;
  if (!workflowName && !prompt) return null; // 两者至少其一
  let schedule: AutomationSchedule;
  const s = (r.schedule ?? {}) as Record<string, unknown>;
  if (s.kind === "interval") schedule = { kind: "interval", minutes: clamp(s.minutes, 1, 10080, 60) };
  else if (s.kind === "daily") schedule = { kind: "daily", hour: clamp(s.hour, 0, 23, 9), minute: clamp(s.minute, 0, 59, 0) };
  else if (s.kind === "weekly") schedule = { kind: "weekly", weekday: clamp(s.weekday, 0, 6, 1), hour: clamp(s.hour, 0, 23, 9), minute: clamp(s.minute, 0, 59, 0) };
  else if (s.kind === "manual") schedule = { kind: "manual" };
  else return null;
  return {
    id: typeof r.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(r.id) ? r.id : `auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: r.name.trim(),
    cwd: r.cwd,
    workflowName,
    // 仅在显式 global 时写入字段，避免存量 project 规则被无谓改写（减少无谓 diff）
    ...(workflowScope === "global" ? { workflowScope } : {}),
    prompt,
    schedule,
    enabled: r.enabled !== false,
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
    lastRunAt: typeof r.lastRunAt === "number" ? r.lastRunAt : undefined,
    lastStatus: r.lastStatus === "ok" || r.lastStatus === "failed" || r.lastStatus === "running" ? r.lastStatus : undefined,
    lastSessionId: typeof r.lastSessionId === "string" ? r.lastSessionId : undefined,
  };
}

// ---------- 持久化 ----------

function storePath(userData: string): string {
  return path.join(userData, "automations.json");
}

function loadStore(userData: string): AutomationStoreData {
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(userData), "utf8")) as AutomationStoreData;
    if (raw?.version === 1 && Array.isArray(raw.rules) && Array.isArray(raw.history)) return raw;
  } catch { /* 无文件/损坏：从空开始 */ }
  return { version: 1, rules: [], history: [] };
}

function saveStore(userData: string, data: AutomationStoreData): void {
  try {
    const file = storePath(userData);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  } catch { /* 持久化失败不阻断调度 */ }
}

/** 列出某个项目 .vca/workflows 下的工作流名（去 .yaml 后缀）。 */
export function listWorkflowsOf(cwd: string): string[] {
  const dir = path.join(cwd, ".vca", "workflows");
  try {
    if (!fs.statSync(dir).isDirectory()) return [];
    return fs
      .readdirSync(dir)
      .filter((n) => n.endsWith(".yaml"))
      .map((n) => n.replace(/\.yaml$/, ""))
      .filter((n) => SAFE_WF_NAME.test(n))
      .sort();
  } catch {
    return [];
  }
}

// ---------- 调度器 ----------

export interface AutomationSchedulerDeps {
  /** 执行一条规则（建会话 + 启动工作流/prompt）；返回会话 id */
  run: (rule: AutomationRule) => Promise<{ sessionId: string }>;
  /** 运行结束回填（由事件观察者调用） */
  onComplete?: (info: { ruleId: string; sessionId: string; status: "ok" | "failed"; error?: string }) => void;
  /** 全局通知（复用 appNotice 通道） */
  notify: (level: "info" | "warning", message: string) => void;
  now?: () => Date;
}

export interface AutomationScheduler {
  tick(): void;
  /** 立即执行（驾驶舱「立即运行」） */
  runNow(ruleId: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** 会话结束回填（index.ts 的事件观察者调用） */
  settle(sessionId: string, status: "ok" | "failed", error?: string): void;
  list(): { rules: AutomationRule[]; history: AutomationRunRecord[] };
  save(rule: AutomationRule): void;
  remove(ruleId: string): void;
  listWorkflows(cwd: string): string[];
  stop(): void;
}

export function createAutomationScheduler(
  userData: string,
  deps: AutomationSchedulerDeps,
): AutomationScheduler {
  const data = loadStore(userData);
  const inFlight = new Set<string>(); // 正在运行的 ruleId（防同规则并发）
  const runningBySession = new Map<string, string>(); // sessionId → ruleId
  const now = deps.now ?? ((): Date => new Date());

  const persist = (): void => saveStore(userData, data);

  const startRun = (rule: AutomationRule, reason: "scheduled" | "manual"): void => {
    if (inFlight.has(rule.id)) {
      if (reason === "manual") deps.notify("warning", `自动化「${rule.name}」已在运行中`);
      return;
    }
    inFlight.add(rule.id);
    rule.lastRunAt = now().getTime();
    rule.lastStatus = "running";
    const record: AutomationRunRecord = {
      id: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ruleId: rule.id,
      ruleName: rule.name,
      startedAt: rule.lastRunAt,
      status: "running",
    };
    data.history.push(record);
    if (data.history.length > HISTORY_CAP) data.history.splice(0, data.history.length - HISTORY_CAP);
    persist();
    void deps
      .run(rule)
      .then(({ sessionId }) => {
        record.sessionId = sessionId;
        rule.lastSessionId = sessionId;
        runningBySession.set(sessionId, rule.id);
        persist();
      })
      .catch((err: unknown) => {
        // 启动即失败：直接结算
        inFlight.delete(rule.id);
        rule.lastStatus = "failed";
        record.status = "failed";
        record.endedAt = now().getTime();
        record.error = String(err);
        persist();
        deps.notify("warning", `自动化「${rule.name}」启动失败：${String(err)}`);
      });
  };

  return {
    tick() {
      const t = now().getTime();
      for (const rule of data.rules) {
        if (!rule.enabled || inFlight.has(rule.id)) continue;
        if (t >= nextRunAt(rule, now())) startRun(rule, "scheduled");
      }
    },

    async runNow(ruleId) {
      const rule = data.rules.find((r) => r.id === ruleId);
      if (!rule) return { ok: false, error: "规则不存在" };
      if (inFlight.has(rule.id)) return { ok: false, error: "该规则正在运行中" };
      startRun(rule, "manual");
      return { ok: true };
    },

    settle(sessionId, status, error) {
      const ruleId = runningBySession.get(sessionId);
      if (!ruleId) return;
      runningBySession.delete(sessionId);
      const rule = data.rules.find((r) => r.id === ruleId);
      if (rule) {
        // 失败也计入节拍（lastRunAt 已在启动时更新，不立即重试）
        rule.lastStatus = status;
      }
      const record = [...data.history].reverse().find((h) => h.ruleId === ruleId && h.sessionId === sessionId);
      if (record) {
        record.status = status;
        record.endedAt = now().getTime();
        record.error = error;
      }
      inFlight.delete(ruleId);
      persist();
      const name = rule?.name ?? ruleId;
      deps.notify(
        status === "ok" ? "info" : "warning",
        status === "ok" ? `自动化「${name}」已完成` : `自动化「${name}」失败${error ? `：${error}` : ""}`,
      );
    },

    list() {
      return { rules: [...data.rules], history: [...data.history] };
    },

    save(rule) {
      const idx = data.rules.findIndex((r) => r.id === rule.id);
      if (idx >= 0) data.rules[idx] = rule;
      else data.rules.push(rule);
      persist();
    },

    remove(ruleId) {
      data.rules = data.rules.filter((r) => r.id !== ruleId);
      persist();
    },

    listWorkflows(cwd) {
      return listWorkflowsOf(cwd);
    },

    stop() {
      /* 定时器由调用方持有；此处预留清理 */ void userData;
    },
  };
}
