/**
 * 机器级工作流设置（VAS 内嵌引擎；字段语义与早期 WorkflowSettings 对齐）。
 * 落盘：`<userData>/workflow/settings.json`；由真工作流内核经 `--settings-file` 读取。
 *
 * 路由主键：domain × difficulty × role → models[]（见 WorkflowRouteBinding）。
 * 旧 capabilityBindings 仅读入迁移。
 */

export type WorkflowOnFailurePolicy = "fail" | "skip" | "compensate" | "heal";
export type WorkflowScriptPolicy = "allow" | "deny" | "workspace-only";

/** 遗留 bias → provider/model 偏好（读入兼容；UI 不再编辑）。 */
export interface WorkflowLlmProviderPref {
  id: string;
  /** Fully-qualified `provider/model` route. */
  model: string;
  bias: string[];
}

/** 难度档（历史三档；新目录难度 id 可为任意 catalog id，运行时仍兼容此三档）。 */
export type DifficultyTier = "easy" | "standard" | "hard";
export const DIFFICULTY_TIERS: readonly DifficultyTier[] = [
  "easy",
  "standard",
  "hard",
];

/**
 * 难度档显示名（简体中文即 i18n 键，渲染处用 `t(difficultyTierLabel(tier))`）。
 * 供 UI 标注「本步按哪一档解析」，避免预览与实际播放档位不一致时无法解释。
 */
const DIFFICULTY_TIER_LABELS: Record<DifficultyTier, string> = {
  easy: "简单",
  standard: "标准",
  hard: "困难",
};

export function difficultyTierLabel(tier: DifficultyTier | undefined): string {
  return DIFFICULTY_TIER_LABELS[
    tier === "easy" || tier === "hard" ? tier : "standard"
  ];
}

/**
 * 领域 × 难度 × 角色 → 有序模型（新主键）。
 * 去重键：`routeBindingKey(domain, difficulty, role)`。
 */
export interface WorkflowRouteBinding {
  domain: string;
  difficulty: string;
  role: string;
  /** 有序候选 `provider/model`（首条默认）。 */
  models: string[];
}

/** @deprecated 旧「能力+难度」绑定；读入时迁入 routeBindings。 */
export interface WorkflowCapabilityBinding {
  capability: string;
  /** 难度档（缺省 standard；兼容旧数据）。 */
  difficulty?: DifficultyTier;
  /** 有序候选 `provider/model` 路由（首条默认；主备或 A/B）。 */
  models?: string[];
  /** @deprecated 兼容旧字段：读入时迁入 models[0]，运行时不再使用。 */
  model?: string;
}

export const CAPABILITY_PRESETS = ["coding", "review", "analysis", "writing", "general"] as const;
export type CapabilityPreset = (typeof CAPABILITY_PRESETS)[number];

/** 平台 executor 可声明的能力倾向（步骤类型 + CWF capability）。 */
export const NODE_CAPABILITY_KEYS = ["task", "llm", ...CAPABILITY_PRESETS] as const;
export type NodeCapabilityKey = (typeof NODE_CAPABILITY_KEYS)[number];

export const ON_FAILURE_POLICIES: readonly WorkflowOnFailurePolicy[] = [
  "fail",
  "skip",
  "compensate",
  "heal",
];

export const SCRIPT_POLICIES: readonly WorkflowScriptPolicy[] = ["allow", "deny", "workspace-only"];

/** 模型路由下拉项（由 VAS providers 注册表展开）。 */
export interface WorkflowModelRoute {
  value: string;
  label: string;
  providerId: string;
  providerName: string;
  modelId: string;
  kind: "anthropic" | "openai-compatible";
  templateId?: string;
}

export interface WorkflowSettings {
  providers: WorkflowLlmProviderPref[];
  /** 遗留默认 bias；新配置优先用 defaultRole / defaultCapability。 */
  defaultBias: string;
  /** @deprecated 迁入 defaultRole */
  defaultCapability?: string;
  /** 步骤未写 role 时的默认角色 id */
  defaultRole?: string;
  /** 步骤未写 domain 时的默认领域 id */
  defaultDomain?: string;
  /** 领域 × 难度 × 角色 → 模型 */
  routeBindings?: WorkflowRouteBinding[];
  /** @deprecated 读入迁入 routeBindings；UI 不再写回 */
  capabilityBindings?: WorkflowCapabilityBinding[];
  defaultRetries: number;
  defaultOnFailure: WorkflowOnFailurePolicy;
  maxRetainedRuns?: number;
  maxRunAgeDays?: number;
  scriptPolicy?: WorkflowScriptPolicy;
}

