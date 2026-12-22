import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  applyIntentRules,
  applySessionStickiness,
  estimatePromptTokens,
  inferGroupIntentFromText,
  isRetriableLlmFailure,
  moveRouteToEnd,
  orderCandidatesByStrategy,
  orderedApiKeyAttempts,
  planCandidateOrder,
  resetRouteGroupRuntimeState,
  resolveGroupIntentCondition,
  sanitizeRouteGroup,
  sanitizeRouteGroups,
  setStickyRoute,
  stickyKey,
  toRouteGroupRuntimePolicy,
} from "../src/shared/route-groups";
import {
  buildWorkflowLlmRoutes,
  completeWorkflowLlm,
  type WorkflowLlmRoute,
} from "../src/main/workflow-llm";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";
import type { ProviderEntry } from "../src/shared/providers";
import { buildGraphNodeCopy } from "../src/shared/workflow-graph-node";

function provider(
  id: string,
  opts: {
    keys: Array<{ id: string; key: string }>;
    active?: string;
    models: string[];
    context?: Record<string, number>;
    priceTier?: Record<string, "free" | "low" | "mid" | "high">;
  },
): ProviderEntry {
  const active = opts.active ?? opts.keys[0]!.id;
  const activeKey = opts.keys.find((k) => k.id === active)?.key ?? opts.keys[0]!.key;
  return {
    id,
    name: id,
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: {
      baseURL: `https://${id}.example/v1`,
      apiKey: activeKey,
      apiKeys: opts.keys,
      activeApiKeyId: active,
    },
    models: Object.fromEntries(
      opts.models.map((m) => [
        m,
        {
          ...(opts.context?.[m] ? { limit: { context: opts.context[m] } } : {}),
          ...(opts.priceTier?.[m] ? { priceTier: opts.priceTier[m], cls: "balanced" as const } : {}),
        },
      ]),
    ),
    defaultModelId: opts.models[0],
  };
}

beforeEach(() => {
  resetRouteGroupRuntimeState();
});

describe("sanitizeRouteGroups", () => {
  it("保留合法 order/rotate 组并丢弃非法项", () => {
    const groups = sanitizeRouteGroups([
      { id: "Cheap", candidates: ["p1/m1", "p2/m2"] },
      { id: "1bad", candidates: ["p1/m1"] },
      { id: "ok", candidates: ["no-slash"], strategy: "order" },
      { id: "ok2", candidates: ["a/b"], strategy: "rotate" },
      { id: "bad-strat", candidates: ["a/b"], strategy: "nope" },
      null,
    ]);
    expect(groups).toEqual([
      { id: "cheap", candidates: ["p1/m1", "p2/m2"] },
      { id: "ok2", candidates: ["a/b"], strategy: "rotate" },
    ]);
  });

  it("sanitizeRouteGroup 支持策略字段与规则", () => {
    expect(
      sanitizeRouteGroup({
        id: "backup",
        label: "备用",
        candidates: ["x/y", "a/b"],
        enabled: false,
        strategy: "smart",
        onRateLimit: "move_to_end",
        firstTokenTimeoutMs: 60_000,
        allBusy: { maxAttempts: 3, baseDelayMs: 30_000 },
        contextPolicy: "smallest",
        sessionStickiness: "conversation",
        rules: [
          { when: "intent:hard", target: "x/y" },
          { when: "intent:easy", target: "missing/z" },
        ],
        classifierModel: "p/flash",
        weights: { "x/y": 2, "a/b": 1 },
      }),
    ).toEqual({
      id: "backup",
      label: "备用",
      candidates: ["x/y", "a/b"],
      enabled: false,
      strategy: "smart",
      onRateLimit: "move_to_end",
      firstTokenTimeoutMs: 60_000,
      allBusy: { maxAttempts: 3, baseDelayMs: 30_000 },
      contextPolicy: "smallest",
      sessionStickiness: "conversation",
      rules: [{ when: "intent:hard", target: "x/y" }],
      classifierModel: "p/flash",
      weights: { "x/y": 2, "a/b": 1 },
    });
  });
});

