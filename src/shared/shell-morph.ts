/**
 * ShellMorph — VAS「界面形态」形态状态机（纯函数，可单测）。
 * 会话脊柱恒为 chat；modules 为附着武装；focus 驱动主列焦点。
 *
 * 命名：`library` = 工作流「项目库」（旧 id `harness` 已废弃，解析时自动迁移）。
 * 「内核中心」是独立壳级视图，不是 Morph 模块。
 */

export const VAS_MODULES = [
  "chat",
  "designer",
  "executor",
  "library",
  "community",
  "aspChat",
] as const;

export type VasModule = (typeof VAS_MODULES)[number];

/**
 * ASP 社区交流 UI 总开关。关闭后隐藏市场/变形/命令入口与协作页 AspChat 面板；
 * 底层总线与组件保留，便于日后恢复。
 */
export const ASP_CHAT_UI_ENABLED = false;

/** 历史 Morph id → 现行 id（localStorage / meta.morph 兼容） */
const LEGACY_MODULE_ALIASES: Record<string, VasModule> = {
  harness: "library",
};

export type VasSurfaceKind = "desktop" | "mcp" | "api" | "agent";

export interface ShellMorphState {
  sessionId: string;
  /** 恒为 chat：身份底座 */
  base: "chat";
  /** 已武装模块（始终含 chat） */
  modules: VasModule[];
  /** 可选组合形态模板 id（YAML 名或市场模板 id） */
  templateId?: string;
  /** 当前主列焦点 */
  focus: VasModule;
}

export interface MorphPatch {
  id: string;
  createdAt: number;
  sessionId: string;
  reason?: string;
  /** 建议的下一形态（确认后 apply） */
  proposed: Pick<ShellMorphState, "modules" | "focus" | "templateId">;
  status: "pending" | "accepted" | "rejected";
}

export type PermissionModePolicy = "default" | "auto-accept" | "readonly";

const PERMISSION_MODE_SET = new Set<string>(["default", "auto-accept", "readonly"]);

export function isPermissionModePolicy(v: unknown): v is PermissionModePolicy {
  return typeof v === "string" && PERMISSION_MODE_SET.has(v);
}

/** 独立于形态的可审计策略 patch（确认后 apply，禁止静默） */
export interface PolicyPatch {
  id: string;
  createdAt: number;
  sessionId: string;
  reason?: string;
  proposed: {
    permissionMode?: PermissionModePolicy;
  };
  status: "pending" | "accepted" | "rejected";
}

export interface SurfaceStatus {
  kind: VasSurfaceKind;
  enabled: boolean;
  running: boolean;
  detail?: string;
  /** loopback 监听信息等 */
  endpoint?: string;
}

/** ControlPlane → 渲染端形态/策略命令（IPC / HTTP / MCP / Agent 同源） */
export interface MorphCommand {
  id: string;
  op: "arm" | "reduce" | "applyTemplate" | "setFocus" | "applyPatch" | "setPolicy";
  sessionId?: string;
  module?: VasModule;
  templateId?: string;
  to?: "chat" | VasModule;
  focus?: VasModule;
  patch?: unknown;
  /** setPolicy：提出的策略（需桌面确认后生效） */
  policy?: PolicyPatch["proposed"];
  reason?: string;
  ts: number;
}

const MODULE_SET = new Set<string>(VAS_MODULES);

/** 将未知模块名规范为现行 VasModule（含 harness→library） */
export function normalizeVasModule(v: unknown): VasModule | null {
  if (typeof v !== "string") return null;
  if (MODULE_SET.has(v)) return v as VasModule;
  const aliased = LEGACY_MODULE_ALIASES[v];
  return aliased ?? null;
}

export function isVasModule(v: unknown): v is VasModule {
  return normalizeVasModule(v) !== null;
}

/**
 * 新建会话的默认形态：纯聊天。
 * 若带 templateId：记忆模板并武装 executor，但 focus 保持 chat（附模板 ≠ 立即启动 Run）。
 */
export function createDefaultMorph(sessionId: string, templateId?: string): ShellMorphState {
  const modules: VasModule[] = templateId ? ["chat", "executor"] : ["chat"];
  return {
    sessionId,
    base: "chat",
    modules: uniqueModules(modules),
    templateId,
    focus: "chat",
  };
}

