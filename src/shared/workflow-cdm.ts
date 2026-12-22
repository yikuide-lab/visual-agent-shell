/**
 * 概念工作流（CWF）与物理绑定（PWF）辅助。
 * YAML 声明 domain / role / difficulty / deps / type；provider/model 留在本机 settings。
 * 旧 capability 读入时迁为 role（无独立 role 时）。
 * 可选物理策略覆盖：retries / on_failure（省略则继承机器默认）。
 */
import * as YAML from "yaml";
import {
  bindingModelCandidates,
  capabilityBindingKey,
  isAvailableBindingModel,
  isOnFailurePolicy,
  pickAvailableBindingModel,
  resolveDefaultDomain,
  resolveDefaultRole,
  resolveModelRoute,
  routeBindingKey,
  type DifficultyTier,
  type WorkflowCapabilityBinding,
  type WorkflowOnFailurePolicy,
  type WorkflowRouteBinding,
  type WorkflowSettings,
} from "./workflow-settings";

export const LLM_STEP_TYPES = new Set(["llm", "task"]);

/** `use` 步骤的参数壳（原样保留，交给引擎/宿主解释）。 */
export interface ConceptualStepWith {
  operation?: string;
  args?: Record<string, unknown>;
  prompt?: string;
  selector?: unknown;
  /** 引擎/宿主未来扩展字段：原样保留，避免属性面板一编辑就丢。 */
  [key: string]: unknown;
}

export interface ConceptualStep {
  id: string;
  type: string;
  deps: string[];
  /** @deprecated 读入迁 role；新 YAML 用 role */
  capability?: string;
  /** 所属领域 id */
  domain?: string;
  /** 步骤难度（可覆盖运行档） */
  difficulty?: string;
  /** 物理泄漏：概念工作流应避免写入 */
  model?: string;
  /**
   * 本机步骤模型固定（step pin）—— 只存在于本机运行视图，不写入 YAML。
   * 由 `workflow-step-pins.ts` 在启动/预览时注入。
   */
  modelPin?: string;
  role?: string;
  /**
   * task 步挂载的编程内核（ephemeral）。有值时走 host/run_ephemeral_task；
   * 省略则走 Host LLM / 普通 task。
   */
  kernel?: string;
  prompt?: string;
  run?: string;
  question?: string;
  options?: string[];
  pass?: string[];
  ref?: string;
  /** use 步骤：资源 URI（tool/mcp/agent/workflow） */
  resource?: string;
  /** use 步骤：发现或调用 */
  action?: "discover" | "invoke";
  /** use 步骤：operation / args / prompt / selector */
  with?: ConceptualStepWith;
  /** use 步骤超时（秒） */
  timeout?: number;
  /** knowledge 步骤：检索问题（支持 {{ }} 变量） */
  query?: string;
  /** knowledge 步骤：project / global / team / remote / all */
  scope?: string | string[];
  /** knowledge 步骤：返回条数（1–8） */
  limit?: number;
  /** knowledge 步骤：标签过滤 */
  tags?: string[];
  /** 节点级覆盖机器 defaultRetries；省略=继承 */
  retries?: number;
  /** 节点级覆盖机器 defaultOnFailure；省略=继承 */
  onFailure?: WorkflowOnFailurePolicy;
  /** 文档修改等步骤的字符串参数（document / suggestions / path） */
  inputs?: Record<string, string>;
  /** 为真时，本步正文收成单一叙述，去掉可追溯多个模型的署名 */
  unifyOutput?: boolean;
}

/** 物理路由解析来源（PWF 细节面板用）。 */
export type PhysicalRouteSource =
  | "step-pin"
  | "pinned-model"
  | "capability-binding"
  | "role-binding"
  | "providers-bias"
  | "unbound";

export interface PhysicalStepResolution {
  route?: string;
  source: PhysicalRouteSource;
  /** 生效角色（步骤 role / 旧 capability / 机器默认） */
  effectiveCapability: string;
  effectiveRole: string;
  effectiveDomain: string;
  /** 生效难度（运行时传入；缺省 standard） */
  effectiveDifficulty: DifficultyTier;
  /** YAML step.role（未写则为空） */
  stepRole?: string;
  /**
   * 写了 role 但未命中路由绑定，当前路由来自回退。
   * 预检用 warning，避免「设置里有模型却报没配 provider」。
   */
  roleUnbound: boolean;
  /** 步骤未写 role/capability，正使用机器默认 */
  capabilityInherited: boolean;
  /** 是否写了 retries / on_failure 覆盖 */
  retriesOverridden: boolean;
  onFailureOverridden: boolean;
  effectiveRetries: number;
  effectiveOnFailure: WorkflowOnFailurePolicy;
}

