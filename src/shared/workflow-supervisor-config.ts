/**
 * 工作流监督者策略：从 YAML 读写 + 改图 diff 归并。
 * 供设计器配置面板、designAndRun 注入、鸟瞰/叙事展示使用。
 */
import * as YAML from "yaml";

export type SuperviseMode = "inline" | "workflow" | "auto";

export type SuperviseTier = "easy" | "standard" | "hard";

/**
 * 产品级图生长模式（设计/启动时快照；映射 seedless YAML knobs）。
 * - conventional（常规）：seedless off；期望有 steps；监督者可选
 * - seedless（无种子动态图）：seedless on；允许空 steps；建议启用监督者生长
 */
export type WorkflowDynamicMode = "conventional" | "seedless";

/** UI / chip 用的 i18n 源键（勿与设置页「常规」冲突）。 */
export const DYNAMIC_MODE_LABEL_KEYS: Record<WorkflowDynamicMode, string> = {
  conventional: "常规模式",
  seedless: "无种子动态图",
};

export function dynamicModeFromSeedless(seedless: boolean): WorkflowDynamicMode {
  return seedless ? "seedless" : "conventional";
}

export function dynamicModeFromConfig(
  config: Pick<WorkflowSupervisorConfig, "seedless">,
): WorkflowDynamicMode {
  return dynamicModeFromSeedless(!!config.seedless);
}

/**
 * 把产品模式写回监督者配置。
 * 无种子时强制 seedless=true，并启用监督者（生长依赖）；常规仅关 seedless，监督者保持原状。
 */
export function applyDynamicMode(
  config: WorkflowSupervisorConfig,
  mode: WorkflowDynamicMode,
): WorkflowSupervisorConfig {
  if (mode === "seedless") {
    return { ...config, seedless: true, enabled: true };
  }
  return { ...config, seedless: false };
}

export function dynamicModeLabelKey(mode: WorkflowDynamicMode): string {
  return DYNAMIC_MODE_LABEL_KEYS[mode] ?? DYNAMIC_MODE_LABEL_KEYS.conventional;
}

/**
 * 启动前对齐无种子 knobs：已标 seedless 时强制启用监督者并写齐
 * labels.vas-dynamic / spec.dynamic / supervisor.seedless。
 * 常规模式原样返回（空图由引擎校验拒绝）。
 */
export function ensureSeedlessLaunchYaml(yaml: string): string {
  const cfg = readSupervisorConfig(yaml);
  if (!cfg.seedless) return yaml;
  return writeSupervisorConfig(yaml, applyDynamicMode(cfg, "seedless"));
}

/** 单档路由：capability 和/或 provider+model */
export interface SuperviseTierRoute {
  capability?: string;
  provider?: string;
  model?: string;
}

export interface WorkflowSupervisorConfig {
  /** labels.vas-supervisor=on 或 spec.supervisor.enabled */
  enabled: boolean;
  /** inline=仅内联；workflow=强制 ref；auto=有 ref 先试（默认） */
  mode: SuperviseMode;
  capability: string;
  /** 可选钉死：与 model 同时非空时覆盖动态路由 */
  provider: string;
  model: string;
  /** 难度档 → capability / provider+model */
  tierEasy: SuperviseTierRoute;
  tierStandard: SuperviseTierRoute;
  tierHard: SuperviseTierRoute;
  /** 空 = 内联 LLM；非空 = 独立子工作流名（如 supervisor-decide） */
  ref: string;
  /** true = 改图前弹审批门；false = 全自动闭环（产品默认） */
  requireApproval: boolean;
  /** 无种子：允许空 steps，由监督者生长（vas-dynamic=seedless） */
  seedless: boolean;
  /** 活图护栏：最大步骤数 */
  maxSteps: number;
  /** 活图护栏：单次 Run 最大 patch 次数 */
  maxPatchesPerRun: number;
  /** 活图护栏：单次 patch 最多 add */
  maxAddsPerPatch: number;
}

