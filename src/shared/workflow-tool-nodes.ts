/**
 * 能力工具 → 工作流节点的映射（纯函数，YAML 往返）。
 *
 * 设计约束：引擎只认 `use` / `knowledge` / `task` 等既有步骤类型；
 * 技能走 `task.inputs.skills`（宿主注入 skillAllow），不新造步骤类型。
 * 资源节点同时写入 `spec.grants`（声明需求，不等于授权）。
 */
import * as YAML from "yaml";
import type { ConceptualStep } from "./workflow-cdm";
import { extractConceptualSteps, upsertConceptualStep } from "./workflow-cdm";
import { allocateStepId, type PaletteStepType } from "./workflow-canvas";
import type { CapabilityToolEntry } from "./capability-tool-catalog";

export interface ToolGrantDecl {
  resource: string;
  reason?: string;
  ops?: string[];
  maxCalls?: number;
  distance?: "local" | "remote";
  trust?: "signed";
  onMissing?: "deny" | "skip" | "require-approval";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function capabilityToolNodeType(entry: CapabilityToolEntry): PaletteStepType {
  if (entry.kind === "model") return "llm";
  if (entry.kind === "knowledge" || entry.id === "step:knowledge") return "knowledge";
  if (entry.kind === "skill") return "task";
  if (entry.kind === "workflow") return "sub_workflow";
  return "use";
}

export function resourceUriForEntry(entry: CapabilityToolEntry): string | undefined {
  if (entry.uri) return entry.uri;
  if (entry.kind === "mcp" && entry.id.startsWith("mcp://")) return entry.id;
  if (entry.kind === "tool" && entry.id.startsWith("tool://")) return entry.id;
  if (entry.kind === "workflow" && entry.id.startsWith("workflow://")) return entry.id;
  if (entry.kind === "agent" && entry.id.startsWith("agent://")) return entry.id;
  return undefined;
}

function slugFromId(id: string): string {
  return id
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^(?:local|remote|peer-[A-Za-z0-9._-]+)\//, "")
    .replace(/[^a-zA-Z0-9._/-]+/g, "-")
    .replace(/\//g, "-")
    .replace(/[._]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 40) || "tool";
}

export function allocateToolStepId(
  steps: readonly Pick<ConceptualStep, "id">[],
  entry: CapabilityToolEntry,
): string {
  const prefix = slugFromId(entry.id);
  return allocateStepId(steps, prefix);
}

const TOOL_DEFAULT_ARGS: Record<string, Record<string, unknown>> = {
  "tool://local/web.search": { query: "$PROBLEM", count: 5 },
  "tool://local/web.fetch": { url: "" },
  "tool://local/report.render": { markdown: "", dest: ".vca/out/report.html" },
  "tool://local/notify.email": { subject: "", text: "" },
  "tool://local/notify.im": { text: "" },
};

function relativeToCwd(pathValue: string, cwd?: string): string {
  const cwdClean = cwd?.replace(/[\\/]+$/, "");
  if (!cwdClean) return pathValue;
  const normalized = pathValue.replace(/\\/g, "/");
  const base = cwdClean.replace(/\\/g, "/");
  if (normalized.startsWith(`${base}/`)) return normalized.slice(base.length + 1);
  return pathValue;
}

export interface CreateToolStepOptions {
  cwd?: string;
  /** 落在已有节点上：插到其后（deps=[target]）。 */
  targetStepId?: string;
}

/** 生成一个能力工具步骤（不含 id 分配）。 */
export function createCapabilityToolStep(
  entry: CapabilityToolEntry,
  id: string,
  opts: CreateToolStepOptions = {},
): ConceptualStep {
  const step: ConceptualStep = {
    id,
    type: capabilityToolNodeType(entry),
    deps: opts.targetStepId ? [opts.targetStepId] : [],
  };
  if (entry.kind === "model") {
    step.prompt = "$PROBLEM";
    step.capability = "general";
    return step;
  }
  if (entry.kind === "workflow") {
    step.type = "sub_workflow";
    step.ref = (entry.uri ?? entry.id).replace(/^workflow:\/\/local\//, "") || entry.title;
    return step;
  }
  if (entry.kind === "knowledge" || entry.id === "step:knowledge") {
    step.query = "$PROBLEM";
    step.scope = "project";
    step.limit = 5;
    return step;
  }
  if (entry.kind === "skill") {
    step.inputs = { skills: relativeToCwd(entry.id, opts.cwd) };
    step.prompt = "Follow the selected skill's instructions. Task: $PROBLEM";
    return step;
  }
  const uri = resourceUriForEntry(entry);
  if (!uri) {
    // 无 URI 的条目不应到这里；保底成任务节点，避免产生不可执行的空 use。
    step.type = "task";
    step.prompt = `Use ${entry.title}. Task: $PROBLEM`;
    step.capability = "general";
    return step;
  }
  step.resource = uri;
  step.action = "invoke";
  step.with = {};
  if (entry.kind === "mcp") {
    // MCP 的 operation 需用户在属性面板从 tools/list 选择；先留空，由预检提示。
    step.with = {};
    return step;
  }
  const operation = entry.operations?.[0]?.name;
  const args = TOOL_DEFAULT_ARGS[uri];
  step.with = {
    ...(operation ? { operation } : {}),
    ...(args ? { args: { ...args } } : {}),
  };
  if (entry.kind === "agent") {
    const persona = (entry.meta?.rolePrompt ?? "").trim();
    step.with = { prompt: persona ? `${persona}\n\n$PROBLEM` : "$PROBLEM" };
  }
  return step;
}

/** 声明 `spec.grants`（按 resource 去重；保留已有字段）。 */
export function upsertWorkflowGrant(yaml: string, grant: ToolGrantDecl): string {
  const doc = asRecord(YAML.parse(yaml) ?? {});
  const spec = asRecord(doc.spec);
  const grants = Array.isArray(spec.grants) ? [...spec.grants] : [];
  const resource = grant.resource.trim();
  if (!resource) return yaml;
  const idx = grants.findIndex((g) => asRecord(g).resource === resource);
  const next: Record<string, unknown> = {
    resource,
    ...(grant.reason ? { reason: grant.reason } : {}),
    ...(grant.ops?.length ? { ops: grant.ops } : {}),
    ...(grant.maxCalls ? { maxCalls: grant.maxCalls } : {}),
    ...(grant.distance ? { distance: grant.distance } : {}),
    ...(grant.trust ? { trust: grant.trust } : {}),
    onMissing: grant.onMissing ?? "deny",
  };
  if (idx >= 0) {
    grants[idx] = { ...asRecord(grants[idx]), ...next };
  } else {
    grants.push(next);
  }
  spec.grants = grants;
  doc.spec = spec;
  if (!doc.apiVersion) doc.apiVersion = "workflow-wise/v1";
  if (!doc.kind) doc.kind = "Workflow";
  return YAML.stringify(doc);
}

export interface AddToolResult {
  yaml: string;
  id: string;
  grantAdded: boolean;
}

/** 把能力工具写成节点（可选同时声明 grants）。 */
export function addCapabilityToolToYaml(
  yaml: string,
  entry: CapabilityToolEntry,
  opts: CreateToolStepOptions & { declareGrant?: boolean } = {},
): AddToolResult {
  let steps: ConceptualStep[];
  try {
    steps = extractConceptualSteps(YAML.parse(yaml));
  } catch {
    steps = [];
  }
  const id = allocateToolStepId(steps, entry);
  const step = createCapabilityToolStep(entry, id, opts);
  let next = upsertConceptualStep(yaml, step);
  const uri = resourceUriForEntry(entry);
  // sub_workflow 走 ref，不经过资源授权轨道。
  const grantAdded = Boolean(uri && entry.kind !== "workflow" && opts.declareGrant !== false);
  if (grantAdded && uri) {
    next = upsertWorkflowGrant(next, {
      resource: uri,
      reason: `由设计器添加：${entry.title}`,
      ...(entry.operations?.length
        ? { ops: entry.operations.map((o) => o.name) }
        : {}),
      onMissing: "deny",
    });
  }
  return { yaml: next, id, grantAdded };
}
