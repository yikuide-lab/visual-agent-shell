/**
 * AWF 能力市场（Capability Market）共享解析与格式化辅助（渲染端与测试共用）。
 */

export interface CapabilityMarketEntry {
  id: number;
  capability_key: string;
  title: string;
  description?: string;
  requester_id?: number;
  sample_payload?: unknown;
  status: string;
  reward_millicredits: number;
  selection_policy?: string;
  submission_count: number;
  latest_submission_status?: string;
  latest_submission_score?: number;
  latest_submission_title?: string;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** 从 `/api/capability-market/feed` 或 `/api/capability-requests` 响应中解析条目。 */
export function parseCapabilityMarketFeed(json: unknown): CapabilityMarketEntry[] {
  let rawList: unknown[] = [];
  if (Array.isArray(json)) {
    rawList = json;
  } else {
    const obj = asRecord(json);
    if (obj && Array.isArray(obj.items)) {
      rawList = obj.items;
    }
  }
  const out: CapabilityMarketEntry[] = [];
  for (const raw of rawList) {
    const r = asRecord(raw);
    if (!r) continue;
    const id = num(r.id);
    const capabilityKey = str(r.capability_key);
    const title = str(r.title) ?? capabilityKey;
    if (id === undefined || !capabilityKey || !title) continue;
    const latestSubStatus = str(r.latest_submission_status);
    const latestSubScore = num(r.latest_submission_score);
    const latestSubTitle = str(r.latest_submission_title);
    const description = str(r.description);
    const requesterId = num(r.requester_id);
    const selectionPolicy = str(r.selection_policy);
    out.push({
      id,
      capability_key: capabilityKey,
      title,
      ...(description ? { description } : {}),
      ...(requesterId !== undefined ? { requester_id: requesterId } : {}),
      ...(r.sample_payload !== undefined ? { sample_payload: r.sample_payload } : {}),
      status: str(r.status) ?? "open",
      reward_millicredits: num(r.reward_millicredits) ?? 0,
      ...(selectionPolicy ? { selection_policy: selectionPolicy } : {}),
      submission_count: num(r.submission_count) ?? 0,
      ...(latestSubStatus ? { latest_submission_status: latestSubStatus } : {}),
      ...(latestSubScore !== undefined ? { latest_submission_score: latestSubScore } : {}),
      ...(latestSubTitle ? { latest_submission_title: latestSubTitle } : {}),
    });
  }
  return out;
}

/** 将 millicredits 格式化为简洁悬赏文本（与 i18n 参数占位配合或纯数字后缀）。 */
export function formatCapabilityReward(millicredits?: number | null): string {
  const value = typeof millicredits === "number" && Number.isFinite(millicredits) ? millicredits : 0;
  if (value <= 0) return "0";
  const credits = value / 1000;
  return Number.isInteger(credits) ? String(credits) : credits.toFixed(2);
}

const CAPABILITY_STATUS_ZH: Record<string, string> = {
  open: "开放悬赏",
  matching: "匹配中",
  matched: "已匹配",
  fulfilled: "已达成",
  cancelled: "已取消",
  expired: "已过期",
  verifying: "验证中",
  passed: "验证通过",
  failed: "验证未通过",
  selected: "已选定",
  verified: "已验证",
  rejected: "已拒绝",
  submitted: "已提交",
};

/** 将能力需求/提交状态枚举转为可读文案。 */
export function capabilityStatusLabel(
  status: string | undefined,
  t: (key: string) => string = (k) => k,
): string {
  const key = (status ?? "").trim().toLowerCase();
  if (!key) return "";
  const zh = CAPABILITY_STATUS_ZH[key];
  return zh ? t(zh) : status ?? "";
}

/** 格式化能力悬赏为带积分单位的可读文案（与移动端口径对齐）。 */
export function capabilityRewardLabel(
  millicredits: number | undefined | null,
  t: (key: string) => string = (k) => k,
): string {
  const value = typeof millicredits === "number" && Number.isFinite(millicredits) ? millicredits : 0;
  if (value <= 0) return t("免费 / 无悬赏");
  return t("{0} 积分").replace("{0}", formatCapabilityReward(value));
}

/** 从 `/api/capability-requests` 响应中提取分页总数。 */
export function parseCapabilityMarketTotal(json: unknown): number | null {
  const obj = asRecord(json);
  const total = obj ? num(obj.total) : undefined;
  return total !== undefined && total >= 0 ? Math.floor(total) : null;
}

/** 合并分页拉取的能力条目，按 id 去重保留原有顺序。 */
export function mergeCapabilityEntries<T extends { id?: string | number }>(current: T[], incoming: T[]): T[] {
  const seen = new Set(current.map((e) => String(e.id ?? "")).filter(Boolean));
  const merged = [...current];
  for (const item of incoming) {
    const key = item.id !== undefined ? String(item.id) : "";
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    merged.push(item);
  }
  return merged;
}
