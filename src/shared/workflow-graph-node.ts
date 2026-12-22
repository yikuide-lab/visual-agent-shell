/**
 * 工作流图节点展示：类型元数据、模型路由缩写、副标题。
 * 供运行时拓扑与设计时画布共用（纯函数，无 DOM）。
 */

export const GRAPH_STEP_TYPES = [
  "script",
  "task",
  "llm",
  "doc_edit",
  "approval",
  "sub_workflow",
  "use",
  "knowledge",
] as const;
export type GraphStepType = (typeof GRAPH_STEP_TYPES)[number];

export interface GraphTypeMeta {
  type: GraphStepType | "other";
  /** i18n 源文案键 */
  label: string;
  /** 单字/短徽章 */
  badge: string;
  /** CSS 修饰 class：type-llm 等 */
  className: string;
}

const TYPE_META: Record<GraphStepType, Omit<GraphTypeMeta, "type">> = {
  llm: { label: "LLM", badge: "L", className: "type-llm" },
  doc_edit: { label: "文档修改", badge: "D", className: "type-doc" },
  task: { label: "任务", badge: "T", className: "type-task" },
  script: { label: "脚本", badge: "S", className: "type-script" },
  approval: { label: "审批", badge: "A", className: "type-approval" },
  sub_workflow: { label: "子工作流", badge: "W", className: "type-sub" },
  use: { label: "资源调用", badge: "U", className: "type-use" },
  knowledge: { label: "知识检索", badge: "K", className: "type-knowledge" },
};

export function normalizeGraphStepType(type: string | undefined): GraphStepType | "other" {
  const t = (type ?? "task").toLowerCase();
  if ((GRAPH_STEP_TYPES as readonly string[]).includes(t)) return t as GraphStepType;
  return "other";
}

export function graphTypeMeta(type: string | undefined): GraphTypeMeta {
  const normalized = normalizeGraphStepType(type);
  if (normalized === "other") {
    return { type: "other", label: type || "步骤", badge: "·", className: "type-other" };
  }
  return { type: normalized, ...TYPE_META[normalized] };
}

/** 将 provider/model 或长路径路由拆成展示用片段。 */
export function splitModelRoute(route: string): { provider: string; model: string } {
  const raw = route.trim();
  if (!raw) return { provider: "", model: "" };
  const parts = raw.split("/").filter(Boolean);
  if (parts.length === 0) return { provider: "", model: "" };
  if (parts.length === 1) return { provider: parts[0]!.replace(/^builtin:/, ""), model: "" };

  let provider = parts[0]!;
  if (provider.startsWith("builtin:")) provider = provider.slice("builtin:".length);
  // fireworks/accounts/.../modelId → 取首段 provider + 末段 model
  const model = parts[parts.length - 1]!;
  return { provider, model };
}

export function truncateGraphLabel(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  if (max <= 1) return "…";
  return `${t.slice(0, max - 1)}…`;
}

export interface GraphNodeCopyInput {
  id: string;
  type?: string;
  role?: string;
  capability?: string;
  /** YAML 钉死或解析出的物理路由 provider/model */
  model?: string;
  modelRoute?: string;
  /** task 步挂载的编程内核 id */
  kernel?: string;
  /** use 步骤的资源 URI */
  resource?: string;
  /** knowledge 步骤的检索问题 */
  query?: string;
}

export interface GraphNodeCopy {
  title: string;
  /** 第二行主文案（模型名 / 能力 / 类型） */
  subtitle: string;
  /** 可选第三段或徽章：provider 短名 */
  provider?: string;
  /** 完整 title 属性 */
  tip: string;
  meta: GraphTypeMeta;
  isLlmLike: boolean;
}

/** 生成节点标题/副标题（设计时与运行时统一口径）。 */
export function buildGraphNodeCopy(input: GraphNodeCopyInput): GraphNodeCopy {
  const meta = graphTypeMeta(input.type);
  const isLlmLike = meta.type === "llm" || meta.type === "task";
  const route = (input.modelRoute ?? input.model ?? "").trim();
  const title = truncateGraphLabel(input.id, 18);

  // 资源 / 知识节点：副标题给资源短名或检索问题，徽章给 kind。
  if (input.resource || meta.type === "use") {
    const uri = (input.resource ?? "").trim();
    const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(uri)?.[1]?.toUpperCase();
    const tail = uri.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\/?/i, "") || uri;
    return {
      title,
      subtitle: truncateGraphLabel(tail || meta.label, 18),
      provider: scheme ? truncateGraphLabel(scheme, 8) : undefined,
      tip: [input.id, meta.label, uri].filter(Boolean).join(" · "),
      meta,
      isLlmLike,
    };
  }
  if (meta.type === "knowledge") {
    const q = (input.query ?? "").trim();
    return {
      title,
      subtitle: truncateGraphLabel(q || meta.label, 18),
      provider: "KB",
      tip: [input.id, meta.label, q].filter(Boolean).join(" · "),
      meta,
      isLlmLike,
    };
  }

  const groupRef = /^(?:group|rg):([a-z][a-z0-9_-]{0,39})$/i.exec(route);
  if (groupRef) {
    const groupId = groupRef[1]!.toLowerCase();
    const tipParts = [input.id, meta.label, `group:${groupId}`];
    if (input.role) tipParts.push(`role:${input.role}`);
    if (input.capability) tipParts.push(`cap:${input.capability}`);
    return {
      title,
      subtitle: truncateGraphLabel(`组:${groupId}`, 16),
      provider: "group",
      tip: tipParts.join(" · "),
      meta,
      isLlmLike,
    };
  }

  if (route.includes("/")) {
    const { provider, model } = splitModelRoute(route);
    const modelLabel = truncateGraphLabel(model || route, 16);
    const providerLabel = truncateGraphLabel(provider, 14);
    const tipParts = [input.id, meta.label];
    if (input.role) tipParts.push(`role:${input.role}`);
    if (input.capability) tipParts.push(`cap:${input.capability}`);
    tipParts.push(route);
    return {
      title,
      subtitle: modelLabel,
      provider: providerLabel || undefined,
      tip: tipParts.join(" · "),
      meta,
      isLlmLike,
    };
  }

  const kernelId = (input.kernel ?? "").trim();
  if (isLlmLike && kernelId) {
    const tipParts = [input.id, meta.label, `kernel:${kernelId}`];
    if (input.role) tipParts.push(`role:${input.role}`);
    if (input.capability) tipParts.push(`cap:${input.capability}`);
    if (route) tipParts.push(route);
    return {
      title,
      subtitle: truncateGraphLabel(kernelId, 18),
      provider: truncateGraphLabel(meta.label, 8),
      tip: tipParts.join(" · "),
      meta,
      isLlmLike,
    };
  }

  if (isLlmLike && input.capability) {
    return {
      title,
      subtitle: truncateGraphLabel(input.capability, 18),
      tip: [input.id, meta.label, `cap:${input.capability}`, input.role ? `role:${input.role}` : ""]
        .filter(Boolean)
        .join(" · "),
      meta,
      isLlmLike,
    };
  }

  if (input.role) {
    return {
      title,
      subtitle: truncateGraphLabel(input.role, 18),
      tip: [input.id, meta.label, `role:${input.role}`].join(" · "),
      meta,
      isLlmLike,
    };
  }

  return {
    title,
    subtitle: meta.label,
    tip: `${input.id} · ${meta.label}`,
    meta,
    isLlmLike,
  };
}