describe("strategy helpers", () => {
  it("intent rules 把目标提到队首", () => {
    expect(
      applyIntentRules(["a/1", "b/2"], [{ when: "intent:hard", target: "b/2" }], "intent:hard"),
    ).toEqual(["b/2", "a/1"]);
  });

  it("粘性提到队首；moveRouteToEnd 排尾", () => {
    expect(applySessionStickiness(["a", "b", "c"], "b", "conversation")).toEqual(["b", "a", "c"]);
    expect(moveRouteToEnd(["a", "b", "c"], "a")).toEqual(["b", "c", "a"]);
  });

  it("least_used / free_first / weight 排序", () => {
    expect(
      orderCandidatesByStrategy(["a/1", "b/2"], { strategy: "least_used", metaByRoute: {} }, {
        usageCounts: { "a/1": 5, "b/2": 1 },
      }),
    ).toEqual(["b/2", "a/1"]);
    expect(
      orderCandidatesByStrategy(["paid/m", "free/m"], {
        strategy: "free_first",
        metaByRoute: {
          "paid/m": { route: "paid/m", priceTier: "high" },
          "free/m": { route: "free/m", free: true, priceTier: "free" },
        },
      }),
    ).toEqual(["free/m", "paid/m"]);
    expect(
      orderCandidatesByStrategy(["a/1", "b/2"], {
        strategy: "weight",
        weights: { "a/1": 1, "b/2": 9 },
        metaByRoute: {},
      }),
    ).toEqual(["b/2", "a/1"]);
  });

  it("inherit 跟随 costBias；显式 free_first 覆盖", () => {
    const meta = {
      "paid/m": { route: "paid/m", priceTier: "high" as const, usagePriority: 5 },
      "free/m": { route: "free/m", free: true, priceTier: "free" as const, usagePriority: 1 },
    };
    expect(
      orderCandidatesByStrategy(["paid/m", "free/m"], {
        strategy: "inherit",
        costBias: "cheap",
        metaByRoute: meta,
      }),
    ).toEqual(["free/m", "paid/m"]);
    expect(
      orderCandidatesByStrategy(["paid/m", "free/m"], {
        strategy: "inherit",
        costBias: "ignore",
        metaByRoute: meta,
      }),
    ).toEqual(["paid/m", "free/m"]);
    expect(
      orderCandidatesByStrategy(["paid/m", "free/m"], {
        strategy: "inherit",
        costBias: "balanced",
        metaByRoute: meta,
      }),
    ).toEqual(["paid/m", "free/m"]); // priority 5 > 1
    expect(
      orderCandidatesByStrategy(["paid/m", "free/m"], {
        strategy: "free_first",
        costBias: "ignore",
        metaByRoute: meta,
      }),
    ).toEqual(["free/m", "paid/m"]);
    const policy = toRouteGroupRuntimePolicy(
      { id: "g", candidates: ["paid/m", "free/m"] },
      meta,
      { costBias: "cheap" },
    );
    expect(policy.strategy).toBe("inherit");
    expect(policy.costBias).toBe("cheap");
  });

  it("infer + planCandidateOrder：规则压过 least_used 与粘性", () => {
    const policy = toRouteGroupRuntimePolicy({
      id: "g",
      candidates: ["cheap/m", "strong/m"],
      strategy: "least_used",
      sessionStickiness: "conversation",
      rules: [{ when: "intent:hard", target: "strong/m" }],
    });
    expect(policy.contextPolicy).toBe("preserve");
    const sKey = stickyKey("g", "s1", "conversation");
    setStickyRoute(sKey, "cheap/m", "conversation");
    const ordered = planCandidateOrder({
      baseRoutes: ["cheap/m", "strong/m"],
      policy,
      promptText: "请帮我设计系统架构并调试",
      sessionId: "s1",
      // usage 会偏向 strong（未用过），但即使粘性在 cheap，规则仍应最后提权 strong
    });
    expect(ordered[0]).toBe("strong/m");
    expect(inferGroupIntentFromText("压缩上下文")).toBe("intent:compress");
    expect(estimatePromptTokens("abcd")).toBe(1);
    expect(resolveGroupIntentCondition({ activeIntentId: "compress" })).toBe("intent:compress");
  });

  it("preserve 上下文不重排；order 保持候选人序", () => {
    const policy = toRouteGroupRuntimePolicy({
      id: "g",
      candidates: ["small/m", "big/m"],
      strategy: "order",
    });
    const ordered = planCandidateOrder({
      baseRoutes: ["small/m", "big/m"],
      policy: {
        ...policy,
        metaByRoute: {
          "small/m": { route: "small/m", contextTokens: 8_000 },
          "big/m": { route: "big/m", contextTokens: 1_000_000 },
        },
      },
      promptText: "hi",
    });
    expect(ordered).toEqual(["small/m", "big/m"]);
  });

  it("strict 粘性仅保留粘性成员", () => {
    expect(applySessionStickiness(["a", "b", "c"], "b", "strict")).toEqual(["b"]);
    expect(applySessionStickiness(["a", "b", "c"], "b", "auto")).toEqual(["b", "a", "c"]);
  });
});

