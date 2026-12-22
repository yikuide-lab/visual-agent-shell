/**
 * 套餐/路由组变更后，刷新活会话适配器内的模型目录并重发 session.config。
 * 不热换进程 Key/Base URL。
 */
import {
  catalogModelsForKernel,
  kernelUsesSettingsModelCatalog,
} from "../shared/model-catalog";
import type { Settings } from "../shared/settings";
import { defaultWorkflowSettings } from "../shared/workflow-settings";
import type { SessionManager } from "./session-manager";
import { buildWorkflowLlmRoutes, serializeWorkflowLlmRoutes } from "./workflow-llm";

export function refreshLiveSessionProviderCatalogs(
  sessions: SessionManager,
  settings: Settings,
): void {
  for (const item of sessions.list()) {
    const adapter = sessions.get(item.sessionId);
    if (!adapter?.refreshProviderCatalog) continue;
    if (!kernelUsesSettingsModelCatalog(adapter.kernel)) continue;
    const catalogModels = catalogModelsForKernel(adapter.kernel, settings);
    if (adapter.kernel === "llm") {
      const routes = buildWorkflowLlmRoutes(settings.providers, defaultWorkflowSettings(), {
        routeGroups: settings.routeGroups,
      costBias: settings.ui?.modelCostBias,
      });
      adapter.refreshProviderCatalog({
        catalogModels,
        routesJson: serializeWorkflowLlmRoutes(routes),
      });
    } else {
      adapter.refreshProviderCatalog({ catalogModels });
    }
  }
}
