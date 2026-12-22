/**
 * 研读本地诊断日志（纯本地，无遥测）。
 *
 * 约束（对齐 NeoRead diagnostics）：
 *  - 事件名固定（白名单）；字段名与取值也走白名单枚举——
 *    **结构上就无法携带文档内容、文件路径、密钥或任意错误文本**；
 *  - pdf.render.failed 在同一阅读实例内最多记录一次，只记绘制路径与图层类型；
 *  - 故障时可导出脱敏诊断包（事件计数 + 近期事件 + 应用/平台版本）。
 */
import { studyKvGet, studyKvSet } from "./study-kv";

/** 事件 → 字段 → 允许的取值（枚举）。不在表里的事件/字段/取值一律丢弃。 */
export const STUDY_DIAG_SCHEMA = {
  "pdf.open.failed": {
    reason: ["password_required", "password_wrong", "invalid", "too_large", "other"],
  },
  "pdf.render.failed": {
    layer: ["canvas", "textLayer", "annotation"],
    path: ["main", "staged"],
    theme: ["light", "sepia", "dark"],
  },
  "study.export.failed": {
    reason: ["encrypted", "invalid", "too_large", "no_annotations", "io", "other"],
  },
  "study.kv.error": {
    op: ["read", "write", "migrate"],
  },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type StudyDiagEventName = keyof typeof STUDY_DIAG_SCHEMA;
export type StudyDiagDetail = Record<string, string>;
export type StudyDiagEvent = { event: StudyDiagEventName; at: number; detail?: StudyDiagDetail };

export const STUDY_DIAG_MAX_EVENTS = 200;
const STORAGE_KEY = "vas.study-diag.v1";

export function isStudyDiagEvent(name: unknown): name is StudyDiagEventName {
  return typeof name === "string" && Object.prototype.hasOwnProperty.call(STUDY_DIAG_SCHEMA, name);
}

/** 只保留白名单字段且取值在枚举内；其余静默丢弃（不会抛）。 */
export function sanitizeDiagDetail(event: StudyDiagEventName, detail: unknown): StudyDiagDetail | undefined {
  if (!detail || typeof detail !== "object") return undefined;
  const schema = STUDY_DIAG_SCHEMA[event] as Record<string, readonly string[]>;
  const out: StudyDiagDetail = {};
  for (const [k, allowed] of Object.entries(schema)) {
    const v = (detail as Record<string, unknown>)[k];
    if (typeof v === "string" && allowed.includes(v)) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export type StudyDiagLog = {
  record: (event: StudyDiagEventName, detail?: Record<string, unknown>) => void;
  /** 同一实例同一事件只记一次（返回是否真正记录） */
  recordOnce: (instanceKey: string, event: StudyDiagEventName, detail?: Record<string, unknown>) => boolean;
  snapshot: () => StudyDiagEvent[];
  clear: () => void;
};

function loadPersisted(): StudyDiagEvent[] {
  try {
    const raw = studyKvGet(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    const out: StudyDiagEvent[] = [];
    for (const e of arr) {
      if (!e || typeof e !== "object" || !isStudyDiagEvent((e as { event?: unknown }).event)) continue;
      const at = (e as { at?: unknown }).at;
      if (typeof at !== "number" || !Number.isFinite(at)) continue;
      const event = (e as { event: StudyDiagEventName }).event;
      const detail = sanitizeDiagDetail(event, (e as { detail?: unknown }).detail);
      out.push({ event, at, ...(detail ? { detail } : {}) });
    }
    return out.slice(-STUDY_DIAG_MAX_EVENTS);
  } catch {
    return [];
  }
}

export function createStudyDiagLog(opts: { now?: () => number; persist?: boolean } = {}): StudyDiagLog {
  const now = opts.now ?? Date.now;
  const persist = opts.persist ?? true;
  let events: StudyDiagEvent[] | null = null;
  const once = new Set<string>();
  // 写入诊断日志本身失败 → study-kv onError → 再记诊断：必须防重入，否则会无限递归
  let recording = false;

  const ensure = (): StudyDiagEvent[] => (events ??= persist ? loadPersisted() : []);
  const save = (): void => {
    if (!persist || !events) return;
    try {
      studyKvSet(STORAGE_KEY, JSON.stringify(events));
    } catch {
      /* 诊断日志写失败不应影响阅读 */
    }
  };

  const record: StudyDiagLog["record"] = (event, detail) => {
    if (!isStudyDiagEvent(event) || recording) return;
    recording = true;
    try {
      const list = ensure();
      const d = sanitizeDiagDetail(event, detail);
      list.push({ event, at: now(), ...(d ? { detail: d } : {}) });
      if (list.length > STUDY_DIAG_MAX_EVENTS) list.splice(0, list.length - STUDY_DIAG_MAX_EVENTS);
      save();
    } finally {
      recording = false;
    }
  };

  return {
    record,
    recordOnce(instanceKey, event, detail) {
      const key = `${instanceKey}\u0000${event}`;
      if (once.has(key)) return false;
      once.add(key);
      // 内存去重集合同样封顶，避免长期运行无限增长
      if (once.size > 500) once.delete(once.values().next().value as string);
      record(event, detail);
      return true;
    },
    snapshot: () => [...ensure()],
    clear() {
      events = [];
      once.clear();
      save();
    },
  };
}

/** 应用级单例（渲染进程）。 */
export const studyDiag: StudyDiagLog = createStudyDiagLog();

// ───────────────────────── 脱敏诊断包 ─────────────────────────

const PLATFORMS = ["darwin", "linux", "win32", "other"] as const;

export type StudyDiagBundleEnv = { appVersion?: string; platform?: string };

/** 版本号只允许常见字符；平台只取枚举。 */
function cleanEnv(env: StudyDiagBundleEnv): { appVersion: string; platform: (typeof PLATFORMS)[number] } {
  const v = typeof env.appVersion === "string" && /^[0-9A-Za-z.+-]{1,32}$/.test(env.appVersion) ? env.appVersion : "unknown";
  const p = (PLATFORMS as readonly string[]).includes(env.platform ?? "") ? (env.platform as (typeof PLATFORMS)[number]) : "other";
  return { appVersion: v, platform: p };
}

/** 构造诊断包 JSON：事件计数 + 近期事件（已是白名单字段）+ 环境。不含任何文档/路径/密钥。 */
export function buildStudyDiagBundle(
  events: readonly StudyDiagEvent[],
  env: StudyDiagBundleEnv = {},
  now = Date.now(),
): string {
  const counts: Record<string, number> = {};
  for (const e of events) counts[e.event] = (counts[e.event] ?? 0) + 1;
  return JSON.stringify(
    {
      schema: 1,
      kind: "vas-study-diagnostics",
      generatedAt: new Date(now).toISOString(),
      ...cleanEnv(env),
      counts,
      events: events.map((e) => ({
        event: e.event,
        at: new Date(e.at).toISOString(),
        ...(e.detail ? { detail: e.detail } : {}),
      })),
    },
    null,
    2,
  );
}

// ───────────────────────── 错误分类（只产出枚举，绝不透传错误文本） ─────────────────────────

export type PdfOpenFailReason = "password_required" | "password_wrong" | "invalid" | "too_large" | "other";

/** pdf.js 打开失败 → 枚举原因。PasswordException.code：1 需要密码，2 密码错误。 */
export function classifyPdfOpenError(err: unknown): PdfOpenFailReason {
  const e = err as { name?: unknown; code?: unknown; message?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name : "";
  if (name === "PasswordException") return e?.code === 2 ? "password_wrong" : "password_required";
  if (name === "InvalidPDFException" || name === "FormatError" || name === "MissingPDFException") return "invalid";
  const msg = typeof e?.message === "string" ? e.message : "";
  if (/过大|too large/i.test(msg)) return "too_large";
  return "other";
}

export type StudyExportFailReason = "encrypted" | "invalid" | "too_large" | "no_annotations" | "io" | "other";

/** 导出批注 PDF 失败（主进程中文提示）→ 枚举原因。 */
export function classifyStudyExportError(message: string | undefined): StudyExportFailReason {
  const m = message ?? "";
  if (/加密/.test(m)) return "encrypted";
  if (/过大/.test(m)) return "too_large";
  if (/没有可导出|无法定位/.test(m)) return "no_annotations";
  if (/无法解析|不是文件|无效/.test(m)) return "invalid";
  if (/EACCES|ENOENT|EPERM|覆盖|写入/.test(m)) return "io";
  return "other";
}
