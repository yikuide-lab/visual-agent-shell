/** @deprecated 逻辑已迁至 shared/model-catalog；此处保留 re-export 供主进程既有 import。 */
export {
  CLAUDE_MODEL_FAMILIES,
  catalogModelsForKernel,
  kernelUsesSettingsModelCatalog,
  providerRouteModels,
  isProviderRoute,
  isForeignProviderRoute,
} from "../../shared/model-catalog";
