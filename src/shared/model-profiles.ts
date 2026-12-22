/**
 * Magpie 风格「场景方案 Profile」：一键保存/切换
 * 默认核 + 套餐启用集 + 内核→套餐绑定 + 成本偏向 + 能力路由草稿（routeBindings）。
 * 不含 routeGroups（组内精细策略不随方案覆盖）。
 * 启停 = 归档方案档案（enabled !== false 视为可用）；运行时互斥仅 activeId 生效。
 */

import type { DesignCostBias } from "./model-pricing";
import { isDesignCostBias } from "./model-pricing";
import type { KernelId } from "./protocol";
import type { ProviderEntry } from "./providers";
import type { KernelSettings, Settings } from "./settings";
import {
  defaultWorkflowSettings,
  normalizeRouteBindings,
  pruneUnavailableBindingModels,
  type WorkflowRouteBinding,
} from "./workflow-settings";

const ID_RE = /^[a-z][a-z0-9_-]{0,39}$/;

export interface ModelSchemeProfile {
  id: string;
  label?: string;
  /**
   * 方案是否可用。缺省 / undefined 视为启用（兼容旧落盘）。
   * 显式 false = 归档：不可切换，停用不回滚已应用的 settings。
   */
  enabled?: boolean;
  defaultKernel: string;
  /** 启用中的套餐条目 id */
  enabledProviderIds: string[];
  /** 内核 → provider 绑定快照（仅有绑定的项） */
  kernelProviders: Record<string, string>;
  /** 全局成本偏向（可选；旧快照可能缺省） */
  modelCostBias?: DesignCostBias;
  /** 全局工作流 routeBindings 草稿（可选；节点「路由绑定」） */
  routeBindings?: WorkflowRouteBinding[];
}

export interface ModelProfilesSettings {
  activeId?: string;
  profiles: ModelSchemeProfile[];
}

export function defaultModelProfilesSettings(): ModelProfilesSettings {
  return { profiles: [] };
}

/**
 * 按可用模型路由剔除各方案草稿中的失效 routeBindings。
 * 返回剔除后的配置与被删路由列表（跨方案去重）。
 */
export function pruneUnavailableModelProfileRoutes(
  modelProfiles: ModelProfilesSettings | undefined,
  availableRouteValues: ReadonlySet<string> | readonly string[],
): { modelProfiles: ModelProfilesSettings | undefined; removed: string[]; changed: boolean } {
  if (!modelProfiles?.profiles?.length) {
    return { modelProfiles, removed: [], changed: false };
  }
  const removedSet = new Set<string>();
  let changed = false;
  const profiles = modelProfiles.profiles.map((p) => {
    if (!p.routeBindings?.length) return p;
    const { settings, removed } = pruneUnavailableBindingModels(
      { ...defaultWorkflowSettings(), routeBindings: p.routeBindings },
      availableRouteValues,
    );
    for (const r of removed) removedSet.add(r);
    const nextRb = normalizeRouteBindings(settings.routeBindings);
    const prev = JSON.stringify(p.routeBindings);
    const next = JSON.stringify(nextRb);
    if (prev === next) return p;
    changed = true;
    return {
      ...p,
      routeBindings: nextRb.length > 0 ? nextRb : undefined,
    };
  });
  if (!changed) {
    return { modelProfiles, removed: [], changed: false };
  }
  return {
    modelProfiles: { ...modelProfiles, profiles },
    removed: [...removedSet].sort(),
    changed: true,
  };
}

export function isModelProfileId(v: unknown): v is string {
  return typeof v === "string" && ID_RE.test(v);
}

/** 缺省启用；仅显式 false 为停用。 */
export function isModelProfileEnabled(p: Pick<ModelSchemeProfile, "enabled">): boolean {
  return p.enabled !== false;
}

/**
 * 更新某方案启停。停用当前 activeId 时清除 activeId，不改动已落地的 providers/routeBindings。
 */
