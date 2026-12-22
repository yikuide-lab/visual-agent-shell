/**
 * 渲染端展示用的套餐 Key 掩码；回写时若仍为掩码则保留主进程内存中的明文。
 * 真实 Key 不以掩码形式落盘（落盘走 safeStorage 信封）。
 */
export const MASKED_SECRET_PREFIX = "__vas_masked__:";

/** 展示：前缀 + 末四位（短 Key 整段可见后缀仍带前缀，避免与明文混淆）。 */
export function maskSecret(plain: string): string {
  const t = plain.trim();
  if (!t) return "";
  const tail = t.length <= 4 ? t : t.slice(-4);
  return `${MASKED_SECRET_PREFIX}${tail}`;
}

export function isMaskedSecret(value: string | undefined | null): boolean {
  return typeof value === "string" && value.startsWith(MASKED_SECRET_PREFIX);
}
