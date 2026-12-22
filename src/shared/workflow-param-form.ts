/**
 * Composer 工作流启动参数：表单行 ↔ JSON 互转，以及常见参数模板。
 * 任务描述（prompt/problem）由草稿单独注入，模板不含这些键。
 */

export type WorkflowParamRow = { key: string; value: string };

export type WorkflowParamTemplateId =
  | "empty"
  | "context"
  | "branch"
  | "artifacts";

export type WorkflowParamTemplate = {
  id: WorkflowParamTemplateId;
  /** 中文源键，经 t() 翻译 */
  label: string;
  rows: WorkflowParamRow[];
};

/** 常见启动参数预设（对齐内置模板里的 $QUESTION / $CONTEXT / $BRANCH / $ARTIFACTS）。 */
export const WORKFLOW_PARAM_TEMPLATES: readonly WorkflowParamTemplate[] = [
  { id: "empty", label: "无额外参数", rows: [] },
  {
    id: "context",
    label: "补充背景",
    rows: [{ key: "CONTEXT", value: "" }],
  },
  {
    id: "branch",
    label: "指定分支",
    rows: [{ key: "BRANCH", value: "main" }],
  },
  {
    id: "artifacts",
    label: "背景与材料",
    rows: [
      { key: "CONTEXT", value: "" },
      { key: "ARTIFACTS", value: "" },
    ],
  },
] as const;

/** 将 JSON 对象字符串解析为表单行；非法 JSON 返回 null。 */
export function rowsFromParamsJson(json: string): WorkflowParamRow[] | null {
  const raw = (json || "{}").trim() || "{}";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const rows: WorkflowParamRow[] = [];
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === "string") {
      rows.push({ key, value });
    } else if (value === null || value === undefined) {
      rows.push({ key, value: "" });
    } else {
      rows.push({ key, value: JSON.stringify(value) });
    }
  }
  return rows;
}

/** 表单行序列化为 pretty JSON；空键跳过；空对象为 "{}". */
export function paramsJsonFromRows(rows: readonly WorkflowParamRow[]): string {
  const out: Record<string, unknown> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    const v = row.value;
    // 尝试把看起来像 JSON 字面量的值还原（数字/布尔/对象）
    const trimmed = v.trim();
    if (trimmed === "") {
      out[key] = "";
      continue;
    }
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      trimmed === "true" ||
      trimmed === "false" ||
      trimmed === "null" ||
      /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)
    ) {
      try {
        out[key] = JSON.parse(trimmed);
        continue;
      } catch {
        /* fall through as string */
      }
    }
    out[key] = v;
  }
  return Object.keys(out).length === 0 ? "{}" : JSON.stringify(out, null, 2);
}

export function applyParamTemplate(id: WorkflowParamTemplateId): WorkflowParamRow[] {
  const hit = WORKFLOW_PARAM_TEMPLATES.find((t) => t.id === id);
  return (hit?.rows ?? []).map((r) => ({ ...r }));
}

/** 非空参数对象（供启动合并）；非法 JSON 抛错。 */
export function parseWorkflowParamsJson(json: string): Record<string, unknown> {
  const raw = JSON.parse((json || "{}").trim() || "{}") as unknown;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new SyntaxError("params must be a JSON object");
  }
  return raw as Record<string, unknown>;
}