/** VAS Desktop 默认：偏安全（workspace-only + heal）。 */
export function defaultWorkflowSettings(): WorkflowSettings {
  return {
    providers: [],
    defaultBias: "coding",
    defaultCapability: "coding",
    defaultRole: "coding",
    defaultDomain: "general",
    routeBindings: [],
    capabilityBindings: [],
    defaultRetries: 2,
    defaultOnFailure: "heal",
    maxRetainedRuns: 200,
    maxRunAgeDays: 30,
    scriptPolicy: "workspace-only",
  };
}

export function isOnFailurePolicy(value: unknown): value is WorkflowOnFailurePolicy {
  return value === "fail" || value === "skip" || value === "compensate" || value === "heal";
}

export function isScriptPolicy(value: unknown): value is WorkflowScriptPolicy {
  return value === "allow" || value === "deny" || value === "workspace-only";
}

/** 模型候选列表：models 数组优先（去重保序）；旧 model 字段在 models 为空时迁入。 */
function normalizeModels(
  models: unknown,
  legacyModel: unknown,
): string[] {
  const out: string[] = [];
  if (Array.isArray(models)) {
    for (const m of models) {
      if (typeof m === "string" && m.trim().includes("/")) {
        const v = m.trim();
        if (!out.includes(v)) out.push(v);
      }
    }
  }
  if (
    out.length === 0 &&
    typeof legacyModel === "string" &&
    legacyModel.trim().includes("/")
  ) {
    out.push(legacyModel.trim());
  }
  return out;
}

/**
 * 绑定候选路由：`models` 优先（去重保序），为空时回落到旧 `model` 字段。
 *
 * 运行时解析（`describePhysicalStep` / `resolveModelRoute` / 主进程路由表）拿到的是
 * 未经 `normalizeCapabilityBindings` 的原始设置，故必须在此兼容旧字段，否则仅含
 * `model` 的历史绑定会静默失效。
 */
export function bindingModelCandidates(
  binding: Pick<WorkflowCapabilityBinding, "models" | "model"> | undefined,
): string[] {
  return normalizeModels(binding?.models, binding?.model);
}

/** 绑定去重/合并键：`capability@difficulty`（旧契约；过渡双写仍用）。 */
export function capabilityBindingKey(
  capability: string,
  difficulty: DifficultyTier | undefined = "standard",
): string {
  const cap = capability.trim().toLowerCase();
  const tier: DifficultyTier =
    difficulty === "easy" || difficulty === "hard" ? difficulty : "standard";
  return `${cap}@${tier}`;
}

/** 新主键：`domain@difficulty@role`。 */
export function routeBindingKey(
  domain: string,
  difficulty: string,
  role: string,
): string {
  return `${domain.trim().toLowerCase()}@${difficulty.trim().toLowerCase()}@${role.trim().toLowerCase()}`;
}

/** 从旧 capability id 推断领域。 */
export function inferDomainFromCapability(capability: string): string {
  const c = capability.trim().toLowerCase();
  const dot = c.indexOf(".");
  if (dot > 0) {
    const prefix = c.slice(0, dot);
    if (/^[a-z][a-z0-9_-]{1,63}$/.test(prefix)) return prefix;
  }
  return "general";
}

/** 旧能力绑定 → 三维路由绑定。 */
export function migrateCapabilityBindingsToRouteBindings(
  bindings: readonly WorkflowCapabilityBinding[],
): WorkflowRouteBinding[] {
  const seen = new Set<string>();
  const out: WorkflowRouteBinding[] = [];
  for (const b of bindings) {
    const role = b.capability.trim().toLowerCase();
    if (!role) continue;
    const models = bindingModelCandidates(b);
    if (models.length === 0) continue;
    const difficulty =
      b.difficulty === "easy" || b.difficulty === "hard" ? b.difficulty : "standard";
    const domain = inferDomainFromCapability(role);
    const key = routeBindingKey(domain, difficulty, role);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ domain, difficulty, role, models });
  }
  return out;
}

/**
 * 将能力绑定投影为指定领域的 routeBindings（不推断 domain）。
 * 领域向导 / 自由流确认应走此路径，避免 inferDomainFromCapability 抹掉用户选定领域。
 */