export function parseWorkflowDoc(yaml: string): unknown {
  return YAML.parse(yaml);
}

/** 保留 use.with 的全部安全字段（含宿主扩展），已知字段做类型收窄。 */
function stepWith(value: unknown): ConceptualStepWith | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  const out: ConceptualStepWith = {};
  for (const [key, item] of Object.entries(r)) {
    if (!key || key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = item;
  }
  if (typeof out.operation !== "string") delete out.operation;
  if (
    out.args === undefined ||
    !out.args ||
    typeof out.args !== "object" ||
    Array.isArray(out.args)
  ) {
    delete out.args;
  }
  if (typeof out.prompt !== "string") delete out.prompt;
  return Object.keys(out).length > 0 ? out : undefined;
}

function scopeValue(value: unknown): string | string[] | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string")) {
    return value.map((v) => v.trim()).filter(Boolean);
  }
  return undefined;
}

export function extractConceptualSteps(parsed: unknown): ConceptualStep[] {
  const root = parsed as { spec?: { steps?: unknown } } | null | undefined;
  const steps = root?.spec?.steps;
  if (!Array.isArray(steps)) return [];
  return steps
    .filter((s) => s && typeof (s as { id?: unknown }).id === "string")
    .map((s) => {
      const obj = s as Record<string, unknown>;
      const retriesRaw = obj.retries;
      const retries =
        typeof retriesRaw === "number" && Number.isInteger(retriesRaw) && retriesRaw >= 0
          ? retriesRaw
          : undefined;
      const onFailure = isOnFailurePolicy(obj.on_failure) ? obj.on_failure : undefined;
      const action =
        obj.action === "discover" || obj.action === "invoke" ? obj.action : undefined;
      return {
        id: obj.id as string,
        type: typeof obj.type === "string" ? obj.type : "task",
        deps: Array.isArray(obj.deps) ? obj.deps.filter((d): d is string => typeof d === "string") : [],
        capability: typeof obj.capability === "string" ? obj.capability : undefined,
        domain: typeof obj.domain === "string" ? obj.domain : undefined,
        difficulty: typeof obj.difficulty === "string" ? obj.difficulty : undefined,
        model: typeof obj.model === "string" ? obj.model : undefined,
        role:
          typeof obj.role === "string"
            ? obj.role
            : typeof obj.capability === "string"
              ? obj.capability
              : undefined,
        kernel: typeof obj.kernel === "string" ? obj.kernel : undefined,
        prompt: typeof obj.prompt === "string" ? obj.prompt : undefined,
        run: typeof obj.run === "string" ? obj.run : undefined,
        question: typeof obj.question === "string" ? obj.question : undefined,
        options: Array.isArray(obj.options) ? obj.options.filter((d): d is string => typeof d === "string") : undefined,
        pass: Array.isArray(obj.pass) ? obj.pass.filter((d): d is string => typeof d === "string") : undefined,
        ref: typeof obj.ref === "string" ? obj.ref : undefined,
        resource: typeof obj.resource === "string" ? obj.resource : undefined,
        action,
        with: stepWith(obj.with),
        timeout:
          typeof obj.timeout === "number" && Number.isFinite(obj.timeout) && obj.timeout >= 0
            ? obj.timeout
            : undefined,
        query: typeof obj.query === "string" ? obj.query : undefined,
        scope: scopeValue(obj.scope),
        limit:
          typeof obj.limit === "number" && Number.isInteger(obj.limit) && obj.limit >= 1
            ? obj.limit
            : undefined,
        tags: Array.isArray(obj.tags)
          ? obj.tags.filter((d): d is string => typeof d === "string")
          : undefined,
        retries,
        onFailure,
        inputs: stringInputs(obj.inputs),
        unifyOutput: obj.unify_output === true ? true : undefined,
      };
    });
}

/** 步骤 YAML 是否写了物理 model（概念层不应保留）。 */
export function stepHasPhysicalModelPin(step: Pick<ConceptualStep, "model">): boolean {
  return typeof step.model === "string" && step.model.trim().length > 0;
}

