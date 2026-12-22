/**
 * 机器级 workflow settings.json 的归一化（引擎侧）。
 *
 * 与 src/shared/workflow-settings.ts 的 normalizeWorkflowSettings 同语义：绑定去重键为
 * `capability@difficulty`，`models[]` 优先、旧 `model` 字段回落。抽成独立模块以便单测
 * （workflow-agent.mjs 本体有 stdin/readline 副作用，不可直接 import）。
 */

/** 与 src/shared/workflow-settings.ts 默认值对齐（VAS Desktop 偏安全）。 */
export function defaultMachineSettings() {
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

export function normalizeMachineSettings(raw) {
  const fallback = defaultMachineSettings();
  const base = raw && typeof raw === "object" ? raw : {};
  const onFailure =
    base.defaultOnFailure === "fail" ||
    base.defaultOnFailure === "skip" ||
    base.defaultOnFailure === "compensate" ||
    base.defaultOnFailure === "heal"
      ? base.defaultOnFailure
      : fallback.defaultOnFailure;
  const scriptPolicy =
    base.scriptPolicy === "allow" ||
    base.scriptPolicy === "deny" ||
    base.scriptPolicy === "workspace-only"
      ? base.scriptPolicy
      : fallback.scriptPolicy;
  const defaultCapability =
    (typeof base.defaultCapability === "string" && base.defaultCapability.trim()) ||
    (typeof base.defaultBias === "string" && base.defaultBias.trim()) ||
    fallback.defaultCapability;
  const capabilityBindings = [];
  if (Array.isArray(base.capabilityBindings)) {
    const seen = new Set();
    for (const entry of base.capabilityBindings) {
      if (!entry || typeof entry !== "object") continue;
      const capability = typeof entry.capability === "string" ? entry.capability.trim() : "";
      // models[]（难度维 + 有序候选）优先，回落旧 model 字段 —— 与 normalizeCapabilityBindings 同语义。
      // 注意：**去重保序**（TS 侧 normalizeModels 同样处理；行为分歧由
      // tests/workflow-settings-conformance.test.ts 对拍守护）
      const candidateModels = [];
      for (const rawModel of Array.isArray(entry.models) ? entry.models : []) {
        if (typeof rawModel !== "string") continue;
        const m = rawModel.trim();
        if (!m.includes("/") || candidateModels.includes(m)) continue;
        candidateModels.push(m);
      }
      const legacyModel = typeof entry.model === "string" ? entry.model.trim() : "";
      if (candidateModels.length === 0 && legacyModel.includes("/")) candidateModels.push(legacyModel);
      if (!capability || candidateModels.length === 0) continue;
      const difficulty =
        entry.difficulty === "easy" || entry.difficulty === "hard" ? entry.difficulty : "standard";
      // 去重键与 TS 侧 capabilityBindingKey 一致（cap@tier）
      const key = `${capability.toLowerCase()}@${difficulty}`;
      if (seen.has(key)) continue;
      seen.add(key);
      capabilityBindings.push({ capability, difficulty, models: candidateModels });
    }
  }
  const providers = [];
  if (Array.isArray(base.providers)) {
    for (const entry of base.providers) {
      if (!entry || typeof entry !== "object") continue;
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      const model = typeof entry.model === "string" ? entry.model.trim() : "";
      if (!id || !model.includes("/")) continue;
      const bias = Array.isArray(entry.bias)
        ? entry.bias.filter((b) => typeof b === "string" && b.trim()).map((b) => b.trim())
        : ["coding"];
      providers.push({ id, model, bias: bias.length ? bias : ["coding"] });
    }
  }
  const retries =
    typeof base.defaultRetries === "number" && Number.isInteger(base.defaultRetries) && base.defaultRetries >= 0
      ? base.defaultRetries
      : fallback.defaultRetries;
  const defaultRole =
    (typeof base.defaultRole === "string" && base.defaultRole.trim()) || defaultCapability;
  const defaultDomain =
    (typeof base.defaultDomain === "string" && base.defaultDomain.trim()) || "general";
  const routeBindings = [];
  const routeSeen = new Set();
  const pushRoute = (domain, difficulty, role, models) => {
    const d = String(domain || "general").trim().toLowerCase();
    const diff = String(difficulty || "standard").trim().toLowerCase();
    const r = String(role || "").trim().toLowerCase();
    if (!r || !models.length) return;
    const key = `${d}@${diff}@${r}`;
    if (routeSeen.has(key)) return;
    routeSeen.add(key);
    routeBindings.push({ domain: d, difficulty: diff, role: r, models });
  };
  if (Array.isArray(base.routeBindings)) {
    for (const entry of base.routeBindings) {
      if (!entry || typeof entry !== "object") continue;
      const models = [];
      for (const rawModel of Array.isArray(entry.models) ? entry.models : []) {
        if (typeof rawModel !== "string") continue;
        const m = rawModel.trim();
        if (!m.includes("/") || models.includes(m)) continue;
        models.push(m);
      }
      const role =
        (typeof entry.role === "string" && entry.role.trim()) ||
        (typeof entry.capability === "string" && entry.capability.trim()) ||
        "";
      pushRoute(entry.domain, entry.difficulty, role, models);
    }
  }
  if (routeBindings.length === 0) {
    for (const entry of capabilityBindings) {
      const role = entry.capability.trim().toLowerCase();
      const domain = role.includes(".") ? role.split(".")[0] : "general";
      pushRoute(domain, entry.difficulty, role, entry.models);
    }
  }
  return {
    providers,
    defaultBias: defaultCapability,
    defaultCapability,
    defaultRole,
    defaultDomain,
    routeBindings,
    capabilityBindings,
    defaultRetries: retries,
    defaultOnFailure: onFailure,
    maxRetainedRuns:
      typeof base.maxRetainedRuns === "number" && base.maxRetainedRuns >= 0
        ? base.maxRetainedRuns
        : fallback.maxRetainedRuns,
    maxRunAgeDays:
      typeof base.maxRunAgeDays === "number" && base.maxRunAgeDays >= 0
        ? base.maxRunAgeDays
        : fallback.maxRunAgeDays,
    scriptPolicy,
  };
}

/**
 * 按 (capability, tier) 查绑定候选路由；缺该档回落 standard。
 * 与 pickRoute 的 cap@tier → cap@standard 同序。
 */
export function findMachineBindingRoute(settings, capability, tier, domain) {
  const role = String(capability ?? "").trim().toLowerCase();
  if (!role) return undefined;
  const want = String(tier || "standard").trim().toLowerCase() || "standard";
  const d = String(domain || "general").trim().toLowerCase() || "general";
  const routes = settings?.routeBindings ?? [];
  const match = (dom, diff) =>
    routes.find(
      (entry) =>
        entry.role === role &&
        entry.domain === dom &&
        (entry.difficulty || "standard") === diff,
    );
  let binding =
    match(d, want) ||
    (d !== "general" ? match("general", want) : undefined) ||
    (want !== "standard" ? match(d, "standard") : undefined) ||
    (d !== "general" && want !== "standard" ? match("general", "standard") : undefined);
  if (!binding) {
    const matchCap = (t) =>
      (settings?.capabilityBindings ?? []).find(
        (entry) =>
          entry.capability.trim().toLowerCase() === role && (entry.difficulty ?? "standard") === t,
      );
    binding = matchCap(want) ?? (want === "standard" ? undefined : matchCap("standard"));
    return binding?.models?.find((m) => typeof m === "string" && m.includes("/"));
  }
  return binding?.models?.find((m) => typeof m === "string" && m.includes("/"));
}
