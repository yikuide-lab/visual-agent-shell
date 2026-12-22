/**
 * 工作流启动前校验（preflight）：先概念工作流（CWF），再物理工作流（PWF 绑定解析）。
 * 纯函数，供 store.assertWorkflowLaunchReady（所有启动入口）与单测使用；渲染层弹窗展示报告并引导修复。
 */
import * as YAML from "yaml";
import {
  LLM_STEP_TYPES,
  describePhysicalStep,
  extractConceptualSteps,
} from "../shared/workflow-cdm";
import { bindingModelCandidates } from "../shared/workflow-settings";
import type { WorkflowSettings } from "../shared/workflow-settings";
import type { WorkflowCatalogSnapshot } from "../shared/workflow-catalog";
import { findMissingWorkflowRoles } from "../shared/workflow-role-validate";
import { rawReason, type ReasonParam, type ReasonPart } from "../shared/route-suggest";
import { validateWorkflowYamlLive } from "./workflow-live-validate";
import { preflightResourceGrants, parseWorkflowGrants, type PreflightResourceGrantsOptions } from "./workflow-grant-preflight";
import { matchesGrant, parseResourceURI } from "../shared/resource-registry";
import type { ManagedGrantPolicy, ResourceGrantLayer } from "../shared/resource-grants";

export interface WorkflowPreflightIssue {
  phase: "concept" | "physical";
  path: string;
  /** 未本地化中文原文（兼容/日志）；UI 优先渲染 `messageParts` */
  message: string;
  /** 结构化（可本地化）诊断文案；渲染处用 renderReasonParts(parts, t) */
  messageParts?: ReasonPart[];
  severity: "error" | "warning";
  stepId?: string;
}

/**
 * 物理阶段诊断文案模板（i18n 键，简体中文源；`{n}` 由 renderReasonParts 填充）。
 * 因拼接串包 t() 命中不了词条，故改为「模板 + 参数」交给渲染端本地化。
 */
export const PREFLIGHT_TEMPLATES = {
  /** {0}=能力 {1}=role；后接 boundPair /「无」片段 */
  unboundCapability: "能力「{0}」未绑定模型路由（role={1}）。已绑定：",
  /** {0}=能力；后接 boundPair /「无」片段（步骤未写 role） */
  unboundCapabilityNoRole: "能力「{0}」未绑定模型路由（role 未写）。已绑定：",
  /** {0}=capability {1}=provider/model */
  boundPair: "{0}→{1}",
  /** {0}=role {1}=回落到的能力 {2}=路由 */
  roleUnbound: "步骤 role「{0}」未绑定模型，当前回落到能力「{1}」→ {2}",
  /** {0}=roleId */
  roleMissingInCatalog: "角色「{0}」不在目录中；可在设计器点「验证角色」创建到本机",
  /** {0}=资源 URI */
  grantUndeclared: "资源「{0}」未在 spec.grants 声明；运行前可能被授权层拦截",
  /** {0}=步骤 id */
  useOperationMissing: "use 步骤「{0}」缺少 with.operation；调用前请选择操作",
  /** {0}=步骤 id {1}=资源 URI */
  useResourceInvalid: "use 步骤「{0}」的 resource「{1}」不是合法 URI",
} as const;

/** 资源授权阶段的参数（供 `preflightWorkflow` 透传；缺省 = 不做资源授权检查）。 */
export interface PreflightGrantOptions extends PreflightResourceGrantsOptions {
  layers: readonly ResourceGrantLayer[];
  managed?: ManagedGrantPolicy | null;
}

export interface WorkflowPreflightReport {
  /** 无 error 级问题（warning 不阻断启动） */
  ok: boolean;
  conceptOk: boolean;
  /** 概念失败时跳过物理校验，记 false */
  physicalOk: boolean;
  issues: WorkflowPreflightIssue[];
}

