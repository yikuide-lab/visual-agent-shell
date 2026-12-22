import { useMemo } from "react";
import { useStore } from "../store";
import type { KernelId } from "../../shared/protocol";
import {
  hasUsableProvider,
  isRemovedKernelId,
  providerIsUsable,
  resolvePickerKernel,
} from "../../shared/default-kernel";

/**
 * Welcome 与 SessionStarter 共享的「下一会话」内核/模型草稿。
 * - draftKernel=null：跟随活动会话内核，再回落外部 CLI / 可用套餐 llm / 已启用工作流
 * - 手动选型写入 draftKernel，两侧同步
 * - draftLlmModel：下一会话模型（llm 路由或 provider 路由裸 model id）
 */
export function useKernelPickerState(opts?: { hasEnabledWorkflow?: boolean }) {
  const kernels = useStore((s) => s.kernels);
  const settings = useStore((s) => s.settings);
  const draftKernel = useStore((s) => s.draftKernel);
  const draftLlmModel = useStore((s) => s.draftLlmModel);
  const setDraftKernel = useStore((s) => s.setDraftKernel);
  const setDraftLlmModel = useStore((s) => s.setDraftLlmModel);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const activeKernel = useStore((s) =>
    activeSessionId ? s.sessions[activeSessionId]?.meta.kernel : undefined,
  );

  const available = useMemo(
    () => kernels.filter((k) => k.available),
    [kernels],
  );

  const fallbackKernel: KernelId | null = resolvePickerKernel({
    kernels,
    settingsDefault: settings?.defaultKernel,
    hasUsableProvider: hasUsableProvider(settings?.providers),
    hasEnabledWorkflow: opts?.hasEnabledWorkflow,
  });

  const followKernel =
    activeKernel &&
    !isRemovedKernelId(activeKernel) &&
    available.some((k) => k.kernel === activeKernel)
      ? activeKernel
      : null;

  const kernel: KernelId | null =
    draftKernel && available.some((k) => k.kernel === draftKernel)
      ? draftKernel
      : (followKernel ?? fallbackKernel);

  const llmRoutes = useMemo(() => {
    const out: { id: string; label: string }[] = [];
    for (const entry of Object.values(settings?.providers ?? {})) {
      if (!providerIsUsable(entry)) continue;
      const ids = Object.keys(entry.models ?? {}).filter(
        (id) => entry.models?.[id]?.enabled !== false,
      );
      if (
        entry.defaultModelId &&
        entry.models?.[entry.defaultModelId]?.enabled !== false &&
        !ids.includes(entry.defaultModelId)
      ) {
        ids.unshift(entry.defaultModelId);
      }
      for (const id of ids) {
        out.push({ id: `${entry.id}/${id}`, label: `${entry.name} / ${id}` });
      }
    }
    return out;
  }, [settings?.providers]);

  /** 下一会话模型草稿（不经 llmRoutes 过滤；llm 座舱自行校验路由表） */
  const model = draftLlmModel;

  const llmModel =
    draftLlmModel && llmRoutes.some((r) => r.id === draftLlmModel)
      ? draftLlmModel
      : (llmRoutes[0]?.id ?? "");

  return {
    kernels,
    available,
    kernel,
    setKernel: (k: KernelId) => setDraftKernel(k),
    clearKernelDraft: () => setDraftKernel(null),
    /** provider 路由 / 通用下一会话模型 */
    model,
    setModel: (m: string) => setDraftLlmModel(m),
    /** 仅 llm 内核：收敛到合法 providerId/modelId */
    llmModel,
    setLlmModel: (m: string) => setDraftLlmModel(m),
    llmRoutes,
    defaultKernel: settings?.defaultKernel,
    isFollowingSession: draftKernel === null && followKernel !== null,
  };
}
