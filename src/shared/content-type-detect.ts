/**
 * 工作流文本字段内容类型探测（纯函数，供渲染与单测共用）。
 * 顺序：可解析 JSON 对象/数组 → Markdown 启发 → plain。
 */

export type TextContentType = "json" | "markdown" | "plain";

/** 是否像 Markdown（标题 / 列表 / 围栏代码 / 引用 / 表格等）。 */
export function looksLikeMarkdown(text: string): boolean {
  const t = text.trim();
  if (!t || t.length < 8) return false;
  if (/```/.test(t)) return true;
  if (/^#{1,6}\s+\S/m.test(t)) return true;
  if (/^>\s+\S/m.test(t)) return true;
  if (/^\|.+\|$/m.test(t) && /^\|[-:\s|]+\|$/m.test(t)) return true;
  const listLines = t.match(/^(\s*[-*+]|\s*\d+\.)\s+\S/gm);
  if (listLines && listLines.length >= 2) return true;
  if (listLines && listLines.length >= 1 && t.includes("\n")) return true;
  if (/\*\*[^*\n]+\*\*/.test(t) && t.includes("\n")) return true;
  return false;
}

/** 尝试把整段文本解析为 JSON 对象或数组。 */
export function tryParseJsonValue(text: string): unknown | undefined {
  const t = text.trim();
  if (!t) return undefined;
  if (!(t.startsWith("{") || t.startsWith("["))) return undefined;
  try {
    const v = JSON.parse(t) as unknown;
    if (v !== null && typeof v === "object") return v;
  } catch {
    /* not json */
  }
  return undefined;
}

/**
 * 探测字符串内容类型。
 * @param fieldKey 可选字段名；`markdown`/`md` 在启发失败时仍倾向 markdown。
 */
export function detectTextContentType(text: string, fieldKey?: string): TextContentType {
  const t = text.trim();
  if (!t) return "plain";
  if (tryParseJsonValue(t) !== undefined) return "json";
  if (looksLikeMarkdown(t)) return "markdown";
  if (fieldKey && /^(markdown|md)$/i.test(fieldKey) && t.length >= 4) return "markdown";
  return "plain";
}