/**
 * 从 YAML 剥离各步骤的 model 字段（CWF 纯化）。
 * 返回剥离后的文本与被清理的步骤 id。
 */
export function stripPhysicalModelsFromYaml(yaml: string): { yaml: string; strippedIds: string[] } {
  let root: unknown;
  try {
    root = YAML.parse(yaml);
  } catch {
    return { yaml, strippedIds: [] };
  }
  const doc = asRecord(root);
  const spec = asRecord(doc.spec);
  const steps = Array.isArray(spec.steps) ? spec.steps : [];
  const strippedIds: string[] = [];
  const nextSteps = steps.map((raw) => {
    const s = asRecord(raw);
    if (typeof s.model === "string" && s.model.trim()) {
      if (typeof s.id === "string") strippedIds.push(s.id);
      const { model: _m, ...rest } = s;
      return rest;
    }
    return raw;
  });
  if (strippedIds.length === 0) return { yaml, strippedIds: [] };
  spec.steps = nextSteps;
  doc.spec = spec;
  return { yaml: YAML.stringify(doc, { lineWidth: 0 }), strippedIds };
}

/** 运行所需的角色（去重、小写稳定序）。缺省用 defaultRole。 */
export function collectNeededCapabilities(
  steps: ConceptualStep[],
  settings: Pick<
    WorkflowSettings,
    "defaultCapability" | "defaultBias" | "defaultRole"
  >,
): string[] {
  const fallback = resolveDefaultRole(settings).toLowerCase();
  const set = new Set<string>();
  for (const step of steps) {
    if (!LLM_STEP_TYPES.has(step.type)) continue;
    const role = (step.role ?? step.capability ?? fallback).trim().toLowerCase();
    if (role) set.add(role);
  }
  return [...set].sort();
}

/** 收集步骤所需 (domain, difficulty, role) 三元组（difficulty 缺省 standard）。 */
export function collectNeededRouteKeys(
  steps: ConceptualStep[],
  settings: Pick<
    WorkflowSettings,
    "defaultCapability" | "defaultBias" | "defaultRole" | "defaultDomain"
  >,
  runtimeDifficulty: string = "standard",
): Array<{ domain: string; difficulty: string; role: string; key: string }> {
  const defaultRole = resolveDefaultRole(settings).toLowerCase();
  const defaultDomain = resolveDefaultDomain(settings).toLowerCase();
  const out: Array<{ domain: string; difficulty: string; role: string; key: string }> = [];
  const seen = new Set<string>();
  for (const step of steps) {
    if (!LLM_STEP_TYPES.has(step.type)) continue;
    const role = (step.role ?? step.capability ?? defaultRole).trim().toLowerCase();
    const domain = (step.domain ?? defaultDomain).trim().toLowerCase() || "general";
    const difficulty =
      (step.difficulty ?? runtimeDifficulty).trim().toLowerCase() || "standard";
    if (!role) continue;
    const key = routeBindingKey(domain, difficulty, role);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ domain, difficulty, role, key });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

export function unboundCapabilities(
  needed: readonly string[],
  bindings: readonly WorkflowCapabilityBinding[] | undefined,
  routeBindings?: readonly WorkflowRouteBinding[],
): string[] {
  const bound = new Set<string>();
  for (const b of routeBindings ?? []) bound.add(b.role.trim().toLowerCase());
  for (const b of bindings ?? []) bound.add(b.capability.trim().toLowerCase());
  return needed.filter((c) => !bound.has(c));
}

export function unboundRouteKeys(
  needed: readonly { domain: string; difficulty: string; role: string; key: string }[],
  routeBindings: readonly WorkflowRouteBinding[] | undefined,
): typeof needed {
  const bound = new Set(
    (routeBindings ?? []).map((b) => routeBindingKey(b.domain, b.difficulty, b.role)),
  );
  return needed.filter((n) => !bound.has(n.key));
}

export function physicalRouteForStep(
  step: ConceptualStep,
  settings: WorkflowSettings,
  difficulty: DifficultyTier = "standard",
  availableRouteValues?: ReadonlySet<string> | readonly string[] | null,
): string | undefined {
  return describePhysicalStep(step, settings, difficulty, availableRouteValues).route;
}

