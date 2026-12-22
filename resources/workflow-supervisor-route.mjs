/**
 * 监督者路由：难度启发式 + 钉死/档位/capability 优先级解析。
 * 纯函数，供 workflow-agent 与单测共用（无 I/O）。
 */

/** @typedef {"easy" | "standard" | "hard"} SuperviseTier */
/** @typedef {"inline" | "workflow" | "auto"} SuperviseMode */

/**
 * @param {unknown} v
 * @returns {Record<string, unknown> | null}
 */
function asRecord(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? /** @type {Record<string, unknown>} */ (v) : null;
}

/**
 * @param {unknown} workflow
 * @returns {Record<string, unknown>}
 */
export function readSupervisorSpec(workflow) {
  return asRecord(asRecord(workflow)?.spec)?.supervisor
    ? /** @type {Record<string, unknown>} */ (asRecord(asRecord(workflow)?.spec)?.supervisor)
    : {};
}

/**
 * @param {unknown} workflow
 * @returns {SuperviseMode}
 */
export function supervisorMode(workflow) {
  const mode = String(readSupervisorSpec(workflow).mode ?? "auto").trim().toLowerCase();
  if (mode === "inline" || mode === "workflow" || mode === "auto") return mode;
  return "auto";
}

/**
 * 规则启发式：空图种子 / 失败 → hard；高 patch 或大量 pending → hard/standard；否则 easy。
 *
 * @param {{
 *   settledStepId?: string;
 *   result?: { success?: boolean };
 *   run?: { livePatchCount?: number; tasks?: Record<string, { status?: string }> };
 *   workflow?: { spec?: { steps?: unknown[] } };
 * }} input
 * @returns {SuperviseTier}
 */
export function scoreSuperviseDifficulty(input) {
  return explainSuperviseDifficulty(input).tier;
}

/**
 * 与 scoreSuperviseDifficulty 同一判定，附带可读理由（写入 supervisor.route 事件）。
 * @returns {{ tier: SuperviseTier; reason: string }}
 */
export function explainSuperviseDifficulty(input) {
  const settledStepId = String(input.settledStepId ?? "");
  const success = input.result?.success !== false;
  const tasks = input.run?.tasks ?? {};
  const taskList = Object.values(tasks);
  const stepCount = Array.isArray(input.workflow?.spec?.steps)
    ? input.workflow.spec.steps.length
    : taskList.length;
  const pending = taskList.filter((t) => t?.status === "pending" || t?.status === "queued").length;
  const patchCount = Number(input.run?.livePatchCount ?? 0) || 0;

  if (settledStepId === "__seed__" || stepCount === 0) {
    return { tier: "hard", reason: "seed step on empty graph" };
  }
  if (!success) return { tier: "hard", reason: `step ${settledStepId || "?"} failed` };
  if (patchCount >= 8 || pending >= 6) {
    return { tier: "hard", reason: `high churn (patchCount=${patchCount}, pending=${pending})` };
  }
  if (patchCount >= 3 || pending >= 3 || stepCount >= 24) {
    return { tier: "standard", reason: `moderate churn (patchCount=${patchCount}, pending=${pending}, steps=${stepCount})` };
  }
  return { tier: "easy", reason: "steady state" };
}

/**
 * 监督难度档 → VAS effort 五档（minimal/low/medium/high/max，见 src/shared/effort-map.ts）的映射：
 * easy→low，standard→medium，hard→high。仅作事件归因外显，不改路由行为。
 */
export function supervisorTierEffort(tier) {
  if (tier === "hard") return "high";
  if (tier === "standard") return "medium";
  return "low";
}

/**
 * @param {Record<string, unknown>} tierSpec
 * @returns {{ capability?: string; provider?: string; model?: string }}
 */
function normalizeTierpec(tierSpec) {
  const capability =
    typeof tierSpec.capability === "string" && tierSpec.capability.trim()
      ? tierSpec.capability.trim()
      : undefined;
  const provider =
    typeof tierSpec.provider === "string" && tierSpec.provider.trim()
      ? tierSpec.provider.trim()
      : undefined;
  const model =
    typeof tierSpec.model === "string" && tierSpec.model.trim() ? tierSpec.model.trim() : undefined;
  return { capability, provider, model };
}

/**
 * @param {unknown} workflow
 * @param {SuperviseTier} tier
 */
export function readTierOverride(workflow, tier) {
  const routing = asRecord(readSupervisorSpec(workflow).routing);
  const tiers = asRecord(routing?.tiers);
  const raw = asRecord(tiers?.[tier]);
  return raw ? normalizeTierpec(raw) : {};
}

/**
 * 从 host routes 表解析一条可用 route。
 * @param {Record<string, unknown>} hostRoutes
 * @param {{ capability?: string; provider?: string; model?: string }} hint
 * @param {(routes: object, opts: object) => unknown} pickRoute
 */
