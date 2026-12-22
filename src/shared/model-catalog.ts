import type { KernelId, ModelInfo } from "./protocol";
import type { Settings } from "./settings";
import { providerIsUsable } from "./default-kernel";
import { knownModelContextWindow } from "./providers";

/** Claude Code CLI 无 list-models API；用已知模型族 + 当前/绑定模型。 */
export const CLAUDE_MODEL_FAMILIES: ModelInfo[] = [
  { id: "sonnet", name: "Claude Sonnet" },
  { id: "opus", name: "Claude Opus" },
  { id: "haiku", name: "Claude Haiku" },
];

function providerKindMatches(kernel: KernelId, kind: string | undefined): boolean {
  if (kernel === "claude") return kind === "anthropic";
  if (kernel === "codex" || kernel === "gemini" || kernel === "qwen") {
    return kind === "openai-compatible";
  }
  return true;
}

function providerModels(settings: Settings, kernel: KernelId): ModelInfo[] {
  const providerId = settings.kernels?.[kernel]?.provider;
  const entry = providerId ? settings.providers?.[providerId] : undefined;
  if (!entry?.enabled || !providerKindMatches(kernel, entry.kind)) return [];
  return Object.entries(entry.models ?? {})
    .filter(([, info]) => info?.enabled !== false)
    .map(([id, info]) => ({
      id,
      name: id,
      // 已存值（手填或探活写入）优先；缺省回落到常见型号兜底表
      contextWindow: info.limit?.context ?? knownModelContextWindow(id),
    }));
}

function expandEntryRoutes(
  entry: NonNullable<Settings["providers"]>[string],
): ModelInfo[] {
  const modelIds = Object.keys(entry.models ?? {}).filter(
    (id) => entry.models?.[id]?.enabled !== false,
  );
  if (
    entry.defaultModelId &&
    entry.models?.[entry.defaultModelId]?.enabled !== false &&
    !modelIds.includes(entry.defaultModelId)
  ) {
    modelIds.unshift(entry.defaultModelId);
  }
  return modelIds.map((id) => ({
    id: `${entry.id}/${id}`,
    name: `${entry.name} / ${id}`,
    contextWindow: entry.models?.[id]?.limit?.context ?? knownModelContextWindow(id),
  }));
}

/** 全部已启用套餐的 providerId/modelId 路由（仅 llm 直连内核）。 */
export function providerRouteModels(settings: Settings): ModelInfo[] {
  const routes: ModelInfo[] = [];
  for (const entry of Object.values(settings.providers ?? {})) {
    if (!providerIsUsable(entry)) continue;
    routes.push(...expandEntryRoutes(entry));
  }
  return routes;
}

/**
 * 内核绑定套餐的 providerId/modelId 路由（pi 等）。
 * 未绑定 / 套餐不可用 → 空表（UI 提示去绑定或配置）。
 */
export function boundProviderRouteModels(settings: Settings, kernel: KernelId): ModelInfo[] {
  const providerId = settings.kernels?.[kernel]?.provider;
  if (!providerId) return [];
  const entry = settings.providers?.[providerId];
  if (!providerIsUsable(entry)) return [];
  if (!providerKindMatches(kernel, entry.kind)) return [];
  return expandEntryRoutes(entry);
}

function mergeModels(primary: ModelInfo[], extra: ModelInfo[]): ModelInfo[] {
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const m of [...primary, ...extra]) {
    if (!m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

/**
 * 校验模型标识是否属于设置中的 provider 路由或 builtin provider 模板路由。
 */
export function isProviderRoute(model: string | undefined, settings?: Settings): boolean {
  if (!model) return false;
  if (model.startsWith("builtin:")) return true;
  if (settings?.providers) {
    const keys = Object.keys(settings.providers);
    return keys.some((k) => model === k || model.startsWith(`${k}/`));
  }
  return false;
}

/**
 * 判定模型路由对指定内核是否属于异构错配路由。
 * - llm 内核：消费所有已启用的 provider 路由，永不视为 foreign。
 * - pi 内核：若未绑定则回退全量路由，若绑定特定 provider 则其它 provider 视为 foreign。
 * - 其余内核（opencode/kimi/dsh/claude/codex 等）：所有 provider 路由均属 foreign。
 */
export function isForeignProviderRoute(
  kernel: KernelId,
  model: string | undefined,
  settings?: Settings,
): boolean {
  if (!model) return false;
  if (kernel === "llm") return false;
  if (kernel === "pi") {
    if (!settings) return false;
    const bound = settings.kernels?.pi?.provider?.trim();
    if (!bound) return false;
    return isProviderRoute(model, settings) && !model.startsWith(`${bound}/`) && model !== bound;
  }
  return isProviderRoute(model, settings);
}

/**
 * 模型列表以 settings.providers 为权威来源的内核（非进程 list-models）。
 * 会话座位弹层 / 套餐变更刷新应对这些内核跟 settings，而不是冻住的 session.models。
 */
export function kernelUsesSettingsModelCatalog(kernel: KernelId): boolean {
  return (
    kernel === "llm" ||
    kernel === "claude" ||
    kernel === "codex" ||
    kernel === "gemini" ||
    kernel === "qwen"
  );
}

/**
 * claude：模型族常量表 ∪ 绑定套餐 ∪ 当前模型。
 * codex/gemini/qwen：绑定 provider 的 models 表 ∪ 当前模型。
 * llm：全部已启用 provider 的 providerId/modelId 路由。
 * pi：若已绑定 `kernels.pi.provider` → 仅该套餐路由；未绑定 → 回退全部可用路由（与 llm 同形），
 *     避免设置未绑定时评审/欢迎页模型列表空白。绑定是可选收窄，不是硬门槛。
 * 其余（kimi/opencode/自定义等）：无静态目录，仅回填当前模型（会话内 list-models 覆盖）。
 */
export function catalogModelsForKernel(
  kernel: KernelId,
  settings: Settings,
  currentModel?: string,
  /** 运行中内核上报的 models（session.config）；优先于静态目录，支持实时刷新 */
  liveModels?: ModelInfo[],
): ModelInfo[] {
  // 错配到非直连内核的 provider 路由（如 builtin:opencode-go-messages/... 或 custom-prov/... 渗漏）不作为回填项
  const foreign = isForeignProviderRoute(kernel, currentModel, settings);
  const current: ModelInfo[] = currentModel && !foreign ? [{ id: currentModel }] : [];
  const catalog: ModelInfo[] = [];
  if (kernel === "claude") {
    catalog.push(...CLAUDE_MODEL_FAMILIES, ...providerModels(settings, kernel));
  } else if (kernel === "codex" || kernel === "gemini" || kernel === "qwen") {
    catalog.push(...providerModels(settings, kernel));
  } else if (kernel === "llm") {
    catalog.push(...providerRouteModels(settings));
  } else if (kernel === "pi") {
    const boundId = settings.kernels?.[kernel]?.provider?.trim();
    catalog.push(
      ...(boundId ? boundProviderRouteModels(settings, kernel) : providerRouteModels(settings)),
    );
  }
  // live 在前：用户看到的是内核实际可用的模型；静态目录只作回退。
  return mergeModels(mergeModels(liveModels ?? [], catalog), current);
}
