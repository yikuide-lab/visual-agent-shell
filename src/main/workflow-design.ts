/**
 * AI 辅助设计：自然语言 → 概念工作流 YAML（capability CWF，不写物理 model）。
 */
import * as YAML from "yaml";
import type { ProviderEntry } from "../shared/providers";
import {
  buildPricingContextLines,
  designCostBiasInstruction,
  type DesignCostBias,
} from "../shared/model-pricing";
import { findDisconnectedWorkflowSteps } from "../shared/workflow-canvas";
import {
  coerceWorkflowLlmRoute,
  completeWorkflowLlm,
  pickWorkflowLlmRoute,
  type WorkflowLlmRoute,
} from "./workflow-llm";

export const VAS_DESIGN_SYSTEM = `You are a workflow designer for Visual Agent Shell.
Output exactly one Workflow YAML document and nothing else.
No markdown fences, no commentary.

Hard requirements:
- apiVersion: workflow-wise/v1
- kind: Workflow
- metadata.name: lowercase [a-z0-9-]+, length <= 63
- spec.steps: non-empty array
- Each step needs id ([a-z0-9-]+) and type in: script, task, llm, approval, sub_workflow
- script steps need run
- llm steps need prompt
- approval steps need question and options (array)
- Use deps: [step-id, ...] for ordering; no cycles
- Connectivity (critical): the step graph MUST be a single weakly connected DAG
  (one component; no isolated / orphan nodes with zero edges).
  Multiple roots are OK when they fan-in (e.g. a||b → join). Prefer a clear
  spine or fan-in/fan-out ending in one terminal. Never leave steps unreachable
  from the rest of the graph.
- Prefer 3–8 steps unless the user asks otherwise
- When modifying, keep metadata.name unless the user asks to rename

Conceptual vs physical routing (CWF / PWF):
- NEVER put provider ids, model ids, or vendor product names in step.prompt
- NEVER set step.model (physical). Runtime binds capability → provider/model on this machine.
- Use step.capability for conceptual LLM routing: coding | review | analysis | writing | general
- Use step.role only for persona identity
- Document-producing flows: add a terminal llm step with capability: writing that merges upstream markdown

Example:
apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: example-review
  title: Example Review
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      role: router
      prompt: Plan the work for $PROBLEM
    - id: implement
      type: task
      capability: coding
      deps: [plan]
    - id: summarize
      type: llm
      capability: writing
      deps: [implement]
      prompt: Merge upstream outputs into one markdown report.
    - id: approve
      type: approval
      deps: [summarize]
      question: Accept the report?
      options: [approved, rejected]
      pass: [approved]
`;

export function stripFence(text: string): string {
  const trimmed = text.trim();
  const m = trimmed.match(/^```(?:ya?ml)?\s*\n([\s\S]*?)\n```$/i);
  return (m ? m[1] : trimmed).trim();
}

/** 拼装辅助设计 user 消息（供单测与 designWorkflowYaml）。 */
export function composeWorkflowDesignUserMessage(args: {
  prompt: string;
  yaml?: string;
  mode?: "create" | "modify";
  routes: Record<string, WorkflowLlmRoute>;
  costBias?: DesignCostBias;
  providers?: Record<string, ProviderEntry>;
}): string {
  const mode = args.mode ?? (args.yaml?.trim() ? "modify" : "create");
  const costBias: DesignCostBias = args.costBias ?? "balanced";
  const available = Object.keys(args.routes)
    .filter((k) => k && k !== "__default__")
    .slice(0, 48)
    .join(", ");
  const inventory = available
    ? `\n\nAvailable capability/model routes on this machine (use step.capability from this list; NEVER invent vendor model ids): ${available}`
    : "";
  const priceLines = buildPricingContextLines(args.providers);
  const pricingBlock = priceLines.length
    ? `\n\nLocal model list prices (USD/1M tokens; cached public rates; NOT for billing):\n${priceLines.join("\n")}`
    : "";
  const costBlock = `\n\n${designCostBiasInstruction(costBias)}`;
  return (
    (mode === "modify" && args.yaml?.trim()
      ? `Modify this conceptual workflow according to the request.\n\nCurrent YAML:\n${args.yaml}\n\nRequest:\n${args.prompt}`
      : `Create a conceptual workflow for:\n${args.prompt}`) +
    inventory +
    pricingBlock +
    costBlock
  );
}