export function capabilityBindingsToRouteBindingsForDomain(
  bindings: readonly WorkflowCapabilityBinding[],
  domainId: string,
): WorkflowRouteBinding[] {
  const domain = domainId.trim().toLowerCase() || "general";
  const seen = new Set<string>();
  const out: WorkflowRouteBinding[] = [];
  for (const b of bindings) {
    const role = b.capability.trim().toLowerCase();
    if (!role) continue;
    const models = bindingModelCandidates(b);
    if (models.length === 0) continue;
    const difficulty =
      b.difficulty === "easy" || b.difficulty === "hard" ? b.difficulty : "standard";
    const key = routeBindingKey(domain, difficulty, role);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ domain, difficulty, role, models });
  }
  return out;
}

export function normalizeRouteBindings(value: unknown): WorkflowRouteBinding[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: WorkflowRouteBinding[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const domain =
      typeof record.domain === "string" && record.domain.trim()
        ? record.domain.trim().toLowerCase()
        : "";
    const role =
      typeof record.role === "string" && record.role.trim()
        ? record.role.trim().toLowerCase()
        : typeof record.capability === "string" && record.capability.trim()
          ? record.capability.trim().toLowerCase()
          : "";
    const difficulty =
      typeof record.difficulty === "string" && record.difficulty.trim()
        ? record.difficulty.trim().toLowerCase()
        : "standard";
    if (!domain || !role) continue;
    const models = normalizeModels(record.models, record.model);
    if (models.length === 0) continue;
    const key = routeBindingKey(domain, difficulty, role);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ domain, difficulty, role, models });
  }
  return out;
}

export function resolveDefaultRole(
  settings: Pick<
    WorkflowSettings,
    "defaultRole" | "defaultCapability" | "defaultBias"
  >,
): string {
  const fromRole =
    typeof settings.defaultRole === "string" ? settings.defaultRole.trim() : "";
  if (fromRole) return fromRole;
  return resolveDefaultCapability(settings);
}

export function resolveDefaultDomain(
  settings: Pick<WorkflowSettings, "defaultDomain">,
): string {
  const d =
    typeof settings.defaultDomain === "string" ? settings.defaultDomain.trim() : "";
  return d || "general";
}

/** 设置页分组：按难度档归组，保留原数组下标供就地编辑。 */
export type DifficultyBindingGroup = {
  difficulty: DifficultyTier;
  items: Array<{ index: number; binding: WorkflowCapabilityBinding }>;
};

/**
 * 将绑定列表按 easy → standard → hard 分组（UI 折叠段用）。
 * 缺省 / 非法 difficulty 视作 standard。
 */
export function groupBindingsByDifficulty(
  bindings: readonly WorkflowCapabilityBinding[],
): DifficultyBindingGroup[] {
  return DIFFICULTY_TIERS.map((difficulty) => ({
    difficulty,
    items: bindings
      .map((binding, index) => ({ binding, index }))
      .filter(
        ({ binding }) =>
          (binding.difficulty === "easy" || binding.difficulty === "hard"
            ? binding.difficulty
            : "standard") === difficulty,
      ),
  }));
}

/**
 * 归一化能力绑定。
 *
 * 去重键 = capabilityBindingKey(capability, difficulty)（`cap@tier`）：同能力可按
 * 难度各绑一条；同键多模型表达为 models[] 长度 > 1（主备或 A/B，运行时
 * 默认取 [0]）。兼容：仅有旧 model 字段的项 → {difficulty:"standard",
 * models:[model]}。无有效模型的项丢弃。
 */
export function normalizeCapabilityBindings(
  value: unknown,
): WorkflowCapabilityBinding[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: WorkflowCapabilityBinding[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const capability =
      typeof record.capability === "string" ? record.capability.trim() : "";
    if (!capability) continue;
    const rawDifficulty =
      typeof record.difficulty === "string" ? record.difficulty.trim() : "";
    const difficulty: DifficultyTier =
      rawDifficulty === "easy" || rawDifficulty === "hard"
        ? rawDifficulty
        : "standard";
    const models = normalizeModels(record.models, record.model);
    if (models.length === 0) continue;
    const key = capabilityBindingKey(capability, difficulty);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ capability, difficulty, models });
  }
  return out;
}