export function lookupRoute(hostRoutes, hint, pickRoute) {
  const routes = hostRoutes && typeof hostRoutes === "object" ? hostRoutes : {};
  const provider = hint.provider?.trim();
  const model = hint.model?.trim();
  if (provider && model) {
    const key = `${provider}/${model}`;
    const byKey = pickRoute(routes, { model: key });
    if (byKey) return { route: byKey, via: "pinned", key };
    // 扫描表内 model 字段匹配
    for (const [k, v] of Object.entries(routes)) {
      if (k === "__default__") continue;
      if (!v || typeof v !== "object") continue;
      const r = /** @type {Record<string, unknown>} */ (v);
      const rm = typeof r.model === "string" ? r.model : "";
      const rp = typeof r.provider === "string" ? r.provider : "";
      if (rm === model || rm.endsWith(`/${model}`) || (rp === provider && rm === model)) {
        return { route: v, via: "pinned-scan", key: k };
      }
    }
    // 合成最小 route（调用方需有 apiKey；无则仍返回供诊断）
    return {
      route: {
        kind: "openai-compatible",
        provider,
        model,
        baseURL: "",
        apiKey: "",
      },
      via: "pinned-synth",
      key,
      synthetic: true,
    };
  }
  if (model?.includes("/")) {
    const hit = pickRoute(routes, { model });
    if (hit) return { route: hit, via: "model", key: model };
  }
  if (hint.capability) {
    const hit = pickRoute(routes, { capability: hint.capability });
    if (hit) return { route: hit, via: "capability", key: hint.capability };
  }
  const fallback = pickRoute(routes, {});
  if (fallback) return { route: fallback, via: "default", key: "__default__" };
  return { route: null, via: "none", key: "" };
}

/**
 * 路由优先级：YAML 钉死 provider+model → 档位 → supervisor.capability → 全局默认。
 *
 * @param {object} opts
 * @param {unknown} opts.workflow
 * @param {SuperviseTier} opts.tier
 * @param {Record<string, unknown>} opts.hostRoutes
 * @param {(routes: object, opts: object) => unknown} opts.pickRoute
 * @param {string} [opts.defaultCapability]
 */
export function resolveSupervisorRoute(opts) {
  const wf = opts.workflow;
  const tier = opts.tier;
  const hostRoutes = opts.hostRoutes ?? {};
  const pickRoute = opts.pickRoute;
  const defaultCapability =
    typeof opts.defaultCapability === "string" && opts.defaultCapability.trim()
      ? opts.defaultCapability.trim()
      : "analysis";

  const spec = readSupervisorSpec(wf);
  const pinnedProvider =
    typeof spec.provider === "string" && spec.provider.trim() ? spec.provider.trim() : "";
  const pinnedModel = typeof spec.model === "string" && spec.model.trim() ? spec.model.trim() : "";

  if (pinnedProvider && pinnedModel) {
    const found = lookupRoute(hostRoutes, { provider: pinnedProvider, model: pinnedModel }, pickRoute);
    if (found.route && !found.synthetic) {
      return {
        tier,
        route: found.route,
        via: "pinned",
        provider: pinnedProvider,
        model: pinnedModel,
        capability: null,
      };
    }
    // 钉死但表中无完整凭证：仍返回 synthetic 供调用方报错/回落
    if (found.route) {
      return {
        tier,
        route: found.route,
        via: "pinned",
        provider: pinnedProvider,
        model: pinnedModel,
        capability: null,
        synthetic: true,
      };
    }
  }

  const tierHint = readTierOverride(wf, tier);
  if (tierHint.provider && tierHint.model) {
    const found = lookupRoute(hostRoutes, tierHint, pickRoute);
    if (found.route && !found.synthetic) {
      return {
        tier,
        route: found.route,
        via: `tier:${tier}`,
        provider: tierHint.provider,
        model: tierHint.model,
        capability: tierHint.capability ?? null,
      };
    }
  }
  if (tierHint.capability) {
    const found = lookupRoute(hostRoutes, { capability: tierHint.capability }, pickRoute);
    if (found.route) {
      return {
        tier,
        route: found.route,
        via: `tier:${tier}`,
        provider: typeof found.route.provider === "string" ? found.route.provider : null,
        model: typeof found.route.model === "string" ? found.route.model : null,
        capability: tierHint.capability,
      };
    }
  }

  const cap =
    typeof spec.capability === "string" && spec.capability.trim()
      ? spec.capability.trim()
      : defaultCapability;
  const found = lookupRoute(hostRoutes, { capability: cap }, pickRoute);
  return {
    tier,
    route: found.route,
    via: found.via === "none" ? "none" : "capability",
    provider: found.route && typeof found.route.provider === "string" ? found.route.provider : null,
    model: found.route && typeof found.route.model === "string" ? found.route.model : null,
    capability: cap,
  };
}