describe("isRetriableLlmFailure / orderedApiKeyAttempts", () => {
  it("识别 401/429/5xx 与网络错误", () => {
    expect(isRetriableLlmFailure("https://x 429: rate")).toBe(true);
    expect(isRetriableLlmFailure("https://x 401: bad key")).toBe(true);
    expect(isRetriableLlmFailure("https://x 503: down")).toBe(true);
    expect(isRetriableLlmFailure("https://x 404: missing")).toBe(false);
    expect(isRetriableLlmFailure("fetch failed")).toBe(true);
  });

  it("Key 序列去重且当前优先", () => {
    expect(orderedApiKeyAttempts("k1", ["k2", "k1", "k3"])).toEqual(["k1", "k2", "k3"]);
  });
});

describe("buildWorkflowLlmRoutes + routeGroups", () => {
  it("展开 group:/rg: 键并附带 routeAlternates、apiKeyAlternates 与 groupPolicy", () => {
    const providers = {
      p1: provider("p1", {
        keys: [
          { id: "a", key: "key-a" },
          { id: "b", key: "key-b" },
        ],
        active: "a",
        models: ["m1"],
        context: { m1: 128_000 },
      }),
      p2: provider("p2", { keys: [{ id: "c", key: "key-c" }], models: ["m2"] }),
    };
    const routes = buildWorkflowLlmRoutes(providers, defaultWorkflowSettings(), {
      routeGroups: [
        {
          id: "cheap",
          candidates: ["p1/m1", "p2/m2"],
          onRateLimit: "move_to_end",
          strategy: "order",
        },
      ],
    });
    expect(routes["group:cheap"]?.route).toBe("p1/m1");
    expect(routes["rg:cheap"]?.apiKey).toBe("key-a");
    expect(routes["group:cheap"]?.apiKeyAlternates).toEqual(["key-b"]);
    expect(routes["group:cheap"]?.routeAlternates).toEqual([
      expect.objectContaining({ route: "p2/m2", apiKey: "key-c" }),
    ]);
    expect(routes["group:cheap"]?.groupPolicy?.onRateLimit).toBe("move_to_end");
    expect(routes["group:cheap"]?.groupPolicy?.metaByRoute["p1/m1"]?.contextTokens).toBe(128_000);
  });

  it("routeBindings.models[] 展开为 routeAlternates；可绑 group:id", () => {
    const providers = {
      p1: provider("p1", { keys: [{ id: "a", key: "k1" }], models: ["m1"] }),
      p2: provider("p2", { keys: [{ id: "b", key: "k2" }], models: ["m2"] }),
      p3: provider("p3", { keys: [{ id: "c", key: "k3" }], models: ["m3"] }),
    };
    const settings = {
      ...defaultWorkflowSettings(),
      routeBindings: [
        {
          domain: "general",
          difficulty: "standard",
          role: "coding",
          models: ["p1/m1", "p2/m2"],
        },
        {
          domain: "general",
          difficulty: "hard",
          role: "coding",
          models: ["group:pool"],
        },
      ],
    };
    const routes = buildWorkflowLlmRoutes(providers, settings, {
      routeGroups: [{ id: "pool", candidates: ["p2/m2", "p3/m3"] }],
    });
    expect(routes["general@standard@coding"]?.route).toBe("p1/m1");
    expect(routes["general@standard@coding"]?.routeAlternates).toEqual([
      expect.objectContaining({ route: "p2/m2" }),
    ]);
    expect(routes["general@hard@coding"]?.route).toBe("p2/m2");
    expect(routes["general@hard@coding"]?.groupPolicy?.groupId).toBe("pool");
    expect(routes["general@hard@coding"]?.routeAlternates?.[0]?.route).toBe("p3/m3");
  });
});