function uniqueModules(mods: VasModule[]): VasModule[] {
  const seen = new Set<VasModule>();
  const out: VasModule[] = [];
  // chat 永远在首位
  out.push("chat");
  seen.add("chat");
  for (const m of mods) {
    const normalized = normalizeVasModule(m);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export function hasModule(state: ShellMorphState, module: VasModule): boolean {
  return state.modules.includes(module);
}

/** 武装模块：加入 modules 并切 focus；可附带 templateId */
export function armModule(
  state: ShellMorphState,
  module: VasModule,
  opts?: { templateId?: string; focus?: boolean },
): ShellMorphState {
  const normalized = normalizeVasModule(module);
  if (!normalized) return state;
  const modules = uniqueModules([...state.modules, normalized]);
  const focus = opts?.focus === false ? state.focus : normalized === "chat" ? "chat" : normalized;
  return {
    ...state,
    modules,
    focus: modules.includes(focus) ? focus : "chat",
    templateId: opts?.templateId !== undefined ? opts.templateId : state.templateId,
  };
}

/**
 * 还原：默认卸下除 chat 外全部模块，焦点回 chat。
 * 若指定 module，仅卸下该模块。
 */
export function reduceMorph(
  state: ShellMorphState,
  to: "chat" | VasModule = "chat",
): ShellMorphState {
  if (to === "chat") {
    return {
      ...state,
      modules: ["chat"],
      focus: "chat",
      // 保留 templateId 作为记忆，便于再次武装
    };
  }
  const target = normalizeVasModule(to);
  if (!target || !hasModule(state, target)) {
    return { ...state, focus: "chat" };
  }
  const modules = uniqueModules(state.modules.filter((m) => m !== target));
  const focus = modules.includes(state.focus) ? state.focus : "chat";
  return { ...state, modules, focus };
}

export function setMorphFocus(state: ShellMorphState, focus: VasModule): ShellMorphState {
  const normalized = normalizeVasModule(focus);
  if (!normalized || !hasModule(state, normalized)) return state;
  return { ...state, focus: normalized };
}

export function applyTemplate(state: ShellMorphState, templateId: string): ShellMorphState {
  const id = templateId.trim();
  if (!id) return state;
  return armModule(state, "executor", { templateId: id, focus: true });
}

/** 从未知 JSON 恢复；失败返回 null。兼容旧 modules/focus=`harness`。 */
export function parseShellMorph(raw: unknown, fallbackSessionId?: string): ShellMorphState | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const sessionId = typeof o.sessionId === "string" ? o.sessionId : fallbackSessionId;
  if (!sessionId) return null;
  const modulesRaw: VasModule[] = [];
  if (Array.isArray(o.modules)) {
    for (const item of o.modules) {
      const m = normalizeVasModule(item);
      if (m) modulesRaw.push(m);
    }
  }
  const modules = uniqueModules(modulesRaw.length ? modulesRaw : ["chat"]);
  const focusRaw = normalizeVasModule(o.focus);
  const focus = focusRaw && modules.includes(focusRaw) ? focusRaw : "chat";
  const templateId = typeof o.templateId === "string" && o.templateId ? o.templateId : undefined;
  return {
    sessionId,
    base: "chat",
    modules,
    focus,
    templateId,
  };
}

export function morphStorageKey(sessionId: string): string {
  return `vas.shell-morph.${sessionId}`;
}

export function readStoredMorph(sessionId: string): ShellMorphState | null {
  try {
    const raw = localStorage.getItem(morphStorageKey(sessionId));
    if (!raw) return null;
    return parseShellMorph(JSON.parse(raw), sessionId);
  } catch {
    return null;
  }
}

export function writeStoredMorph(state: ShellMorphState): void {
  try {
    localStorage.setItem(morphStorageKey(state.sessionId), JSON.stringify(state));
  } catch {
    /* quota / private */
  }
}

export function clearStoredMorph(sessionId: string): void {
  try {
    localStorage.removeItem(morphStorageKey(sessionId));
  } catch {
    /* ignore */
  }
}

/**
 * 主列视图推导。
 * - 有活动会话：以 morph.focus 为唯一真相源（忽略 workflowOpen）。
 * - 无会话：仍可用 workflowOpen 打开工作流库/欢迎侧入口。
 * - dashboard / kernelHub 为独立壳级视图，优先于二者（dashboard 优先于 kernelHub）。
 * - 设计 / 协作 / 本机形态一律进「工作流」主列工作室页签，不再走 overlay 或独立 aspChat 主列。
 */
export type MainColumnView =
  | "welcome"
  | "chat"
  | "workflow"
  | "dashboard"
  | "kernelHub"
  | "aspChat";

export type WorkflowStudioPageId =
  | "studio"
  | "design"
  | "run"
  | "market"
  | "machine"
  | "collab";

export function deriveMainColumnView(args: {
  hasActiveSession: boolean;
  morph: ShellMorphState | null;
  dashboardOpen: boolean;
  kernelHubOpen?: boolean;
  /** 仅无会话时生效的兼容旗标；有会话时由 morph 驱动 */
  workflowOpen?: boolean;
}): MainColumnView {
  if (args.dashboardOpen) return "dashboard";
  if (args.kernelHubOpen) return "kernelHub";
  if (!args.hasActiveSession) {
    if (args.workflowOpen) return "workflow";
    return "welcome";
  }
  const focus = args.morph?.focus ?? "chat";
  if (
    focus === "library" ||
    focus === "community" ||
    focus === "designer" ||
    focus === "aspChat" ||
    focus === "executor"
  ) {
    return "workflow";
  }
  return "chat";
}

/** studio 页与 morph focus 映射（单一工作室壳） */
export function studioPageForFocus(focus: VasModule): WorkflowStudioPageId | null {
  switch (focus) {
    case "library":
      return "studio";
    case "community":
      return "market";
    case "aspChat":
      return "collab";
    case "designer":
      return "design";
    case "executor":
      return "run";
    default:
      return null;
  }
}

/** 这些 focus 打开主列工作室（而非聊天列） */
export function morphFocusOpensStudio(focus: VasModule): boolean {
  return (
    focus === "library" ||
    focus === "community" ||
    focus === "designer" ||
    focus === "aspChat" ||
    focus === "executor"
  );
}

export function createMorphPatch(
  sessionId: string,
  proposed: Pick<ShellMorphState, "modules" | "focus" | "templateId">,
  reason?: string,
): MorphPatch {
  return {
    id: `morph-patch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    sessionId,
    reason,
    proposed: {
      modules: uniqueModules(proposed.modules),
      focus: normalizeVasModule(proposed.focus) ?? "chat",
      templateId: proposed.templateId,
    },
    status: "pending",
  };
}

export function applyMorphPatch(state: ShellMorphState, patch: MorphPatch): ShellMorphState {
  if (patch.sessionId !== state.sessionId) return state;
  const modules = uniqueModules(patch.proposed.modules);
  const focusRaw = normalizeVasModule(patch.proposed.focus) ?? "chat";
  const focus = modules.includes(focusRaw) ? focusRaw : "chat";
  return {
    ...state,
    modules,
    focus,
    templateId: patch.proposed.templateId ?? state.templateId,
  };
}

export function createPolicyPatch(
  sessionId: string,
  proposed: PolicyPatch["proposed"],
  reason?: string,
): PolicyPatch {
  return {
    id: `policy-patch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: Date.now(),
    sessionId,
    reason,
    proposed: { ...proposed },
    status: "pending",
  };
}

/** Steward / 健康报告用：格式化形态启停与端点 */
export function formatSurfaceStatusesForSteward(surfaces: SurfaceStatus[]): string {
  if (!surfaces.length) return "（无形态状态）";
  return surfaces
    .map((s) => {
      const flag = s.running ? "running" : s.enabled ? "enabled·stopped" : "off";
      const ep = s.endpoint ? ` @ ${s.endpoint}` : "";
      const detail = s.detail ? ` — ${s.detail}` : "";
      return `- ${s.kind}: ${flag}${ep}${detail}`;
    })
    .join("\n");
}