/** PWF：解析路由来源 + 策略继承/覆盖，供细节面板与角标。 */
export function describePhysicalStep(
  step: ConceptualStep,
  settings: WorkflowSettings,
  difficulty: DifficultyTier = "standard",
  availableRouteValues?: ReadonlySet<string> | readonly string[] | null,
): PhysicalStepResolution {
  const defaultRole = resolveDefaultRole(settings);
  const defaultDomain = resolveDefaultDomain(settings);
  const hasStepRole =
    (typeof step.role === "string" && !!step.role.trim()) ||
    (typeof step.capability === "string" && !!step.capability.trim());
  const capabilityInherited = !hasStepRole;
  const effectiveRole = capabilityInherited
    ? defaultRole
    : (step.role ?? step.capability)!.trim();
  const effectiveCapability = effectiveRole;
  const effectiveDomain = (
    typeof step.domain === "string" && step.domain.trim()
      ? step.domain.trim()
      : defaultDomain
  ).toLowerCase();
  const stepDiff =
    typeof step.difficulty === "string" && step.difficulty.trim()
      ? (step.difficulty.trim().toLowerCase() as DifficultyTier)
      : difficulty;
  const tier: DifficultyTier =
    stepDiff === "easy" || stepDiff === "hard" ? stepDiff : "standard";

  const stepRole =
    typeof step.role === "string" && step.role.trim()
      ? step.role.trim()
      : typeof step.capability === "string" && step.capability.trim()
        ? step.capability.trim()
        : undefined;

  const routes = settings.routeBindings ?? [];
  const findRoute = (
    domain: string,
    role: string,
    diff: string,
  ): WorkflowRouteBinding | undefined => {
    const r = role.toLowerCase();
    const d = domain.toLowerCase();
    const want = diff.toLowerCase();
    return (
      routes.find(
        (e) =>
          e.role === r && e.domain === d && (e.difficulty || "standard") === want,
      ) ??
      (d !== "general"
        ? routes.find(
            (e) =>
              e.role === r &&
              e.domain === "general" &&
              (e.difficulty || "standard") === want,
          )
        : undefined) ??
      (want !== "standard"
        ? routes.find(
            (e) =>
              e.role === r && e.domain === d && (e.difficulty || "standard") === "standard",
          )
        : undefined)
    );
  };

  // 旧 capabilityBindings 回落
  const legacy = settings.capabilityBindings ?? [];
  const findLegacy = (key: string, t: DifficultyTier): WorkflowCapabilityBinding | undefined => {
    const lower = key.toLowerCase();
    return (
      legacy.find(
        (entry) =>
          entry.capability.trim().toLowerCase() === lower &&
          (entry.difficulty ?? "standard") === t,
      ) ??
      (t === "standard"
        ? undefined
        : legacy.find(
            (entry) =>
              entry.capability.trim().toLowerCase() === lower &&
              (entry.difficulty ?? "standard") === "standard",
          ))
    );
  };

  let source: PhysicalRouteSource = "unbound";
  let route: string | undefined;
  const allowed =
    availableRouteValues == null
      ? undefined
      : availableRouteValues instanceof Set
        ? availableRouteValues
        : new Set([...availableRouteValues].map((v) => v.trim()).filter(Boolean));
  const routeStillUsable = (value: string): boolean =>
    !allowed || isAvailableBindingModel(value, allowed);

  // 与运行时 pickRoute 同序：步骤固定优先于角色绑定。
  // 旧实现把 role-binding 放在 pinned 之前，导致 PWF 显示与实跑不一致。
  // 传入 availableRouteValues 时跳过已下线路由（套餐删模残留），避免运行视图假阳性。
  const pin = typeof step.modelPin === "string" ? step.modelPin.trim() : "";
  const yamlPin = typeof step.model === "string" ? step.model.trim() : "";
  if (pin && routeStillUsable(pin)) {
    source = "step-pin";
    route = pin;
  } else if (yamlPin && routeStillUsable(yamlPin)) {
    source = "pinned-model";
    route = yamlPin;
  } else {
    const hit = findRoute(effectiveDomain, effectiveRole, tier);
    const bound = pickAvailableBindingModel(hit?.models, allowed);
    if (bound) {
      source = "role-binding";
      route = bound;
    } else {
      const legacyHit = findLegacy(effectiveRole, tier);
      const legacyBound = pickAvailableBindingModel(bindingModelCandidates(legacyHit), allowed);
      if (legacyBound) {
        source = "capability-binding";
        route = legacyBound;
      } else {
        const bias = resolveModelRoute(settings, {
          model: undefined,
          capability: step.capability,
          role: step.role,
        });
        if (bias) {
          const biasRoute = `${bias.provider}/${bias.model}`;
          if (routeStillUsable(biasRoute)) {
            source = "providers-bias";
            route = biasRoute;
          }
        }
      }
    }
  }
  const roleUnbound =
    Boolean(stepRole) &&
    source !== "step-pin" &&
    source !== "pinned-model" &&
    source !== "role-binding";

  const retriesOverridden = typeof step.retries === "number";
  const onFailureOverridden = Boolean(step.onFailure);
  return {
    route,
    source,
    effectiveCapability,
    effectiveRole,
    effectiveDomain,
    effectiveDifficulty: tier,
    stepRole,
    roleUnbound,
    capabilityInherited,
    retriesOverridden,
    onFailureOverridden,
    effectiveRetries: retriesOverridden ? step.retries! : settings.defaultRetries,
    effectiveOnFailure: onFailureOverridden ? step.onFailure! : settings.defaultOnFailure,
  };
}

