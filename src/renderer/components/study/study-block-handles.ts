import type { StudyTextBlock } from "../../../shared/study-blocks";

export interface BlockHandleLabels {
  heading: string;
  paragraph: string;
  hint: string;
}

/**
 * 在一页容器上重建「段/节选择把柄」层，返回 blockId → 外框元素。
 * 把柄层本身不拦截文字选择（pointer-events 由样式控制），把柄在块的左侧外缘；
 * 左侧留白不足时贴页边，避免被页容器裁掉。
 */
export function buildBlockHandleLayer(
  wrap: HTMLElement,
  blocks: readonly StudyTextBlock[],
  pageWidthPx: number,
  labels: BlockHandleLabels,
): Map<string, HTMLElement> {
  const out = new Map<string, HTMLElement>();
  wrap.querySelectorAll(".study-pdf-block-layer").forEach((el) => el.remove());
  if (blocks.length === 0) return out;
  const layer = document.createElement("div");
  layer.className = "study-pdf-block-layer";
  for (const b of blocks) {
    const box = document.createElement("div");
    box.className = "study-pdf-block";
    box.dataset.blockId = b.id;
    box.dataset.kind = b.kind;
    box.style.left = `${(b.rect.x0 * 100).toFixed(3)}%`;
    box.style.top = `${(b.rect.y0 * 100).toFixed(3)}%`;
    box.style.width = `${((b.rect.x1 - b.rect.x0) * 100).toFixed(3)}%`;
    box.style.height = `${((b.rect.y1 - b.rect.y0) * 100).toFixed(3)}%`;
    const handle = document.createElement("button");
    handle.type = "button";
    handle.className = "study-pdf-block-handle";
    handle.dataset.blockId = b.id;
    handle.dataset.kind = b.kind;
    if (b.kind === "heading") handle.textContent = "§";
    const label = b.kind === "heading" ? labels.heading : labels.paragraph;
    handle.setAttribute("aria-label", label);
    handle.title = `${label} · ${labels.hint}`;
    const offset = Math.min(18, Math.max(0, b.rect.x0 * pageWidthPx - 2));
    handle.style.left = `-${offset.toFixed(1)}px`;
    box.appendChild(handle);
    layer.appendChild(box);
    out.set(b.id, box);
  }
  wrap.appendChild(layer);
  return out;
}