export function preflightWorkflow(
  yaml: string,
  wfSettings?: WorkflowSettings,
  catalog?: WorkflowCatalogSnapshot | null,
  grants?: PreflightGrantOptions,
): WorkflowPreflightReport {
  const issues: WorkflowPreflightIssue[] = [];

  // —— 概念阶段：引擎结构校验（name/deps/环/步骤字段） ——
  const live = validateWorkflowYamlLive(yaml);
  for (const i of live.issues) {
    issues.push({
      phase: "concept",
      path: i.path,
      message: i.message,
      ...(i.messageParts?.length ? { messageParts: i.messageParts } : {}),
      severity: i.severity,
      stepId: i.stepId,
    });
  }
  let conceptOk = !live.parseError && !live.issues.some((i) => i.severity === "error");
  if (!conceptOk) {
    return { ok: false, conceptOk: false, physicalOk: false, issues };
  }

  // 资源节点：use 步骤的 operation 与 spec.grants 声明。
  try {
    const steps = extractConceptualSteps(YAML.parse(yaml));
    const declared = (parseWorkflowGrants(yaml) ?? []).map((g) => g.resource);
    for (const step of steps) {
      if (step.type !== "use") continue;
      const action = step.action ?? "invoke";
      const resource = (step.resource ?? "").trim();
      const parsed = parseResourceURI(resource);
      if (!parsed) {
        const parts: ReasonPart[] = [
          { template: PREFLIGHT_TEMPLATES.useResourceInvalid, params: [step.id, resource] },
        ];
        issues.push({
          phase: "concept",
          path: `spec.steps.${step.id}.resource`,
          message: rawReason(parts),
          messageParts: parts,
          severity: "error",
          stepId: step.id,
        });
        conceptOk = false;
        continue;
      }
      // tool / mcp 的 invoke 必须给 operation；agent / workflow 走 with.prompt。
      const needsOperation = parsed.kind === "tool" || parsed.kind === "mcp";
      if (action === "invoke" && needsOperation && !(step.with?.operation ?? "").trim()) {
        const parts: ReasonPart[] = [
          { template: PREFLIGHT_TEMPLATES.useOperationMissing, params: [step.id] },
        ];
        issues.push({
          phase: "concept",
          path: `spec.steps.${step.id}.with.operation`,
          message: rawReason(parts),
          messageParts: parts,
          severity: "error",
          stepId: step.id,
        });
        conceptOk = false;
      }
      if (resource && !declared.some((pattern) => matchesGrant(pattern, resource))) {
        const parts: ReasonPart[] = [
          { template: PREFLIGHT_TEMPLATES.grantUndeclared, params: [resource] },
        ];
        issues.push({
          phase: "concept",
          path: `spec.steps.${step.id}.resource`,
          message: rawReason(parts),
          messageParts: parts,
          severity: "warning",
          stepId: step.id,
        });
      }
    }
  } catch {
    /* 概念阶段已覆盖解析错误；这里防御性跳过 */
  }
  if (!conceptOk) {
    return { ok: false, conceptOk: false, physicalOk: false, issues };
  }

  // —— 资源授权阶段：spec.grants 与分层授权比对 ——
  // 放在物理阶段**之前**：资源都没授，跑路由解析没有意义。
  // 概念阶段不过则不查（YAML 可能压根没 grants 或还没解析成功）。
  if (grants) {
    const res = preflightResourceGrants(yaml, grants);
    for (const i of res.issues) {
      issues.push({
        phase: "concept",
        path: "spec.grants",
        message: i.message,
        messageParts: i.messageParts,
        severity: i.severity,
      });
    }
    if (!res.ok) {
      return { ok: false, conceptOk: false, physicalOk: false, issues };
    }
  }

  // —— 物理阶段：LLM 步骤的能力 → 模型路由解析 ——
  if (!wfSettings) {
    // 旧桥接无 workflowSettingsGet：仅概念校验
    return { ok: true, conceptOk: true, physicalOk: true, issues };
  }
  let parsed: unknown;
  try {
    parsed = YAML.parse(yaml);
  } catch {
    // 概念阶段已覆盖解析错误，这里防御性直通
    return { ok: true, conceptOk: true, physicalOk: true, issues };
  }
  const steps = extractConceptualSteps(parsed);
  let physicalOk = true;
  const boundPairs = (wfSettings.capabilityBindings ?? [])
    .map((b) => ({ cap: b.capability, route: bindingModelCandidates(b)[0] ?? "" }))
    .filter((b) => b.route.includes("/"))
    .slice(0, 12);
  // 绑定清单拆成多条 ReasonPart，由 renderReasonParts 用 t("；") 连接（避免列表内硬编码全角分号）。
  const boundListParts: ReasonPart[] =
    boundPairs.length > 0
      ? boundPairs.map((b) => ({
          template: PREFLIGHT_TEMPLATES.boundPair,
          params: [b.cap, b.route] as ReasonParam[],
        }))
      : [{ template: "无" }];
  for (const step of steps) {
    if (!LLM_STEP_TYPES.has(step.type)) continue;
    const res = describePhysicalStep(step, wfSettings);
    if (res.source === "unbound") {
      physicalOk = false;
      // messageParts 供 UI 本地化；message 保留未翻译原文（日志/兼容）
      const head: ReasonPart = res.stepRole
        ? {
            template: PREFLIGHT_TEMPLATES.unboundCapability,
            params: [res.effectiveCapability, res.stepRole],
          }
        : {
            template: PREFLIGHT_TEMPLATES.unboundCapabilityNoRole,
            params: [res.effectiveCapability],
          };
      const parts: ReasonPart[] = [head, ...boundListParts];
      issues.push({
        phase: "physical",
        path: `spec.steps.${step.id}`,
        message: rawReason(parts),
        messageParts: parts,
        severity: "error",
        stepId: step.id,
      });
      continue;
    }
    if (res.roleUnbound && res.stepRole && res.route) {
      const parts: ReasonPart[] = [
        {
          template: PREFLIGHT_TEMPLATES.roleUnbound,
          params: [res.stepRole, res.effectiveCapability, res.route],
        },
      ];
      issues.push({
        phase: "physical",
        path: `spec.steps.${step.id}.role`,
        message: rawReason(parts),
        messageParts: parts,
        severity: "warning",
        stepId: step.id,
      });
    }
  }
  if (catalog) {
    for (const m of findMissingWorkflowRoles(yaml, catalog)) {
      for (const stepId of m.stepIds) {
        const parts: ReasonPart[] = [
          {
            template: PREFLIGHT_TEMPLATES.roleMissingInCatalog,
            params: [m.roleId],
          },
        ];
        issues.push({
          phase: "physical",
          path: `spec.steps.${stepId}.role`,
          message: rawReason(parts),
          messageParts: parts,
          severity: "warning",
          stepId,
        });
      }
    }
  }
  const ok = issues.every((i) => i.severity !== "error");
  return { ok, conceptOk, physicalOk, issues };
}
