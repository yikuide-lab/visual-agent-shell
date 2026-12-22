/**
 * VAS Agent 回复解析（渲染端 / 主进程共用，纯函数）。
 */

/** 从助手回复中提取绑定提案 JSON（供确认写回）。 */
export function extractBindProposalJson(reply: string): Record<string, unknown> | null {
  const fenced = reply.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced?.[1]?.trim() ?? "";
  const candidate = raw || reply;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const row = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const obj = row as Record<string, unknown>;
    if (!Array.isArray(obj.bindings)) return null;
    return obj;
  } catch {
    return null;
  }
}