export function setModelProfileEnabled(
  settings: ModelProfilesSettings,
  id: string,
  enabled: boolean,
): ModelProfilesSettings {
  const target = id.trim().toLowerCase();
  const profiles = settings.profiles.map((p) => {
    if (p.id !== target) return p;
    if (enabled) {
      const next: ModelSchemeProfile = { ...p };
      delete next.enabled;
      return next;
    }
    return { ...p, enabled: false };
  });
  const out: ModelProfilesSettings = { profiles };
  const activeId = settings.activeId;
  if (activeId) {
    const cur = profiles.find((p) => p.id === activeId);
    if (cur && isModelProfileEnabled(cur)) out.activeId = activeId;
  }
  return out;
}

/** 按 id 覆盖或追加方案（同 id 覆盖）。 */
export function upsertModelProfile(
  profiles: readonly ModelSchemeProfile[],
  next: ModelSchemeProfile,
): ModelSchemeProfile[] {
  const idx = profiles.findIndex((p) => p.id === next.id);
  if (idx < 0) return [...profiles, next];
  const copy = profiles.slice();
  copy[idx] = next;
  return copy;
}

export function sanitizeModelSchemeProfile(v: unknown): ModelSchemeProfile | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const id =
    typeof raw.id === "string" ? raw.id.trim().toLowerCase().slice(0, 40) : "";
  if (!ID_RE.test(id)) return null;
  const defaultKernel =
    typeof raw.defaultKernel === "string" && raw.defaultKernel.trim()
      ? raw.defaultKernel.trim().slice(0, 80)
      : "";
  if (!defaultKernel) return null;

  const enabledProviderIds: string[] = [];
  const seenProv = new Set<string>();
  for (const x of Array.isArray(raw.enabledProviderIds) ? raw.enabledProviderIds : []) {
    if (typeof x !== "string") continue;
    const pid = x.trim().slice(0, 80);
    if (!pid || seenProv.has(pid)) continue;
    seenProv.add(pid);
    enabledProviderIds.push(pid);
    if (enabledProviderIds.length >= 64) break;
  }

  const kernelProviders: Record<string, string> = {};
  if (typeof raw.kernelProviders === "object" && raw.kernelProviders !== null && !Array.isArray(raw.kernelProviders)) {
    for (const [kid, pid] of Object.entries(raw.kernelProviders as Record<string, unknown>)) {
      if (typeof kid !== "string" || typeof pid !== "string") continue;
      const k = kid.trim().slice(0, 80);
      const p = pid.trim().slice(0, 80);
      if (!k || !p) continue;
      kernelProviders[k] = p;
      if (Object.keys(kernelProviders).length >= 32) break;
    }
  }

  const out: ModelSchemeProfile = {
    id,
    defaultKernel,
    enabledProviderIds,
    kernelProviders,
  };
  if (raw.enabled === false) out.enabled = false;
  if (typeof raw.label === "string" && raw.label.trim()) {
    out.label = raw.label.trim().slice(0, 80);
  }
  if (isDesignCostBias(raw.modelCostBias)) out.modelCostBias = raw.modelCostBias;
  const routeBindings = normalizeRouteBindings(raw.routeBindings);
  if (routeBindings.length > 0) out.routeBindings = routeBindings;
  return out;
}

export function sanitizeModelProfilesSettings(v: unknown): ModelProfilesSettings {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    return defaultModelProfilesSettings();
  }
  const raw = v as Record<string, unknown>;
  const profiles: ModelSchemeProfile[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw.profiles) ? raw.profiles : []) {
    const p = sanitizeModelSchemeProfile(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    profiles.push(p);
    if (profiles.length >= 24) break;
  }
  const out: ModelProfilesSettings = { profiles };
  if (typeof raw.activeId === "string") {
    const aid = raw.activeId.trim().toLowerCase();
    const active = profiles.find((p) => p.id === aid);
    if (active && isModelProfileEnabled(active)) {
      out.activeId = aid;
    }
  }
  return out;
}

export function slugifyProfileId(label: string, existing: ReadonlySet<string>): string {
  const base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  let id = ID_RE.test(base) ? base : `p-${Date.now().toString(36).slice(-6)}`;
  if (!ID_RE.test(id)) id = `p-${Date.now().toString(36).slice(-6)}`;
  if (!existing.has(id)) return id;
  for (let i = 2; i < 100; i++) {
    const cand = `${id.slice(0, 36)}-${i}`;
    if (!existing.has(cand)) return cand;
  }
  return `p-${Date.now().toString(36)}`;
}

