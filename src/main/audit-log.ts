import fs from "node:fs";

/**
 * 权限审计日志（本地，userData/audit-log.jsonl）。
 *
 * 记录每次权限请求与决议：谁（sessionId/kernel）、什么操作（title）、
 * 用户/内核的决定（optionId / 取消）。append-only jsonl，超限保留后半段。
 * 只增不删单条记录；文件用户可直接查看/删除。
 */

export type AuditKind =
  | "permission.requested"
  | "permission.resolved"
  | "plugin.installed"
  | "plugin.uninstalled"
  | "plugin.enabled"
  | "plugin.disabled";

export interface AuditEntry {
  ts: number;
  kind: AuditKind;
  /** 权限事件为会话 id；插件事件可用空串或 "settings" */
  sessionId: string;
  title: string;
  /** requested：可选项名；resolved：最终选择（null = 取消/拒绝）；插件：补充说明 */
  detail?: string;
}

const MAX_LINES = 2000;
const KEEP_LINES = 1000;

let logFile: string | null = null;

/** 初始化日志文件路径（主进程启动时调用一次；不初始化则审计静默停用）。 */
export function initAuditLog(file: string): void {
  logFile = file;
}

export function appendAudit(entry: AuditEntry): void {
  if (!logFile) return;
  try {
    fs.appendFileSync(logFile, JSON.stringify(entry) + "\n");
    rollIfOversized();
  } catch {
    // 审计失败不阻断会话事件流
  }
}

export function readRecentAudit(limit = 100): AuditEntry[] {
  if (!logFile) return [];
  try {
    const raw = fs.readFileSync(logFile, "utf8");
    const lines = raw.split("\n").filter(Boolean);
    const out: AuditEntry[] = [];
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
      try {
        out.push(JSON.parse(lines[i]) as AuditEntry);
      } catch {
        // 跳过损坏行（手改/半写）
      }
    }
    return out;
  } catch {
    return [];
  }
}

function rollIfOversized(): void {
  if (!logFile) return;
  try {
    const st = fs.statSync(logFile);
    if (st.size < 256 * 1024) return; // 小文件按行数滚动太频繁：先看大小
    const lines = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean);
    if (lines.length <= MAX_LINES) return;
    const kept = lines.slice(-KEEP_LINES);
    const tmp = `${logFile}.tmp`;
    fs.writeFileSync(tmp, kept.join("\n") + "\n");
    fs.renameSync(tmp, logFile);
  } catch {
    // 滚动失败：下次再试
  }
}