export function stepHasPhysicalOverrides(step: ConceptualStep): boolean {
  return typeof step.retries === "number" || Boolean(step.onFailure);
}

export function physicalRouteSourceLabel(source: PhysicalRouteSource): string {
  switch (source) {
    case "step-pin":
      return "本机步骤固定";
    case "pinned-model":
      return "步骤已固定模型";
    case "capability-binding":
      return "本机能力绑定";
    case "role-binding":
      return "按 role 绑定";
    case "providers-bias":
      return "提供方偏好回退";
    default:
      return "未绑定";
  }
}

export function layerOf(steps: ConceptualStep[]): Map<string, number> {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const cache = new Map<string, number>();
  const depth = (id: string, stack = new Set<string>()): number => {
    if (cache.has(id)) return cache.get(id)!;
    if (stack.has(id)) return 0;
    stack.add(id);
    const s = byId.get(id);
    const d = !s || s.deps.length === 0 ? 0 : 1 + Math.max(...s.deps.map((p) => depth(p, stack)));
    cache.set(id, d);
    return d;
  };
  for (const s of steps) depth(s.id);
  return cache;
}

function stringInputs(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "string") out[key] = item;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export type ConceptualStepPatch = Partial<
  Omit<ConceptualStep, "retries" | "onFailure" | "timeout" | "limit" | "kernel">
> & {
  id: string;
  /** null = 恢复机器默认（删除字段） */
  retries?: number | null;
  /** null = 恢复机器默认（删除字段） */
  onFailure?: WorkflowOnFailurePolicy | null;
  /** null = 删除 use.timeout */
  timeout?: number | null;
  /** null = 删除 knowledge.limit */
  limit?: number | null;
  /** null / "" = 删除 task.kernel（回落 Host LLM） */
  kernel?: string | null;
};

