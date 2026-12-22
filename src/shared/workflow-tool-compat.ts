/**
 * 拖放适配判定 —— 纯函数，供设计器拖拽悬停、落点弹窗与单测共用。
 *
 * 判定只回答「能不能放、为什么、建议怎么做」；真正改 YAML / pin / 授权的动作
 * 由设计控件执行。这样 UI 与规则不会互相污染。
 */
import type { CapabilityToolEntry } from "./capability-tool-catalog";
import type { ConceptualStep } from "./workflow-cdm";
import { matchesGrant } from "./resource-registry";

export type DropTarget =
  | { kind: "canvas" }
  | { kind: "node"; step: ConceptualStep };

export type DropCompatLevel = "ok" | "warn" | "blocked";

export type DropCompatCode =
  | "model.ok"
  | "model.on_non_llm"
  | "model.needs_provider_key"
  | "model.disabled"
  | "model.capability_mismatch"
  | "model.domain_mismatch"
  | "tool.ok"
  | "tool.on_llm"
  | "tool.mcp_disabled"
  | "tool.mcp_ungranted"
  | "tool.missing_operation"
  | "tool.duplicate"
  | "skill.ok"
  | "skill.disabled"
  | "notifier.unconfigured"
  | "unknown";

export type DropActionId =
  | "add-after"
  | "add-solo"
  | "add-and-focus"
  | "keep"
  | "grant-project"
  | "open-settings"
  | "open-machine"
  | "cancel";

export interface DropSuggestion {
  id: DropActionId;
  kind: "apply" | "grant" | "navigate" | "focus" | "cancel";
  /** i18n 源文案 */
  label: string;
  /** grant / navigate 的附加参数 */
  uri?: string;
  target?: string;
}

export interface ToolDropCompatInput {
  tool: CapabilityToolEntry;
  target?: DropTarget;
  steps: readonly ConceptualStep[];
  workflowDomain?: string;
  /** 当前 YAML 的 spec.grants 资源（未声明 → 提示授权） */
  declaredGrantUris?: readonly string[];
  /** 分层授权判定（缺省 = 未知，不提示授权） */
  isGranted?: (uri: string) => boolean;
}

export interface ToolDropCompatResult {
  level: DropCompatLevel;
  code: DropCompatCode;
  /** i18n 模板（{0}/{1} 由 params 填充） */
  template: string;
  params: string[];
  suggestions: DropSuggestion[];
}

export const DROP_COMPAT_TEMPLATES = {
  modelOnNonLlm: "模型只能固定到 LLM / 任务节点；当前目标是「{0}」",
  modelNeedsKey: "模型「{0}」所属套餐未配置可用 Key",
  modelDisabled: "模型「{0}」已禁用",
  modelCapabilityMismatch: "模型能力标签不含节点角色「{0}」",
  modelDomainMismatch: "模型领域与节点领域「{0}」不一致",
  toolOnLlm: "LLM 节点不能直接挂 MCP / 工具；请插入为独立节点",
  mcpDisabled: "MCP 服务器「{0}」已禁用",
  mcpUngranted: "资源「{0}」尚未授权；添加后可一键授予本项目",
  missingOperation: "MCP 节点添加后需要选择 operation",
  duplicate: "流程中已有节点使用「{0}」",
  skillDisabled: "技能「{0}」已禁用",
  notifierUnconfigured: "通知器尚未配置；请先在节点配置中添加 Webhook",
  unknown: "无法识别该工具类型",
} as const;