export function resolveDefaultCapability(
  settings: Pick<WorkflowSettings, "defaultCapability" | "defaultBias">,
): string {
  const fromCap =
    typeof settings.defaultCapability === "string" ? settings.defaultCapability.trim() : "";
  if (fromCap) return fromCap;
  const fromBias = typeof settings.defaultBias === "string" ? settings.defaultBias.trim() : "";
  return fromBias || "coding";
}

function normalizeRetries(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return 2;
}

function normalizeNonNegInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  return fallback;
}

function normalizeProviders(value: unknown): WorkflowLlmProviderPref[] {
  if (!Array.isArray(value)) return [];
  const out: WorkflowLlmProviderPref[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const model = typeof record.model === "string" ? record.model.trim() : "";
    if (!id || !model.includes("/")) continue;
    const bias = Array.isArray(record.bias)
      ? record.bias.filter((b): b is string => typeof b === "string" && b.trim().length > 0).map((b) => b.trim())
      : [];
    out.push({ id, model, bias: bias.length > 0 ? bias : ["coding"] });
  }
  return out;
}

/**
 * 归一化任意输入为 WorkflowSettings。
 * 兼容遗留：仅有 defaultBias 时回填 defaultCapability；providers 保留供路由回退。
 */
export function normalizeWorkflowSettings(
  raw: unknown,
  fallback: WorkflowSettings = defaultWorkflowSettings(),
): WorkflowSettings {
  const base = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const defaultCapability = resolveDefaultCapability({
    defaultCapability: typeof base.defaultCapability === "string" ? base.defaultCapability : undefined,
    defaultBias:
      typeof base.defaultBias === "string" && base.defaultBias.trim()
        ? base.defaultBias.trim()
        : fallback.defaultBias,
  });
  const defaultRole =
    typeof base.defaultRole === "string" && base.defaultRole.trim()
      ? base.defaultRole.trim()
      : defaultCapability;
  const defaultDomain =
    typeof base.defaultDomain === "string" && base.defaultDomain.trim()
      ? base.defaultDomain.trim()
      : fallback.defaultDomain ?? "general";

  const legacyCaps = normalizeCapabilityBindings(base.capabilityBindings);
  let routeBindings = normalizeRouteBindings(base.routeBindings);
  if (routeBindings.length === 0 && legacyCaps.length > 0) {
    routeBindings = migrateCapabilityBindingsToRouteBindings(legacyCaps);
  }

  return {
    providers: normalizeProviders(base.providers),
    defaultBias: defaultCapability,
    defaultCapability,
    defaultRole,
    defaultDomain,
    routeBindings,
    // 保留归一化后的旧字段供过渡读；新 UI 写 routeBindings
    capabilityBindings: legacyCaps,
    defaultRetries: normalizeRetries(base.defaultRetries),
    defaultOnFailure: isOnFailurePolicy(base.defaultOnFailure)
      ? base.defaultOnFailure
      : fallback.defaultOnFailure,
    maxRetainedRuns: normalizeNonNegInt(base.maxRetainedRuns, fallback.maxRetainedRuns ?? 200),
    maxRunAgeDays: normalizeNonNegInt(base.maxRunAgeDays, fallback.maxRunAgeDays ?? 30),
    scriptPolicy: isScriptPolicy(base.scriptPolicy) ? base.scriptPolicy : fallback.scriptPolicy,
  };
}

/** 影响物理 PWF 解析的绑定指纹（用于检测是否需刷新 PDM 视图）。 */
export function physicalBindingFingerprint(settings: WorkflowSettings): string {
  const defaultRole = resolveDefaultRole(settings).trim().toLowerCase();
  const defaultDomain = resolveDefaultDomain(settings).trim().toLowerCase();
  const bindings = normalizeRouteBindings(settings.routeBindings)
    .map(
      (b) =>
        `${routeBindingKey(b.domain, b.difficulty, b.role)}=>${b.models.join(",")}`,
    )
    .sort()
    .join("|");
  return `${defaultDomain}/${defaultRole}::${bindings}`;
}

/** 路由是否仍可用：`group:*` 始终保留；其余须在白名单内。 */
export function isAvailableBindingModel(
  model: string,
  availableRouteValues: ReadonlySet<string>,
): boolean {
  const v = model.trim();
  if (!v) return false;
  if (v.toLowerCase().startsWith("group:")) return true;
  return availableRouteValues.has(v);
}