export async function designWorkflowYaml(args: {
  prompt: string;
  yaml?: string;
  mode?: "create" | "modify";
  routes: Record<string, WorkflowLlmRoute>;
  capability?: string;
  /** 显式 provider/model；优先于 capability 回落 */
  model?: string;
  maxTokens?: number;
  /** 成本偏向；默认 balanced */
  costBias?: DesignCostBias;
  /** 本机套餐（注入公开标价摘要；不作计费） */
  providers?: Record<string, ProviderEntry>;
}): Promise<{
  ok: boolean;
  yaml?: string;
  error?: string;
  model?: string;
  validation?: { ok: boolean; errors: { path: string; message: string }[] };
}> {
  const mode = args.mode ?? (args.yaml?.trim() ? "modify" : "create");
  const explicitModel =
    typeof args.model === "string" && args.model.includes("/") ? args.model.trim() : "";
  let route: WorkflowLlmRoute | undefined;
  if (explicitModel) {
    // 用户显式选模：严格匹配，不回落 __default__ / capability
    const hit = args.routes[explicitModel.toLowerCase()] ?? args.routes[explicitModel];
    route = hit ? coerceWorkflowLlmRoute(hit) : undefined;
    if (!route) {
      return {
        ok: false,
        error: `所选诊断模型不可用：${explicitModel}。请换一个启用套餐中的模型。`,
      };
    }
  } else {
    route = pickWorkflowLlmRoute(args.routes, { capability: args.capability });
  }
  if (!route) {
    return {
      ok: false,
      error: "没有可用的设计模型。请先在设置中绑定概念能力到物理模型。",
    };
  }
  const usedModel = route.route || (route.key.includes("/") ? route.key : route.model);

  const user = composeWorkflowDesignUserMessage({
    prompt: args.prompt,
    yaml: args.yaml,
    mode,
    routes: args.routes,
    costBias: args.costBias,
    providers: args.providers,
  });

  const result = await completeWorkflowLlm(route, `${VAS_DESIGN_SYSTEM}\n\n${user}`, {
    maxTokens: args.maxTokens ?? 8192,
  });
  if (!result.ok) return { ok: false, error: result.error, model: usedModel };

  const yaml = stripFence(result.text);
  try {
    const parsed = YAML.parse(yaml);
    if (!parsed || typeof parsed !== "object") {
      return { ok: false, error: "生成结果不是 YAML 对象", model: usedModel };
    }
    const rec = parsed as Record<string, unknown>;
    const steps = (rec.spec as { steps?: unknown } | undefined)?.steps;
    const errors: { path: string; message: string }[] = [];
    if (rec.apiVersion !== "workflow-wise/v1") {
      errors.push({ path: "apiVersion", message: "应为 workflow-wise/v1" });
    }
    if (!Array.isArray(steps) || steps.length === 0) {
      errors.push({ path: "spec.steps", message: "需要非空步骤列表" });
    } else {
      const normalized = steps
        .filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && !Array.isArray(s))
        .map((s) => ({
          id: typeof s.id === "string" ? s.id : "",
          deps: Array.isArray(s.deps)
            ? s.deps.filter((d): d is string => typeof d === "string")
            : [],
        }))
        .filter((s) => s.id);
      const disconnected = findDisconnectedWorkflowSteps(normalized);
      if (disconnected.length) {
        errors.push({
          path: "spec.steps",
          message: `存在未连通步骤（孤立节点）：${disconnected.join(", ")}；请用 deps 连成单一弱连通 DAG（允许多根 fan-in）`,
        });
      }
    }
    return {
      ok: true,
      yaml,
      model: usedModel,
      validation: { ok: errors.length === 0, errors },
    };
  } catch (err) {
    return {
      ok: false,
      error: `生成 YAML 无法解析：${String((err as Error)?.message ?? err)}`,
      model: usedModel,
    };
  }
}
