/** PageUp / PageDown / Arrow：Electron/IME 下 e.key 可能为空，同时认 e.code / keyCode。 */

type PageKeyLike = {
  key?: string;
  code?: string;
  keyCode?: number;
  which?: number;
};

export function isPageUp(e: PageKeyLike): boolean {
  return e.key === "PageUp" || e.key === "Page Up" || e.code === "PageUp" || e.keyCode === 33 || e.which === 33;
}

export function isPageDown(e: PageKeyLike): boolean {
  return e.key === "PageDown" || e.key === "Page Down" || e.code === "PageDown" || e.keyCode === 34 || e.which === 34;
}

export function isArrowUp(e: PageKeyLike): boolean {
  return e.key === "ArrowUp" || e.code === "ArrowUp" || e.keyCode === 38 || e.which === 38;
}

export function isArrowDown(e: PageKeyLike): boolean {
  return e.key === "ArrowDown" || e.code === "ArrowDown" || e.keyCode === 40 || e.which === 40;
}

export function isComposerInput(el: EventTarget | null): el is HTMLTextAreaElement {
  // 不用 instanceof：Electron/多 realm 下可能跨文档失败，导致「焦点在输入框却判定不属于 Composer」
  if (!el || (el as Node).nodeType !== 1) return false;
  const node = el as HTMLElement;
  if (node.tagName !== "TEXTAREA") return false;
  return node.classList.contains("composer-input") || node.dataset.composerInput === "1";
}

/**
 * ↑ 召回历史的行边界：无选区，且光标在第一行（空输入 / 单行任意列 / 多行仅首行）。
 * 空内容一律视为首行（避免选区异常导致永远进不了历史）。
 * 多行且光标在第二行及以下时返回 false，留给原生上下移动光标。
 */
export function caretOnFirstLine(el: Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd">): boolean {
  if (!el.value.trim()) return true;
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  // 全选时允许召回（用户常 Cmd/Ctrl+A 后按 ↑）
  if (start === 0 && end === el.value.length) return true;
  if (start !== end) return false;
  return !el.value.slice(0, start).includes("\n");
}

/**
 * ↓ 在历史浏览中回到更新条目时的行边界：无选区，且光标在最后一行。
 * 未在浏览历史时 Composer 不应拦截 ↓（不会「凭空进入」历史）。
 */
export function caretOnLastLine(el: Pick<HTMLTextAreaElement, "value" | "selectionStart" | "selectionEnd">): boolean {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  if (start !== end) return false;
  return !el.value.slice(start).includes("\n");
}