const CANCEL: DropSuggestion = { id: "cancel", kind: "cancel", label: "取消" };
const ADD_AFTER: DropSuggestion = { id: "add-after", kind: "apply", label: "插到该节点之后" };
const ADD_SOLO: DropSuggestion = { id: "add-solo", kind: "apply", label: "在画布新建节点" };
const KEEP: DropSuggestion = { id: "keep", kind: "apply", label: "仍然添加" };
const GRANT: DropSuggestion = {
  id: "grant-project",
  kind: "grant",
  label: "授予本项目",
};
const OPEN_SETTINGS: DropSuggestion = {
  id: "open-settings",
  kind: "navigate",
  label: "打开设置",
  target: "settings",
};
const OPEN_MACHINE: DropSuggestion = {
  id: "open-machine",
  kind: "navigate",
  label: "打开节点配置",
  target: "machine",
};
const ADD_AND_FOCUS: DropSuggestion = {
  id: "add-and-focus",
  kind: "focus",
  label: "添加并选择操作",
};

function ok(code: DropCompatCode = "tool.ok"): ToolDropCompatResult {
  return { level: "ok", code, template: "", params: [], suggestions: [] };
}

function result(
  level: Exclude<DropCompatLevel, "ok">,
  code: DropCompatCode,
  template: string,
  params: string[],
  suggestions: DropSuggestion[],
): ToolDropCompatResult {
  return { level, code, template, params, suggestions };
}

function isLlmNode(step: ConceptualStep | undefined): boolean {
  return step?.type === "llm" || step?.type === "task";
}

function isMcp(entry: CapabilityToolEntry): boolean {
  return entry.kind === "mcp" || entry.id.startsWith("mcp://");
}

/** sub_workflow 走 ref，不经过资源授权轨道。 */
function entryKindNeedsGrant(entry: CapabilityToolEntry): boolean {
  return entry.kind !== "workflow" && entry.kind !== "skill" && entry.kind !== "knowledge";
}

function isNotifier(entry: CapabilityToolEntry): boolean {
  return entry.category === "通知" || entry.id.includes("notify.");
}