export function upsertConceptualStep(yaml: string, patch: ConceptualStepPatch): string {
  const root = asRecord(YAML.parse(yaml) ?? {});
  const spec = asRecord(root.spec);
  const steps = Array.isArray(spec.steps) ? [...spec.steps] : [];
  const idx = steps.findIndex((s) => asRecord(s).id === patch.id);
  const prev = idx >= 0 ? asRecord(steps[idx]) : { id: patch.id, type: patch.type ?? "llm" };
  const next: Record<string, unknown> = { ...prev, id: patch.id };
  if (patch.type !== undefined) next.type = patch.type;
  if (patch.deps !== undefined) {
    if (patch.deps.length === 0) delete next.deps;
    else next.deps = patch.deps;
  }
  if (patch.capability !== undefined) {
    if (patch.capability.trim()) next.capability = patch.capability.trim();
    else delete next.capability;
  }
  if (patch.domain !== undefined) {
    if (patch.domain.trim()) next.domain = patch.domain.trim();
    else delete next.domain;
  }
  if (patch.difficulty !== undefined) {
    if (patch.difficulty.trim()) next.difficulty = patch.difficulty.trim();
    else delete next.difficulty;
  }
  if (patch.role !== undefined) {
    if (patch.role.trim()) next.role = patch.role.trim();
    else delete next.role;
  }
  if ("kernel" in patch) {
    if (patch.kernel === null || patch.kernel === undefined || !String(patch.kernel).trim()) {
      delete next.kernel;
    } else {
      next.kernel = String(patch.kernel).trim();
    }
  }
  if (patch.prompt !== undefined) {
    if (patch.prompt) next.prompt = patch.prompt;
    else delete next.prompt;
  }
  if (patch.run !== undefined) {
    if (patch.run) next.run = patch.run;
    else delete next.run;
  }
  if (patch.question !== undefined) {
    if (patch.question) next.question = patch.question;
    else delete next.question;
  }
  if (patch.options !== undefined) {
    if (patch.options.length === 0) delete next.options;
    else next.options = patch.options;
  }
  if (patch.pass !== undefined) {
    if (patch.pass.length === 0) delete next.pass;
    else next.pass = patch.pass;
  }
  if (patch.ref !== undefined) {
    if (patch.ref.trim()) next.ref = patch.ref.trim();
    else delete next.ref;
  }
  if (patch.resource !== undefined) {
    if (patch.resource.trim()) next.resource = patch.resource.trim();
    else delete next.resource;
  }
  if (patch.action !== undefined) {
    next.action = patch.action;
  }
  if (patch.with !== undefined) {
    // 以旧 with 为基底合并：未知扩展字段（宿主自定义）不会因属性面板编辑而丢失。
    const kept: Record<string, unknown> = { ...asRecord(prev.with) };
    for (const [key, value] of Object.entries(patch.with)) {
      if (!key || key === "__proto__" || key === "constructor" || key === "prototype") continue;
      if (value === undefined) delete kept[key];
      else kept[key] = value;
    }
    if (typeof kept.operation === "string") {
      if (!kept.operation.trim()) delete kept.operation;
      else kept.operation = kept.operation.trim();
    } else {
      delete kept.operation;
    }
    if (
      kept.args &&
      typeof kept.args === "object" &&
      !Array.isArray(kept.args) &&
      Object.keys(kept.args as Record<string, unknown>).length > 0
    ) {
      /* keep */
    } else {
      delete kept.args;
    }
    if (typeof kept.prompt === "string") {
      if (!kept.prompt) delete kept.prompt;
    } else {
      delete kept.prompt;
    }
    if (kept.selector === undefined) delete kept.selector;
    if (Object.keys(kept).length > 0) next.with = kept;
    else delete next.with;
  }
  if ("timeout" in patch) {
    if (patch.timeout === null || patch.timeout === undefined) delete next.timeout;
    else next.timeout = Math.max(0, Math.min(86_400, Math.floor(patch.timeout)));
  }
  if (patch.query !== undefined) {
    if (patch.query.trim()) next.query = patch.query;
    else delete next.query;
  }
  if (patch.scope !== undefined) {
    if (Array.isArray(patch.scope)) {
      if (patch.scope.length > 0) next.scope = patch.scope;
      else delete next.scope;
    } else if (patch.scope.trim()) {
      next.scope = patch.scope.trim();
    } else {
      delete next.scope;
    }
  }
  if ("limit" in patch) {
    if (patch.limit === null || patch.limit === undefined) delete next.limit;
    else next.limit = Math.max(1, Math.min(8, Math.floor(patch.limit)));
  }
  if (patch.tags !== undefined) {
    if (patch.tags.length > 0) next.tags = patch.tags;
    else delete next.tags;
  }
  if ("retries" in patch) {
    if (patch.retries === null || patch.retries === undefined) delete next.retries;
    else next.retries = Math.max(0, Math.min(20, Math.floor(patch.retries)));
  }
  if ("onFailure" in patch) {
    if (patch.onFailure === null || patch.onFailure === undefined) delete next.on_failure;
    else next.on_failure = patch.onFailure;
  }
  if (patch.inputs !== undefined) {
    const kept = Object.fromEntries(Object.entries(patch.inputs).filter(([, value]) => value !== ""));
    if (Object.keys(kept).length === 0) delete next.inputs;
    else next.inputs = kept;
  }
  if ("unifyOutput" in patch) {
    if (patch.unifyOutput) next.unify_output = true;
    else delete next.unify_output;
  }
  delete next.model;
  if (idx >= 0) steps[idx] = next;
  else steps.push(next);
  spec.steps = steps;
  root.spec = spec;
  if (!root.apiVersion) root.apiVersion = "workflow-wise/v1";
  if (!root.kind) root.kind = "Workflow";
  return YAML.stringify(root);
}

