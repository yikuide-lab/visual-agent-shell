/**
 * 调度期路由解析（从 workflow-agent.mjs 抽出以便单测 —— 该文件有 readline/stdin 副作用，
 * 不可直接 import，导致「真引擎按运行档取模型」此前只有间接覆盖）。
 *
 * 解析顺序（与原实现逐字一致，仅把模块级依赖改为显式入参）：
 * 1. Host 注入的真路由（含凭证），按**本次运行难度档**命中 `capability@tier`；
 * 2. `step.model` 钉死（provider/model）；
 * 3. 引擎自带 settings 的 capability 绑定（`models[]` 优先、旧 `model` 回落），同样按档回落 standard；
 * 4. settings.providers 的 bias 匹配。
 * 都未命中返回 undefined（调用方按失败处理）。
 */
import { pickRoute as defaultPickRoute } from "./workflow-llm-client.mjs";
import { findMachineBindingRoute } from "./workflow-machine-settings.mjs";

/**
 * @param {{ model?: string; capability?: string; role?: string } | undefined} step
 * @param {{
 *   hostRoutes?: Record<string, unknown>;
 *   machineSettings?: Record<string, unknown>;
 *   tier?: string;
 *   pickRoute?: (routes: Record<string, unknown>, opts: Record<string, unknown>) => unknown;
 * }} [opts]
 * @returns {{ provider: string; model: string; hostRoute?: unknown } | undefined}
 */
export function resolveStepRoute(step, opts = {}) {
  const hostRoutes = opts.hostRoutes ?? {};
  const machineSettings = opts.machineSettings ?? {};
  const tier = opts.tier;
  const pick = opts.pickRoute ?? defaultPickRoute;

  // 优先 Host 注入的真路由（含凭证）；按本次运行难度档解析 cap@tier（pickRoute 自带回落）
  // 阶段 nr0f：domain×difficulty×role 一并透传（pickRoute 内部按 triple → 回落序解析）
  const hostHit = pick(hostRoutes, {
    model: step?.model,
    capability: step?.capability,
    tier,
    domain: step?.domain,
    role: step?.role,
    difficulty: step?.difficulty,
  });
  if (hostHit) {
    const hit = /** @type {{ route?: string; model: string }} */ (hostHit);
    return {
      provider: hit.route?.split("/")[0] ?? "host",
      model: hit.model,
      hostRoute: hostHit,
    };
  }

  if (typeof step?.model === "string" && step.model.includes("/")) {
    const slash = step.model.indexOf("/");
    return { provider: step.model.slice(0, slash), model: step.model.slice(slash + 1) };
  }

  const defaultCap = String(
    machineSettings.defaultCapability || machineSettings.defaultBias || "coding",
  )
    .trim()
    .toLowerCase();
  const capabilityWant =
    typeof step?.capability === "string" ? step.capability.trim().toLowerCase() : "";
  const bindingKey = capabilityWant || defaultCap;
  // 与 pickRoute 同序：cap@tier → cap@standard
  const boundRoute = findMachineBindingRoute(machineSettings, bindingKey, tier);
  if (boundRoute) {
    const slash = boundRoute.indexOf("/");
    return { provider: boundRoute.slice(0, slash), model: boundRoute.slice(slash + 1) };
  }

  const providers = /** @type {Array<{ model?: string; bias?: string[] }>} */ (
    machineSettings.providers ?? []
  );
  if (providers.length > 0) {
    const role = typeof step?.role === "string" ? step.role.toLowerCase() : "";
    const want = capabilityWant || role || defaultCap;
    const matched =
      providers.find(
        (entry) =>
          entry.bias?.some((tag) => tag.toLowerCase() === want) ||
          entry.bias?.some((tag) => want.includes(tag.toLowerCase())),
      ) ??
      providers.find((entry) => entry.bias?.some((tag) => tag.toLowerCase() === defaultCap)) ??
      providers[0];
    if (matched?.model?.includes("/")) {
      const slash = matched.model.indexOf("/");
      return { provider: matched.model.slice(0, slash), model: matched.model.slice(slash + 1) };
    }
  }
  return undefined;
}