describe("completeWorkflowLlm failover", () => {
  it("首 Key 429 后换备用 Key 成功", async () => {
    let n = 0;
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      n += 1;
      const auth = (init?.headers as Record<string, string>)?.authorization;
      if (n === 1) {
        expect(auth).toBe("Bearer key-a");
        return new Response("rate", { status: 429 });
      }
      expect(auth).toBe("Bearer key-b");
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const route: WorkflowLlmRoute = {
      key: "t",
      kind: "openai-compatible",
      baseURL: "https://gw.example/v1",
      apiKey: "key-a",
      apiKeyAlternates: ["key-b"],
      model: "m1",
      route: "p/m1",
    };
    const result = await completeWorkflowLlm(route, "hi", { fetchImpl });
    expect(result).toEqual({ ok: true, text: "ok", raw: expect.any(Object) });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("路由组 order：首候选失败后换第二个", async () => {
    let n = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      n += 1;
      if (n === 1) {
        expect(url).toContain("p1.example");
        return new Response("limit", { status: 429 });
      }
      expect(url).toContain("p2.example");
      return new Response(JSON.stringify({ choices: [{ message: { content: "alt" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const route: WorkflowLlmRoute = {
      key: "group:cheap",
      kind: "openai-compatible",
      baseURL: "https://p1.example/v1",
      apiKey: "k1",
      model: "m1",
      route: "p1/m1",
      routeAlternates: [
        {
          kind: "openai-compatible",
          baseURL: "https://p2.example/v1",
          apiKey: "k2",
          model: "m2",
          route: "p2/m2",
        },
      ],
    };
    const result = await completeWorkflowLlm(route, "hi", { fetchImpl });
    expect(result).toEqual({ ok: true, text: "alt", raw: expect.any(Object) });
    expect(n).toBe(2);
  });

  it("groupIntent hard 规则优先强模型", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("strong.example");
      return new Response(JSON.stringify({ choices: [{ message: { content: "hard-ok" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const route: WorkflowLlmRoute = {
      key: "group:g",
      kind: "openai-compatible",
      baseURL: "https://cheap.example/v1",
      apiKey: "k1",
      model: "flash",
      route: "cheap/flash",
      routeAlternates: [
        {
          kind: "openai-compatible",
          baseURL: "https://strong.example/v1",
          apiKey: "k2",
          model: "pro",
          route: "strong/pro",
        },
      ],
      groupPolicy: toRouteGroupRuntimePolicy({
        id: "g",
        candidates: ["cheap/flash", "strong/pro"],
        rules: [{ when: "intent:hard", target: "strong/pro" }],
      }),
    };
    const result = await completeWorkflowLlm(route, "hi", {
      fetchImpl,
      groupIntent: "intent:hard",
    });
    expect(result).toEqual({ ok: true, text: "hard-ok", raw: expect.any(Object) });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("全失败时汇总错误；非可重试不继续换 Key", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 404 })) as unknown as typeof fetch;
    const result = await completeWorkflowLlm(
      {
        key: "t",
        kind: "openai-compatible",
        baseURL: "https://gw.example/v1",
        apiKey: "a",
        apiKeyAlternates: ["b"],
        model: "m",
        route: "p/m",
      },
      "hi",
      { fetchImpl },
    );
    expect(result.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    if (!result.ok) expect(result.error).toContain("404");
  });

  it("父级 Abort 后不再 failover 下一候选", async () => {
    const ctrl = new AbortController();
    const fetchImpl = vi.fn(async () => {
      ctrl.abort();
      const err = new Error("aborted");
      throw err;
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "group:g",
        kind: "openai-compatible",
        baseURL: "https://p1.example/v1",
        apiKey: "k1",
        model: "m1",
        route: "p1/m1",
        routeAlternates: [
          {
            kind: "openai-compatible",
            baseURL: "https://p2.example/v1",
            apiKey: "k2",
            model: "m2",
            route: "p2/m2",
          },
        ],
        groupPolicy: toRouteGroupRuntimePolicy({
          id: "g",
          candidates: ["p1/m1", "p2/m2"],
        }),
      },
      "hi",
      { fetchImpl, signal: ctrl.signal },
    );
    expect(result.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("activeIntentId=compress 触发组内规则", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("flash.example");
      return new Response(JSON.stringify({ choices: [{ message: { content: "compressed" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "group:g",
        kind: "openai-compatible",
        baseURL: "https://strong.example/v1",
        apiKey: "k1",
        model: "pro",
        route: "strong/pro",
        routeAlternates: [
          {
            kind: "openai-compatible",
            baseURL: "https://flash.example/v1",
            apiKey: "k2",
            model: "flash",
            route: "cheap/flash",
          },
        ],
        groupPolicy: toRouteGroupRuntimePolicy({
          id: "g",
          candidates: ["strong/pro", "cheap/flash"],
          rules: [{ when: "intent:compress", target: "cheap/flash" }],
        }),
      },
      "please summarize",
      { fetchImpl, activeIntentId: "compress" },
    );
    expect(result).toEqual({ ok: true, text: "compressed", raw: expect.any(Object) });
  });
});

describe("graph node group visibility", () => {
  it("group: 路由展示为组缩写", () => {
    const copy = buildGraphNodeCopy({
      id: "step1",
      type: "llm",
      role: "coding",
      modelRoute: "group:hard-cheap",
    });
    expect(copy.subtitle).toContain("hard-cheap");
    expect(copy.provider).toBe("group");
    expect(copy.tip).toContain("group:hard-cheap");
  });
});
