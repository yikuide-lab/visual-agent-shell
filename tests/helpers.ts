import type { Settings } from "../src/shared/settings";

/** 测试用默认设置（与主进程 DEFAULTS 保持同构）。 */
export const DEFAULT_SETTINGS_FOR_TEST: Settings = {
  defaultKernel: "llm",
  kernels: {},
  customKernels: [],
  recentProjects: [],
  ui: {
    showThoughts: true,
    autoExpandTools: false,
    injectProjectContext: true,
    /** 单测默认关：避免打开设置页时后台拉价表干扰断言 */
    pricingAutoSync: false,
  },
  mcpServers: {},
  skills: { disabled: [], extraRoots: [] },
  plugins: { enabled: {}, sources: [] },
  vasAgent: {},
  awf: { baseUrl: "https://awf.seedwill.com" },
  providers: {},
  hooks: [],
};

/** Composer 的内核/模型/工作流入口芯片。用 data-anchor 定位，避免测试绑死中文文案。 */
export function composerSeatChip(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-anchor="workflow"]');
  if (!el) throw new Error("composer seat chip ([data-anchor=workflow]) not found");
  return el;
}
