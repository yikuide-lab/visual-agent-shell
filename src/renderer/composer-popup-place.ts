/** 输入框工具行弹层的 fixed 定位。向上展开时贴住锚点底边，而不是按 maxHeight 把 top 抬高。 */

export type ComposerPopupAnchor = {
  left: number;
  top: number;
  bottom: number;
};

export type ComposerPopupPlace = {
  left: number;
  width: number;
  maxHeight: number;
  /** 向下展开：顶边贴在锚点下方 */
  top?: number;
  /** 向上展开：底边贴在锚点上方 */
  bottom?: number;
};

const GAP = 8;
const EDGE = 8;
const HEIGHT_CAP_RATIO = 0.72;

export function placeComposerPopup(
  anchor: ComposerPopupAnchor,
  viewport: { width: number; height: number },
  popupWidth: number,
): ComposerPopupPlace {
  const width = popupWidth;
  const left = Math.max(EDGE, Math.min(anchor.left, viewport.width - width - EDGE));
  const spaceAbove = Math.max(0, anchor.top - GAP - EDGE);
  const spaceBelow = Math.max(0, viewport.height - anchor.bottom - GAP - EDGE);
  const openUp = spaceAbove >= spaceBelow;
  const cap = Math.round(viewport.height * HEIGHT_CAP_RATIO);
  const available = openUp ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(1, Math.min(available, cap));
  if (openUp) {
    return {
      left,
      width,
      maxHeight,
      bottom: viewport.height - anchor.top + GAP,
    };
  }
  return {
    left,
    width,
    maxHeight,
    top: anchor.bottom + GAP,
  };
}
