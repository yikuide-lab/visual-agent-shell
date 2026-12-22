/**
 * 主进程：经 OpenAI 兼容 Host LLM 做问题难度分类（JEV）。
 */

import type { Settings } from "../shared/settings";
import {
  buildJevClassifyPrompt,
  parseJevDifficultyResponse,
} from "../shared/jev-classify";
import type { DifficultyTier } from "../shared/workflow-settings";
import { defaultWorkflowSettings, type WorkflowSettings } from "../shared/workflow-settings";
import {
  buildWorkflowLlmRoutes,
  completeWorkflowLlm,
  pickWorkflowLlmRoute,
} from "./workflow-llm";
import { loadWorkflowSettings } from "./workflow-settings";

export type ClassifyDifficultyResult =
  | { ok: true; difficulty: DifficultyTier; source: "jev" | "fallback" }
  | { ok: false; error: string };

export async function classifyDifficultyWithJev(args: {
  text: string;
  model?: string;
  settings: Settings;
  userDataPath: string;
  /** 测试注入 */
  complete?: typeof completeWorkflowLlm;
  loadWf?: (userData: string) => WorkflowSettings;
}): Promise<ClassifyDifficultyResult> {
  const text = typeof args.text === "string" ? args.text.trim() : "";
  if (!text) return { ok: false, error: "问题文本为空" };

  const clf = args.settings.intentRoutes?.classifier;
  const model =
    (typeof args.model === "string" && args.model.includes("/")
      ? args.model.trim()
      : "") ||
    (clf?.model?.includes("/") ? clf.model.trim() : "");
  if (!model) return { ok: false, error: "未配置 JEV 分类模型" };

  const loadWf = args.loadWf ?? loadWorkflowSettings;
  const wf = loadWf(args.userDataPath) ?? defaultWorkflowSettings();
  const routes = buildWorkflowLlmRoutes(args.settings.providers ?? {}, wf, {
    routeGroups: args.settings.routeGroups,
      costBias: args.settings.ui?.modelCostBias,
  });
  const route = pickWorkflowLlmRoute(routes, { model });
  if (!route) {
    return { ok: false, error: `找不到模型路由：${model}` };
  }
  if (route.kind !== "openai-compatible") {
    return { ok: false, error: "JEV 分类器须为 openai-compatible 路由" };
  }

  const complete = args.complete ?? completeWorkflowLlm;
  const prompt = buildJevClassifyPrompt(text);
  const result = await complete(route, prompt, { maxTokens: 64 });
  if (!result.ok) {
    return { ok: false, error: result.error || "JEV 调用失败" };
  }
  const difficulty = parseJevDifficultyResponse(result.text ?? "");
  if (!difficulty) {
    return { ok: false, error: "JEV 返回无法解析为难度档" };
  }
  return { ok: true, difficulty, source: "jev" };
}