export interface WorkflowPatchDiff {
  add: string[];
  remove: string[];
  rewrite: string[];
  supersede?: string[];
}

/** 监督者改图记录（鸟瞰旁注 / 叙事）。 */
export interface WorkflowPatchLogEntry {
  rationale?: string;
  at: number;
  stepIds: string[];
  diff?: WorkflowPatchDiff;
}

export const DEFAULT_LIVE_GUARDS = {
  maxSteps: 64,
  maxPatchesPerRun: 32,
  maxAddsPerPatch: 8,
} as const;

export const DEFAULT_SUPERVISOR_CONFIG: WorkflowSupervisorConfig = {
  enabled: false,
  mode: "auto",
  capability: "analysis",
  provider: "",
  model: "",
  tierEasy: { capability: "draft" },
  tierStandard: { capability: "analysis" },
  tierHard: { capability: "reasoning" },
  ref: "",
  requireApproval: false,
  seedless: false,
  ...DEFAULT_LIVE_GUARDS,
};

function readTierRoute(raw: unknown, fallback: SuperviseTierRoute): SuperviseTierRoute {
  const o = asRecord(raw);
  if (!o) return { ...fallback };
  const capability =
    typeof o.capability === "string" && o.capability.trim() ? o.capability.trim() : undefined;
  const provider = typeof o.provider === "string" && o.provider.trim() ? o.provider.trim() : undefined;
  const model = typeof o.model === "string" && o.model.trim() ? o.model.trim() : undefined;
  if (!capability && !provider && !model) return { ...fallback };
  return { ...(capability ? { capability } : {}), ...(provider ? { provider } : {}), ...(model ? { model } : {}) };
}

function writeTierRoute(route: SuperviseTierRoute): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  if (route.capability?.trim()) out.capability = route.capability.trim();
  if (route.provider?.trim()) out.provider = route.provider.trim();
  if (route.model?.trim()) out.model = route.model.trim();
  return Object.keys(out).length ? out : undefined;
}

