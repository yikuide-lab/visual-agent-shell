import type { EffortLevel } from "./protocol";

/** VAS 五档 effort 的 canonical 顺序（低 → 高）。 */
export const EFFORT_ORDER: readonly EffortLevel[] = ["minimal", "low", "medium", "high", "max"];

/**
 * VAS → Claude Code CLI `--effort`。
 * Claude 当前公开档位为 low / medium / high；VAS minimal→low，max→high（顶档对齐 high）。
 */
export function claudeEffortWire(level: EffortLevel): string {
  const map: Record<EffortLevel, string> = {
    minimal: "low",
    low: "low",
    medium: "medium",
    high: "high",
    max: "high",
  };
  return map[level];
}

/**
 * VAS → ACP thought_level 线上 wire 值（协商前默认映射）。
 * 多数 ACP agent 使用与 VAS 同名的 low/medium/high；minimal/max 保留字面量以便内核识别。
 */
export function acpThoughtLevelWire(level: EffortLevel): string {
  return level;
}

/** wire 值 → 最接近的 VAS EffortLevel（大小写不敏感）。 */
export function effortLevelFromWire(wire: string): EffortLevel | undefined {
  const w = wire.trim().toLowerCase();
  for (const lv of EFFORT_ORDER) {
    if (lv === w) return lv;
  }
  if (w === "xhigh" || w === "extra_high") return "max";
  return undefined;
}

/**
 * 在 agent 支持的 thought_level 列表中，选取不高于 desired 的最高档。
 * available 为 configOptions 中的原始 value 字符串。
 */
export function nearestSupportedEffort(
  desired: EffortLevel,
  available: readonly string[],
): { level: EffortLevel; wire: string; downgraded: boolean } {
  if (available.length === 0) {
    const wire = acpThoughtLevelWire(desired);
    return { level: desired, wire, downgraded: false };
  }
  const availSet = new Set(available.map((a) => a.toLowerCase()));
  const desiredIdx = EFFORT_ORDER.indexOf(desired);
  for (let i = desiredIdx; i >= 0; i--) {
    const lv = EFFORT_ORDER[i];
    const preferred = acpThoughtLevelWire(lv);
    const hit =
      available.find((a) => a.toLowerCase() === preferred.toLowerCase()) ??
      available.find((a) => effortLevelFromWire(a) === lv);
    if (hit) {
      const resolved = effortLevelFromWire(hit) ?? lv;
      return { level: resolved, wire: hit, downgraded: resolved !== desired };
    }
    if (availSet.has(lv)) {
      const hit2 = available.find((a) => a.toLowerCase() === lv)!;
      return { level: lv, wire: hit2, downgraded: lv !== desired };
    }
  }
  const fallbackWire = available[0];
  const fallbackLevel = effortLevelFromWire(fallbackWire) ?? "low";
  return { level: fallbackLevel, wire: fallbackWire, downgraded: true };
}