export function removeConceptualStep(yaml: string, id: string): string {
  const root = asRecord(YAML.parse(yaml) ?? {});
  const spec = asRecord(root.spec);
  const steps = Array.isArray(spec.steps) ? spec.steps : [];
  spec.steps = steps
    .map((s) => asRecord(s))
    .filter((s) => s.id !== id)
    .map((s) => {
      const deps = Array.isArray(s.deps) ? s.deps.filter((d) => d !== id) : [];
      if (deps.length === 0) {
        const { deps: _d, ...rest } = s;
        return rest;
      }
      return { ...s, deps };
    });
  root.spec = spec;
  return YAML.stringify(root);
}

/** 引擎约定：步骤 id 仅小写字母、数字与连字符。 */
export function isValidStepId(id: string): boolean {
  return /^[a-z0-9-]+$/.test(id);
}

export type RenameConceptualStepResult =
  | { ok: true; yaml: string; id: string }
  | { ok: false; reason: "empty" | "invalid" | "duplicate" | "missing" | "unchanged" };

/** 重命名步骤 id，并同步更新其它步骤 deps 中的引用。 */
export function renameConceptualStep(
  yaml: string,
  fromId: string,
  toIdRaw: string,
): RenameConceptualStepResult {
  const toId = toIdRaw.trim();
  if (!toId) return { ok: false, reason: "empty" };
  if (toId === fromId) return { ok: false, reason: "unchanged" };
  if (!isValidStepId(toId)) return { ok: false, reason: "invalid" };

  const root = asRecord(YAML.parse(yaml) ?? {});
  const spec = asRecord(root.spec);
  const steps = Array.isArray(spec.steps) ? [...spec.steps] : [];
  const idx = steps.findIndex((s) => asRecord(s).id === fromId);
  if (idx < 0) return { ok: false, reason: "missing" };
  if (steps.some((s, i) => i !== idx && asRecord(s).id === toId)) {
    return { ok: false, reason: "duplicate" };
  }

  spec.steps = steps.map((raw, i) => {
    const s = asRecord(raw);
    const next: Record<string, unknown> = { ...s };
    if (i === idx) next.id = toId;
    if (Array.isArray(s.deps)) {
      const deps = s.deps.map((d) => (d === fromId ? toId : d));
      if (deps.length === 0) delete next.deps;
      else next.deps = deps;
    }
    return next;
  });
  root.spec = spec;
  return { ok: true, yaml: YAML.stringify(root), id: toId };
}

/** 合并键：与 normalizeCapabilityBindings 去重键一致（`cap@tier`）。 */
function mergeBindingKey(b: WorkflowCapabilityBinding): string {
  return capabilityBindingKey(b.capability, b.difficulty);
}

export function mergeCapabilityBindings(
  existing: WorkflowCapabilityBinding[] | undefined,
  incoming: WorkflowCapabilityBinding[],
): WorkflowCapabilityBinding[] {
  const map = new Map<string, WorkflowCapabilityBinding>();
  for (const b of existing ?? []) map.set(mergeBindingKey(b), b);
  for (const b of incoming) {
    if (!b.capability.trim() || !b.models?.length) continue;
    map.set(mergeBindingKey(b), {
      capability: b.capability.trim(),
      difficulty: b.difficulty ?? "standard",
      models: b.models,
    });
  }
  return [...map.values()];
}

export function mergeRouteBindings(
  existing: WorkflowRouteBinding[] | undefined,
  incoming: WorkflowRouteBinding[],
): WorkflowRouteBinding[] {
  const map = new Map<string, WorkflowRouteBinding>();
  for (const b of existing ?? []) {
    map.set(routeBindingKey(b.domain, b.difficulty, b.role), b);
  }
  for (const b of incoming) {
    if (!b.role.trim() || !b.models?.length) continue;
    const domain = (b.domain || "general").trim().toLowerCase();
    const difficulty = (b.difficulty || "standard").trim().toLowerCase();
    const role = b.role.trim().toLowerCase();
    map.set(routeBindingKey(domain, difficulty, role), {
      domain,
      difficulty,
      role,
      models: b.models,
    });
  }
  return [...map.values()];
}