function parseSuperviseMode(raw: unknown): SuperviseMode {
  const m = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (m === "inline" || m === "workflow" || m === "auto") return m;
  return DEFAULT_SUPERVISOR_CONFIG.mode;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function positiveInt(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : fallback;
}

/** 从已解析文档或 YAML 字符串读取监督者策略。 */
export function readSupervisorConfig(docOrYaml: unknown): WorkflowSupervisorConfig {
  let doc: unknown = docOrYaml;
  if (typeof docOrYaml === "string") {
    try {
      doc = YAML.parse(docOrYaml);
    } catch {
      return { ...DEFAULT_SUPERVISOR_CONFIG };
    }
  }
  const root = asRecord(doc);
  if (!root) return { ...DEFAULT_SUPERVISOR_CONFIG };
  const meta = asRecord(root.metadata);
  const labels = asRecord(meta?.labels);
  const labelOn = labels?.["vas-supervisor"] === "on" || labels?.["vas-supervisor"] === true;
  const seedlessLabel =
    labels?.["vas-dynamic"] === "seedless" || labels?.["vas-dynamic"] === true;
  const spec = asRecord(root.spec);
  const sup = asRecord(spec?.supervisor);
  const dyn = asRecord(spec?.dynamic);
  const enabled =
    labelOn ||
    !!(sup && (sup.enabled === true || sup.enabled === "on" || sup.enabled === "true"));
  const seedless =
    seedlessLabel ||
    !!(dyn && (dyn.mode === "seedless" || dyn.seedless === true)) ||
    !!(sup && (sup.seedless === true || sup.seedless === "true"));
  const capability =
    typeof sup?.capability === "string" && sup.capability.trim()
      ? String(sup.capability).trim()
      : DEFAULT_SUPERVISOR_CONFIG.capability;
  const provider =
    typeof sup?.provider === "string" && sup.provider.trim() ? String(sup.provider).trim() : "";
  const model = typeof sup?.model === "string" && sup.model.trim() ? String(sup.model).trim() : "";
  const routing = asRecord(sup?.routing);
  const tiers = asRecord(routing?.tiers);
  const refRaw = typeof sup?.ref === "string" ? String(sup.ref).trim() : "";
  const labelRef =
    typeof labels?.["vas-supervisor-ref"] === "string"
      ? String(labels["vas-supervisor-ref"]).trim()
      : "";
  const requireApproval = !!(
    sup &&
    (sup.requireApproval === true ||
      sup.requireApproval === "true" ||
      (sup as { require_approval?: unknown }).require_approval === true)
  );
  return {
    enabled,
    mode: parseSuperviseMode(sup?.mode),
    capability,
    provider,
    model,
    tierEasy: readTierRoute(tiers?.easy, DEFAULT_SUPERVISOR_CONFIG.tierEasy),
    tierStandard: readTierRoute(tiers?.standard, DEFAULT_SUPERVISOR_CONFIG.tierStandard),
    tierHard: readTierRoute(tiers?.hard, DEFAULT_SUPERVISOR_CONFIG.tierHard),
    ref: refRaw || labelRef,
    requireApproval,
    seedless,
    maxSteps: positiveInt(sup?.maxSteps ?? dyn?.maxSteps, DEFAULT_LIVE_GUARDS.maxSteps),
    maxPatchesPerRun: positiveInt(
      sup?.maxPatchesPerRun ?? dyn?.maxPatchesPerRun,
      DEFAULT_LIVE_GUARDS.maxPatchesPerRun,
    ),
    maxAddsPerPatch: positiveInt(
      sup?.maxAddsPerPatch ?? dyn?.maxAddsPerPatch,
      DEFAULT_LIVE_GUARDS.maxAddsPerPatch,
    ),
  };
}

/**
 * 把监督者策略写回 YAML（JS 对象往返，保留其余字段）。
 * enabled=false 时关闭 label 并写 supervisor.enabled: false。
 */
export function writeSupervisorConfig(yaml: string, config: WorkflowSupervisorConfig): string {
  let data: Record<string, unknown>;
  try {
    const parsed = YAML.parse(yaml);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return yaml;
    data = parsed as Record<string, unknown>;
  } catch {
    return yaml;
  }

  const meta = { ...(asRecord(data.metadata) ?? {}) };
  const labels = { ...(asRecord(meta.labels) ?? {}) };
  labels["vas-supervisor"] = config.enabled ? "on" : "off";
  if (config.seedless) labels["vas-dynamic"] = "seedless";
  else if (labels["vas-dynamic"] === "seedless" || labels["vas-dynamic"] === true) {
    delete labels["vas-dynamic"];
  }
  meta.labels = labels;
  data.metadata = meta;

  const spec = { ...(asRecord(data.spec) ?? {}) };
  const prevSup = asRecord(spec.supervisor) ?? {};
  const supervisor: Record<string, unknown> = {
    ...prevSup,
    enabled: config.enabled,
    mode: config.mode || DEFAULT_SUPERVISOR_CONFIG.mode,
    capability: config.capability.trim() || DEFAULT_SUPERVISOR_CONFIG.capability,
    requireApproval: config.requireApproval,
    seedless: config.seedless,
    maxSteps: positiveInt(config.maxSteps, DEFAULT_LIVE_GUARDS.maxSteps),
    maxPatchesPerRun: positiveInt(config.maxPatchesPerRun, DEFAULT_LIVE_GUARDS.maxPatchesPerRun),
    maxAddsPerPatch: positiveInt(config.maxAddsPerPatch, DEFAULT_LIVE_GUARDS.maxAddsPerPatch),
  };
  const provider = config.provider.trim();
  const model = config.model.trim();
  if (provider) supervisor.provider = provider;
  else delete supervisor.provider;
  if (model) supervisor.model = model;
  else delete supervisor.model;

  const prevRouting = asRecord(prevSup.routing) ?? {};
  const tierMap: Record<string, Record<string, string>> = {};
  const easy = writeTierRoute(config.tierEasy);
  const standard = writeTierRoute(config.tierStandard);
  const hard = writeTierRoute(config.tierHard);
  if (easy) tierMap.easy = easy;
  if (standard) tierMap.standard = standard;
  if (hard) tierMap.hard = hard;
  if (Object.keys(tierMap).length) {
    supervisor.routing = { ...prevRouting, tiers: tierMap };
  } else if (prevRouting.tiers) {
    const nextRouting = { ...prevRouting };
    delete nextRouting.tiers;
    if (Object.keys(nextRouting).length) supervisor.routing = nextRouting;
    else delete supervisor.routing;
  }

  const ref = config.ref.trim();
  if (ref) supervisor.ref = ref;
  else delete supervisor.ref;
  spec.supervisor = supervisor;

  const prevDyn = asRecord(spec.dynamic) ?? {};
  if (config.seedless) {
    spec.dynamic = { ...prevDyn, mode: "seedless", seedless: true };
  } else if (prevDyn.mode === "seedless" || prevDyn.seedless === true) {
    const nextDyn = { ...prevDyn };
    delete nextDyn.mode;
    delete nextDyn.seedless;
    if (Object.keys(nextDyn).length) spec.dynamic = nextDyn;
    else delete spec.dynamic;
  }
  data.spec = spec;

  return YAML.stringify(data, { lineWidth: 0 });
}

/** 从 patch 载荷提取 diff（agent 发出的 add/rewrite/remove/supersede）。 */
export function patchDiffFromPayload(patch: {
  add?: unknown;
  rewrite?: unknown;
  remove?: unknown;
  supersede?: unknown;
}): WorkflowPatchDiff {
  const idOf = (x: unknown): string | null => {
    if (typeof x === "string" && x.trim()) return x.trim();
    if (x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string") {
      return String((x as { id: string }).id).trim() || null;
    }
    return null;
  };
  const add = (Array.isArray(patch.add) ? patch.add : []).map(idOf).filter((x): x is string => !!x);
  const rewrite = (Array.isArray(patch.rewrite) ? patch.rewrite : [])
    .map(idOf)
    .filter((x): x is string => !!x);
  const remove = (Array.isArray(patch.remove) ? patch.remove : [])
    .map(idOf)
    .filter((x): x is string => !!x);
  const supersede = (Array.isArray(patch.supersede) ? patch.supersede : [])
    .map(idOf)
    .filter((x): x is string => !!x);
  return { add, rewrite, remove, ...(supersede.length ? { supersede } : {}) };
}

/** 无服务端 diff 时，用改图前后 step id 集合推断增删。 */
export function inferPatchDiff(
  prevIds: readonly string[],
  nextIds: readonly string[],
): WorkflowPatchDiff {
  const prev = new Set(prevIds);
  const next = new Set(nextIds);
  const add = nextIds.filter((id) => !prev.has(id));
  const remove = prevIds.filter((id) => !next.has(id));
  return { add, remove, rewrite: [] };
}

/** 可读摘要，供 title / 旁注。 */
export function formatPatchDiffSummary(diff: WorkflowPatchDiff | undefined): string {
  if (!diff) return "";
  const bits: string[] = [];
  if (diff.add.length) bits.push(`+${diff.add.join(",")}`);
  if (diff.remove.length) bits.push(`−${diff.remove.join(",")}`);
  if (diff.rewrite.length) bits.push(`~${diff.rewrite.join(",")}`);
  if (diff.supersede?.length) bits.push(`†${diff.supersede.join(",")}`);
  return bits.join(" ");
}