function hasDuplicate(entry: CapabilityToolEntry, steps: readonly ConceptualStep[]): boolean {
  const uri = entry.uri ?? (entry.kind === "mcp" || entry.kind === "tool" ? entry.id : undefined);
  if (entry.kind === "workflow") {
    const ref = (entry.uri ?? entry.id).replace(/^workflow:\/\/local\//, "");
    return steps.some((s) => s.type === "sub_workflow" && s.ref === ref);
  }
  if (!uri) return false;
  return steps.some((s) => s.type === "use" && s.resource === uri);
}

function tagsCoverRole(entry: CapabilityToolEntry, role: string): boolean {
  const want = role.trim().toLowerCase();
  if (!want) return true;
  if (entry.kind !== "model") return true;
  if (entry.tags.some((t) => t.trim().toLowerCase() === want)) return true;
  return entry.tags.some((t) => t.trim().toLowerCase().endsWith(`.${want}`));
}

export function checkToolDrop(input: ToolDropCompatInput): ToolDropCompatResult {
  const { tool, target, steps, workflowDomain } = input;
  const targetStep = target?.kind === "node" ? target.step : undefined;
  const targetKind = targetStep?.type ?? "canvas";
  const uri = tool.uri ?? (isMcp(tool) || tool.kind === "tool" ? tool.id : undefined);

  if (tool.kind === "model") {
    const modelRoute = tool.modelRoute ?? tool.id;
    if (tool.availability === "needs-config") {
      return result(
        "blocked",
        "model.needs_provider_key",
        DROP_COMPAT_TEMPLATES.modelNeedsKey,
        [modelRoute],
        [OPEN_SETTINGS, CANCEL],
      );
    }
    if (tool.availability === "disabled") {
      return result(
        "blocked",
        "model.disabled",
        DROP_COMPAT_TEMPLATES.modelDisabled,
        [modelRoute],
        [OPEN_SETTINGS, CANCEL],
      );
    }
    if (!targetStep) return ok("model.ok");
    if (!isLlmNode(targetStep)) {
      return result(
        "blocked",
        "model.on_non_llm",
        DROP_COMPAT_TEMPLATES.modelOnNonLlm,
        [targetKind],
        [
          { ...ADD_AFTER, id: "add-after", label: "在节点后新建 LLM 分支" },
          ADD_SOLO,
          CANCEL,
        ],
      );
    }
    const role = targetStep.role ?? targetStep.capability ?? "";
    if (role && !tagsCoverRole(tool, role)) {
      return result(
        "warn",
        "model.capability_mismatch",
        DROP_COMPAT_TEMPLATES.modelCapabilityMismatch,
        [role],
        [KEEP, OPEN_MACHINE, CANCEL],
      );
    }
    const domain = targetStep.domain ?? workflowDomain;
    if (
      domain &&
      domain !== "mixed" &&
      !tool.domainIds.includes(domain) &&
      !tool.domainIds.includes("general")
    ) {
      return result(
        "warn",
        "model.domain_mismatch",
        DROP_COMPAT_TEMPLATES.modelDomainMismatch,
        [domain],
        [KEEP, CANCEL],
      );
    }
    return ok("model.ok");
  }

  if (tool.kind === "skill") {
    if (tool.availability === "disabled") {
      return result(
        "warn",
        "skill.disabled",
        DROP_COMPAT_TEMPLATES.skillDisabled,
        [tool.title],
        [KEEP, OPEN_SETTINGS, CANCEL],
      );
    }
    return ok("skill.ok");
  }

  if (tool.kind === "knowledge") {
    return ok("tool.ok");
  }

  if (isNotifier(tool) && tool.availability === "needs-config") {
    return result(
      "blocked",
      "notifier.unconfigured",
      DROP_COMPAT_TEMPLATES.notifierUnconfigured,
      [],
      [OPEN_MACHINE, CANCEL],
    );
  }

  if (isMcp(tool) && tool.availability === "disabled") {
    return result(
      "warn",
      "tool.mcp_disabled",
      DROP_COMPAT_TEMPLATES.mcpDisabled,
      [tool.title],
      [KEEP, OPEN_SETTINGS, CANCEL],
    );
  }

  if (targetStep && isLlmNode(targetStep)) {
    return result(
      "blocked",
      "tool.on_llm",
      DROP_COMPAT_TEMPLATES.toolOnLlm,
      [],
      [ADD_AFTER, ADD_SOLO, CANCEL],
    );
  }

  if (hasDuplicate(tool, steps)) {
    return result(
      "warn",
      "tool.duplicate",
      DROP_COMPAT_TEMPLATES.duplicate,
      [tool.title],
      [KEEP, ADD_SOLO, CANCEL],
    );
  }

  if (entryKindNeedsGrant(tool) && uri && input.isGranted && !input.isGranted(uri)) {
    return result(
      "warn",
      "tool.mcp_ungranted",
      DROP_COMPAT_TEMPLATES.mcpUngranted,
      [uri],
      [{ ...GRANT, uri }, KEEP, CANCEL],
    );
  }

  if (
    entryKindNeedsGrant(tool) &&
    uri &&
    input.declaredGrantUris &&
    !input.declaredGrantUris.some((pattern) => matchesGrant(pattern, uri))
  ) {
    return result(
      "warn",
      "tool.mcp_ungranted",
      DROP_COMPAT_TEMPLATES.mcpUngranted,
      [uri],
      [{ ...GRANT, uri }, KEEP, CANCEL],
    );
  }

  if (isMcp(tool) && (tool.operations?.length ?? 0) === 0) {
    return result(
      "warn",
      "tool.missing_operation",
      DROP_COMPAT_TEMPLATES.missingOperation,
      [],
      [ADD_AND_FOCUS, CANCEL],
    );
  }

  return ok("tool.ok");
}

/** 抑制键：规则码 + 工具类型 + 目标类型；同种情况只抑制弹窗，不抑制拦截。 */
export function dropSuppressionKey(
  code: DropCompatCode,
  toolKind: string,
  targetKind: string,
): string {
  return `${code}|${toolKind}|${targetKind}`;
}

export function dropTargetKind(target?: DropTarget): string {
  return target?.kind === "node" ? target.step.type : "canvas";
}