/** 从当前设置捕获方案快照。可覆盖同 id（由调用方 upsert）。 */
export function captureModelProfile(input: {
  id: string;
  label?: string;
  /** 覆盖时传入以保留启停状态；缺省启用 */
  enabled?: boolean;
  settings: Pick<Settings, "defaultKernel" | "providers" | "kernels" | "ui">;
  routeBindings?: WorkflowRouteBinding[];
}): ModelSchemeProfile | null {
  const id = input.id.trim().toLowerCase().slice(0, 40);
  if (!ID_RE.test(id)) return null;
  const enabledProviderIds = Object.values(input.settings.providers ?? {})
    .filter((p): p is ProviderEntry => !!p && p.enabled !== false)
    .map((p) => p.id)
    .slice(0, 64);
  const kernelProviders: Record<string, string> = {};
  for (const [kid, ks] of Object.entries(input.settings.kernels ?? {})) {
    const pid = typeof ks?.provider === "string" ? ks.provider.trim() : "";
    if (pid) kernelProviders[kid] = pid;
    if (Object.keys(kernelProviders).length >= 32) break;
  }
  const out: ModelSchemeProfile = {
    id,
    defaultKernel: String(input.settings.defaultKernel ?? "").slice(0, 80),
    enabledProviderIds,
    kernelProviders,
  };
  if (input.enabled === false) out.enabled = false;
  if (input.label?.trim()) out.label = input.label.trim().slice(0, 80);
  const bias = input.settings.ui?.modelCostBias;
  if (isDesignCostBias(bias)) out.modelCostBias = bias;
  const routeBindings = normalizeRouteBindings(input.routeBindings);
  if (routeBindings.length > 0) out.routeBindings = routeBindings;
  return sanitizeModelSchemeProfile(out);
}

export interface ApplyModelProfileResult {
  /** 写入 settings 的补丁；拒用时为空对象 */
  settingsPatch: Partial<Settings>;
  /** 若方案含能力绑定草稿，调用方应写入全局 workflow settings */
  routeBindings?: WorkflowRouteBinding[];
  /** 停用方案不可应用 */
  rejected?: "disabled";
}

/** 将方案应用到当前设置（不改动未列出的内核其它字段）。停用方案拒绝应用。 */
export function applyModelProfile(
  profile: ModelSchemeProfile,
  settings: Settings,
): ApplyModelProfileResult {
  if (!isModelProfileEnabled(profile)) {
    return { settingsPatch: {}, rejected: "disabled" };
  }

  const enabledSet = new Set(profile.enabledProviderIds);
  const providers: Record<string, ProviderEntry> = {};
  for (const [id, entry] of Object.entries(settings.providers ?? {})) {
    providers[id] = { ...entry, enabled: enabledSet.has(id) };
  }

  const kernels: Record<string, KernelSettings> = { ...(settings.kernels ?? {}) };
  for (const [kid, pid] of Object.entries(profile.kernelProviders)) {
    kernels[kid] = { ...kernels[kid], provider: pid };
  }

  const profiles = settings.modelProfiles?.profiles ?? [];
  const modelProfiles: ModelProfilesSettings = {
    profiles,
    activeId: profile.id,
  };

  const settingsPatch: Partial<Settings> = {
    providers,
    kernels,
    modelProfiles,
  };
  // defaultKernel 仅当非空时写入；非法 id 由 sanitize 丢弃
  if (profile.defaultKernel) {
    settingsPatch.defaultKernel = profile.defaultKernel as KernelId;
  }
  if (isDesignCostBias(profile.modelCostBias)) {
    settingsPatch.ui = {
      ...settings.ui,
      modelCostBias: profile.modelCostBias,
    };
  }

  const routeBindings = normalizeRouteBindings(profile.routeBindings);
  return routeBindings.length > 0
    ? { settingsPatch, routeBindings }
    : { settingsPatch };
}
