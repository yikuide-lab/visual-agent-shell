/**
 * 主进程：自由流节流关键节点 → review 路由 Host LLM 一次性审核（无工具）。
 */

import type { Settings } from "../shared/settings";
import {
  buildFreeFlowThrottleReviewUserPrompt,
  FREE_FLOW_THROTTLE_REVIEW_SYSTEM,
  resolveFreeFlowThrottleReviewRoute,
  type FreeFlowThrottleKind,
} from "../shared/workflow-free-flow-throttle";
import { defaultWorkflowSettings, type WorkflowSettings } from "../shared/workflow-settings";
import {
  buildWorkflowLlmRoutes,
  completeWorkflowLlm,
  pickWorkflowLlmRoute,
  type WorkflowLlmRoute,
} from "./workflow-llm";
import { loadWorkflowSettings } from "./workflow-settings";

export type FreeFlowThrottleReviewResult =
  | { ok: true; text: string; route: string }
  | { ok: false; error: string };

function firstRouteKey(routes: Record<string, WorkflowLlmRoute>): string | undefined {
  for (const key of Object.keys(routes)) {
    if (key.includes("/")) return key;
  }
  return Object.keys(routes)[0];
}

export async function runFreeFlowThrottleReview(args: {
  kind: FreeFlowThrottleKind;
  excerpt: string;
  /** 可选显式 provider/model；否则从 routeBindings.review 解析 */
  model?: string;
  settings: Settings;
  userDataPath: string;
  complete?: typeof completeWorkflowLlm;
  loadWf?: (userData: string) => WorkflowSettings;
}): Promise<FreeFlowThrottleReviewResult> {
  const excerpt = typeof args.excerpt === "string" ? args.excerpt.trim() : "";
  if (!excerpt) return { ok: false, error: "审核摘录为空" };
  const kind: FreeFlowThrottleKind = args.kind === "stage" ? "stage" : "plan";

  const loadWf = args.loadWf ?? loadWorkflowSettings;
  const wf = loadWf(args.userDataPath) ?? defaultWorkflowSettings();
  const routes = buildWorkflowLlmRoutes(args.settings.providers ?? {}, wf, {
    routeGroups: args.settings.routeGroups,
      costBias: args.settings.ui?.modelCostBias,
  });

  const preferred =
    (typeof args.model === "string" && args.model.includes("/") ? args.model.trim() : "") ||
    resolveFreeFlowThrottleReviewRoute(wf.routeBindings) ||
    firstRouteKey(routes);

  if (!preferred) {
    return { ok: false, error: "无可用审核模型路由（请配置 review 角色绑定或启用套餐）" };
  }

  const route = pickWorkflowLlmRoute(routes, { model: preferred });
  if (!route) {
    return { ok: false, error: `找不到模型路由：${preferred}` };
  }

  const complete = args.complete ?? completeWorkflowLlm;
  const user = buildFreeFlowThrottleReviewUserPrompt(kind, excerpt);
  const result = await complete(route, user, {
    maxTokens: 800,
    messages: [
      { role: "system", content: FREE_FLOW_THROTTLE_REVIEW_SYSTEM },
      { role: "user", content: user },
    ],
  });
  if (!result.ok) {
    return { ok: false, error: result.error || "审核调用失败" };
  }
  const text = (result.text ?? "").trim();
  if (!text) return { ok: false, error: "审核模型返回空正文" };
  return { ok: true, text: text.slice(0, 4000), route: preferred };
}
