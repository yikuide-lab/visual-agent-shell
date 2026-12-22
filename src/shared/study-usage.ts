/**
 * 研读阅读用量（本地、仅时长）：按文档累计「真正在读」的秒数。
 * 判定：窗口可见且聚焦、且最近一次交互在闲置阈值内。只存秒数与最后阅读时间，不含内容/路径之外的任何数据。
 */
import { studyKvGet, studyKvSet } from "./study-kv";

export const STUDY_USAGE_TICK_MS = 15_000;
export const STUDY_USAGE_IDLE_MS = 120_000;
const KEY = "vas.study-reader.usage.v1";
const MAX_DOCS = 500;

export type StudyUsageRecord = { seconds: number; lastAt: number };
export type StudyUsageMap = Record<string, StudyUsageRecord>;

export function isReadingActive(input: {
  now: number;
  lastActivityAt: number;
  visible: boolean;
  focused: boolean;
}): boolean {
  return input.visible && input.focused && input.now - input.lastActivityAt <= STUDY_USAGE_IDLE_MS;
}

export function readStudyUsage(): StudyUsageMap {
  try {
    const raw = studyKvGet(KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    if (!parsed || typeof parsed !== "object") return {};
    const out: StudyUsageMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const r = v as Partial<StudyUsageRecord> | null;
      if (r && Number.isFinite(r.seconds) && Number.isFinite(r.lastAt) && (r.seconds as number) >= 0) {
        out[k] = { seconds: Math.floor(r.seconds as number), lastAt: r.lastAt as number };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** 给文档累加秒数（上限保护：单次不超过一个 tick 的 2 倍，防时钟跳变）。返回该文档新的累计秒数。 */
export function addStudyReadingSeconds(docKey: string, seconds: number, now: number): number {
  if (!docKey || !Number.isFinite(seconds) || seconds <= 0) return readStudyUsage()[docKey]?.seconds ?? 0;
  const add = Math.min(Math.floor(seconds), (STUDY_USAGE_TICK_MS / 1000) * 2);
  const map = readStudyUsage();
  const cur = map[docKey] ?? { seconds: 0, lastAt: 0 };
  map[docKey] = { seconds: cur.seconds + add, lastAt: now };
  const keys = Object.keys(map);
  if (keys.length > MAX_DOCS) {
    keys.sort((a, b) => map[a]!.lastAt - map[b]!.lastAt);
    for (const k of keys.slice(0, keys.length - MAX_DOCS)) delete map[k];
  }
  studyKvSet(KEY, JSON.stringify(map));
  return map[docKey]!.seconds;
}

/** 秒 → "H:MM"（不足一分钟显示 0:00，无单位，避免本地化拼接）。 */
export function formatReadingTime(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}
