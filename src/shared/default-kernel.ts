import type { KernelId } from "./protocol";
import type { ProviderEntry } from "./providers";

/**
 * 冷启动 / 直连模型「可用套餐」：已启用且有 Base URL。
 * API Key 可选——本机 / 局域网 OpenAI 兼容网关（如 qwen4-local）通常无 Key；
 * 有 Key 时仍照常注入 Authorization。
 */
export function providerIsUsable(entry: ProviderEntry | undefined): boolean {
  const base = entry?.options?.baseURL?.trim();
  return !!(entry?.enabled && base);
}

export function hasUsableProvider(
  providers: Record<string, ProviderEntry> | undefined,
): boolean {
  return Object.values(providers ?? {}).some((entry) => providerIsUsable(entry));
}

/** 外部 CLI：已探测可用，且不是 workflow、llm。 */
export function isExternalCliKernel(kernel: string): boolean {
  return kernel !== "workflow" && kernel !== "llm";
}

/** 已移除的产品内核 id（历史会话 / 旧 settings 可能残留）。 */
export function isRemovedKernelId(kernel: string): boolean {
  return kernel === "mock" || kernel === "mock-workflow";
}

/**
 * 下一会话内核回落。
 * 已保存且当前可用的默认优先（workflow 仅在已知没有已启用工作流时让出）。
 * 否则：外部 CLI 列表第一项 → 有可用套餐则 llm → 有已启用工作流且 workflow 可用则 workflow → 不预选。
 */
export function resolvePickerKernel(args: {
  kernels: readonly { kernel: string; available: boolean }[];
  settingsDefault?: string | null;
  hasUsableProvider: boolean;
  /**
   * true/false：工作流列表已有结论。
   * undefined：列表未知，不把 workflow 当作回落，但保留用户已保存且可用的 workflow。
   */
  hasEnabledWorkflow?: boolean;
}): KernelId | null {
  const available = (kernel: string): boolean =>
    args.kernels.some((k) => k.kernel === kernel && k.available);

  const stored = args.settingsDefault ?? "";
  const storedOk =
    !!stored &&
    !isRemovedKernelId(stored) &&
    available(stored) &&
    (stored !== "workflow" || args.hasEnabledWorkflow !== false) &&
    // llm 需有可用套餐，否则让出给外部 CLI / 工作流回落
    (stored !== "llm" || args.hasUsableProvider);

  if (storedOk) return stored as KernelId;

  const external = args.kernels.find((k) => k.available && isExternalCliKernel(k.kernel));
  if (external) return external.kernel as KernelId;
  if (args.hasUsableProvider && available("llm")) return "llm";
  if (args.hasEnabledWorkflow === true && available("workflow")) return "workflow";
  return null;
}

/**
 * 强制回落：picker 结论 → 否则 `"llm"`（内置、无需 CLI）。
 * 用于 createSession / 快捷入口等不能接受 null 的路径。
 */
export function resolveFallbackKernel(args: {
  kernels: readonly { kernel: string; available: boolean }[];
  settingsDefault?: string | null;
  hasUsableProvider?: boolean;
  hasEnabledWorkflow?: boolean;
}): KernelId {
  return (
    resolvePickerKernel({
      kernels: args.kernels,
      settingsDefault: args.settingsDefault,
      hasUsableProvider: args.hasUsableProvider ?? true,
      hasEnabledWorkflow: args.hasEnabledWorkflow,
    }) ?? "llm"
  );
}