/** 从有序候选中取首个仍可用的路由；无白名单时等同取首条。 */
export function pickAvailableBindingModel(
  models: readonly string[] | undefined,
  availableRouteValues?: ReadonlySet<string> | readonly string[] | null,
): string | undefined {
  const list = (models ?? [])
    .map((m) => (typeof m === "string" ? m.trim() : ""))
    .filter(Boolean);
  if (list.length === 0) return undefined;
  if (availableRouteValues == null) return list[0];
  const allowed =
    availableRouteValues instanceof Set
      ? availableRouteValues
      : new Set([...availableRouteValues].map((v) => v.trim()).filter(Boolean));
  // 空白名单：不把历史路由当可用（避免删光套餐后仍展示残留）
  if (allowed.size === 0) return undefined;
  return list.find((m) => isAvailableBindingModel(m, allowed));
}

/**
 * 按本机可用模型路由剔除绑定中的失效条目（套餐删模后残留）。
 * 空 models 的绑定行保留（矩阵显示「未绑定」）；落盘经 normalize 时可能再丢掉空行。
 */
export function pruneUnavailableBindingModels(
  settings: WorkflowSettings,
  availableRouteValues: ReadonlySet<string> | readonly string[],
): { settings: WorkflowSettings; removed: string[] } {
  const allowed =
    availableRouteValues instanceof Set
      ? availableRouteValues
      : new Set([...availableRouteValues].map((v) => v.trim()).filter(Boolean));
  const removedSet = new Set<string>();

  const filterModels = (models: readonly string[] | undefined): string[] => {
    const next: string[] = [];
    for (const raw of models ?? []) {
      const m = typeof raw === "string" ? raw.trim() : "";
      if (!m) continue;
      if (isAvailableBindingModel(m, allowed)) {
        if (!next.includes(m)) next.push(m);
        continue;
      }
      removedSet.add(m);
    }
    return next;
  };

  const routeBindings = (settings.routeBindings ?? []).map((b) => ({
    ...b,
    models: filterModels(b.models),
  }));

  const capabilityBindings = (settings.capabilityBindings ?? []).map((b) => {
    const models = filterModels(bindingModelCandidates(b));
    const { model: _legacy, ...rest } = b;
    return { ...rest, models };
  });

  return {
    settings: {
      ...settings,
      routeBindings,
      capabilityBindings,
    },
    removed: [...removedSet].sort(),
  };
}

/** 解析 step.capability → capabilityBindings → providers(bias) 回退。 */
export function resolveModelRoute(
  settings: WorkflowSettings,
  opts: { model?: string; capability?: string; role?: string } = {},
): { provider: string; model: string } | undefined {
  if (typeof opts.model === "string" && opts.model.includes("/")) {
    const slash = opts.model.indexOf("/");
    return { provider: opts.model.slice(0, slash), model: opts.model.slice(slash + 1) };
  }
  const defaultCap = resolveDefaultCapability(settings).toLowerCase();
  const capabilityWant =
    typeof opts.capability === "string" ? opts.capability.trim().toLowerCase() : "";
  const bindingKey = capabilityWant || defaultCap;
  const binding = (settings.capabilityBindings ?? []).find(
    (entry) => entry.capability.trim().toLowerCase() === bindingKey,
  );
  const boundRoute = bindingModelCandidates(binding)[0];
  if (boundRoute && boundRoute.includes("/")) {
    const slash = boundRoute.indexOf("/");
    return { provider: boundRoute.slice(0, slash), model: boundRoute.slice(slash + 1) };
  }
  if (settings.providers.length > 0) {
    const role = typeof opts.role === "string" ? opts.role.toLowerCase() : "";
    const want = capabilityWant || role || defaultCap;
    const matched =
      settings.providers.find(
        (entry) =>
          entry.bias.some((tag) => tag.toLowerCase() === want) ||
          entry.bias.some((tag) => want.includes(tag.toLowerCase())),
      ) ??
      settings.providers.find((entry) =>
        entry.bias.some((tag) => tag.toLowerCase() === defaultCap),
      ) ??
      settings.providers[0];
    if (matched?.model.includes("/")) {
      const slash = matched.model.indexOf("/");
      return { provider: matched.model.slice(0, slash), model: matched.model.slice(slash + 1) };
    }
  }
  return undefined;
}
