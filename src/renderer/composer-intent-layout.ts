/**
 * Composer 意图档：宽则横排点选，挤则下拉。
 * 比较「选项自然宽度」与「工具行留给意图组的可用宽度」。
 *
 * 注意：工具行里的 `.composer-spacer`（flex-grow）会吃掉剩余空间，
 * 其 offsetWidth 不能算进「已占用」，否则 available 恒≈0、永远下拉。
 */

/** 从 dropdown 切回 chips 时额外需要的空隙，减轻临界宽度抖动。 */
export const INTENT_DROPDOWN_HYSTERESIS_PX = 12;

/**
 * @param availablePx 意图组可用宽度（工具行宽 − 固定控件 − gap；不含 flex spacer）
 * @param neededPx 全部 chips 单行所需宽度（nowrap 测量）
 * @param currentlyDropdown 当前是否已是下拉（用于滞回）
 */
export function shouldUseIntentDropdown(
  availablePx: number,
  neededPx: number,
  currentlyDropdown = false,
  hysteresisPx = INTENT_DROPDOWN_HYSTERESIS_PX,
): boolean {
  if (!Number.isFinite(availablePx) || !Number.isFinite(neededPx)) return currentlyDropdown;
  if (neededPx <= 0) return false;
  if (availablePx <= 0) return true;
  if (currentlyDropdown) {
    return neededPx + Math.max(0, hysteresisPx) > availablePx;
  }
  return neededPx > availablePx;
}

/** 吃掉剩余空间的 flex spacer：不计「已占用」宽度。 */
export function isToolbarFlexSpacer(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.classList.contains("composer-spacer")) return true;
  const grow = parseFloat(getComputedStyle(el).flexGrow || "0");
  return Number.isFinite(grow) && grow > 0;
}

/**
 * 意图档可用宽度 = 工具行宽 − 固定兄弟控件宽 − 全部 flex 子项之间的 gap。
 * `fixedSiblingWidths` 勿含意图组自身与 flex spacer。
 */
export function computeIntentAvailablePx(
  toolbarWidth: number,
  fixedSiblingWidths: readonly number[],
  flexItemCount: number,
  gapPx: number,
): number {
  if (!Number.isFinite(toolbarWidth)) return 0;
  const used = fixedSiblingWidths.reduce((sum, w) => sum + (Number.isFinite(w) ? w : 0), 0);
  const gaps = Math.max(0, flexItemCount - 1) * Math.max(0, Number.isFinite(gapPx) ? gapPx : 0);
  return toolbarWidth - used - gaps;
}
