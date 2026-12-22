/**
 * 资源轨道的**生产装配** —— 把各模块在真实启动路径上接起来。
 *
 * 之前的问题：`resource-invoke` / `resource-discovery` / `resource-store` / `resource-grants`
 * 各自都写好了，却**没有任何生产代码调用它们** —— 是一堆通的线，但没插头。
 * 本模块就是那个插头，刻意独立成文件而不是塞进已经 3000+ 行的 `src/main/index.ts`。
 *
 * ## 唯一授权判定点的位置
 *
 * ```
 * 内核 use 步骤 → host/resource/invoke 反向 RPC
 *   → adapter（透传，不判权）
 *   → buildResourceInvokeHost() ← 本文件
 *   → invokeResource() ← src/main/resource-invoke.ts【授权判定在这里】
 * ```
 * 适配器与本文件都**不做**授权判断；`EffectiveGrants` 只由
 * `buildResourceGrantLayers` 装配一次，在 `sessionId` / `cwd` 变化时失效重算。
 */
import { callInfoEndpoint, pickInfoEndpoint } from "./info-endpoints";
import { INFO_ENDPOINT_ERRORS, INFO_TOOL_URIS, infoToolGrantUris } from "../shared/info-endpoints";
import { builtinMcpServers } from "./builtin-mcp";
import { invokeResource, type ResourceInvokeContext } from "./resource-invoke";
import { createNotifierInprocTools, notifierResourceDescriptors } from "./notifier-tools";
import { REPORT_TOOL_PATH, REPORT_TOOL_URI, createReportInprocTools } from "./report-tool";
import {
  buildResourceGrantLayers,
  builtinMcpResourceUri,
  loadManagedResourceGrants,
  type ResourceGrantContext,
} from "./resource-store";
import { runEphemeralTaskKernel } from "./workflow-ephemeral-task";
import { remoteRunAndWait } from "./awf-remote-run";
import type { BuiltinMcpEntry } from "./builtin-mcp";
import type { ResourceDescriptor } from "../shared/resource-registry";
import type { ResourceGrantLayer } from "../shared/resource-grants";
import type { Settings } from "../shared/settings";

export interface ResourceRuntimeDeps {
  userData: string;
  appRoot: string;
  isPackaged: boolean;
  resourcesPath: string;
  /** 当前设置快照（读函数而非值，避免缓存过期）。 */
  settings: () => Settings;
  /** 当前项目目录；无项目时为 undefined。 */
  cwd: () => string | undefined;
  /** 当前会话 id；无会话时为 undefined。 */
  sessionId: () => string | undefined;
  /** 已发现资源（本地 + peer）。缺省 = 只有本地。 */
  discovered?: () => ResourceDescriptor[];
  /** 远端运行（agent/workflow 远程面）。缺省 = 不支持远程 run。 */
  runRemote?: ResourceInvokeContext["runRemote"];
}

/** 本机内置 MCP 的资源描述（清单里对外声明的就是它们）。 */
export function builtinResourceDescriptors(
  deps: Pick<ResourceRuntimeDeps, "appRoot" | "isPackaged" | "resourcesPath" | "settings">,
): ResourceDescriptor[] {
  const entries: BuiltinMcpEntry[] = builtinMcpServers(deps.appRoot, deps.isPackaged, deps.resourcesPath);
  const configured = deps.settings?.().mcpServers ?? {};
  const out: ResourceDescriptor[] = [];
  for (const e of entries) {
    // 用户覆盖（启用或禁用）由 userMcpResourceDescriptors 统一处理；这里跳过，
    // 避免「面板显示禁用、运行时仍可调用」以及同 URI 双 descriptor。
    if (configured[e.name]) continue;
    out.push({
      uri: builtinMcpResourceUri(e.name),
      kind: "mcp",
      distance: "local",
      authority: "local",
      path: e.name,
      title: e.name,
      ...(e.server.timeoutMs ? { limits: { timeoutMs: e.server.timeoutMs } } : {}),
      interfaces: [{ protocol: "mcp", transport: "stdio" }],
    });
  }
  return out;
}

/** 按当前会话上下文装配授权层。 */
export function currentResourceGrantLayers(deps: ResourceRuntimeDeps): ResourceGrantLayer[] {
  const ctx: ResourceGrantContext = {
    userData: deps.userData,
    cwd: deps.cwd(),
    sessionId: deps.sessionId(),
    builtinMcp: builtinMcpServers(deps.appRoot, deps.isPackaged, deps.resourcesPath),
    settings: deps.settings(),
  };
  return buildResourceGrantLayers(ctx);
}

/** 当前 managed 硬天花板（读失败即整体 fail-closed）。 */
export function currentManagedGrants(deps: ResourceRuntimeDeps) {
  return loadManagedResourceGrants(deps.userData);
}

/** 用户 settings.mcpServers 中启用的服务器，作为本机资源清单的一部分。 */
export function userMcpResourceDescriptors(settings: Settings): ResourceDescriptor[] {
  const out: ResourceDescriptor[] = [];
  for (const [name, server] of Object.entries(settings.mcpServers ?? {})) {
    if (!server || server.enabled === false) continue;
    if (!name) continue;
    out.push({
      uri: `mcp://local/${name}`,
      kind: "mcp",
      distance: "local",
      authority: "local",
      path: name,
      title: name,
      ...(server.timeoutMs ? { limits: { timeoutMs: server.timeoutMs } } : {}),
      interfaces: [
        {
          protocol: "mcp",
          transport: server.type === "remote" ? "v2" : "stdio",
          ...(server.type === "remote" && server.url ? { endpoint: server.url } : {}),
        },
      ],
    });
  }
  return out;
}

/** VAS 子代理 → 本机 agent 资源（runLocal 以 ephemeral task 执行人设 prompt）。 */
export function vasAgentResourceDescriptors(settings: Settings): ResourceDescriptor[] {
  const out: ResourceDescriptor[] = [];
  for (const agent of settings.vasAgent?.subAgents ?? []) {
    const id = agent.id.trim().replace(/[^a-z0-9._-]/gi, "-").toLowerCase();
    if (!id) continue;
    out.push({
      uri: `agent://local/${id}`,
      kind: "agent",
      distance: "local",
      authority: "local",
      path: id,
      title: agent.name || agent.id,
      summary: agent.description || agent.role || "VAS 子代理",
      interfaces: [{ protocol: "run" }],
      operations: [{ name: "prompt", risk: "write" }],
      ...(agent.preferredModel ? { labels: { model: agent.preferredModel } } : {}),
    });
  }
  return out;
}

/** 本机当前「已发现」的资源：内置 MCP + 用户 MCP + 信息工具 + 子代理 + 调用方注入的（本地 tool / peer）。 */
export function currentDiscovered(deps: ResourceRuntimeDeps): ResourceDescriptor[] {
  const settings = deps.settings();
  const seen = new Set<string>();
  const out: ResourceDescriptor[] = [];
  const push = (list: readonly ResourceDescriptor[]): void => {
    for (const d of list) {
      if (!d?.uri || seen.has(d.uri)) continue;
      seen.add(d.uri);
      out.push(d);
    }
  };
  push(builtinResourceDescriptors(deps));
  push(userMcpResourceDescriptors(settings));
  push(infoToolDescriptors(settings));
  push(notifierResourceDescriptors(settings));
  push(vasAgentResourceDescriptors(settings));
  push([
    {
      uri: REPORT_TOOL_URI,
      kind: "tool",
      distance: "local",
      authority: "local",
      path: REPORT_TOOL_PATH,
      title: "report.render",
      summary: "Markdown → Light 报告 HTML",
      interfaces: [{ protocol: "inproc" }],
      operations: [{ name: "render", risk: "write" }],
      limits: { timeoutMs: 60_000 },
    },
  ]);
  push(deps.discovered?.() ?? []);
  return out;
}

/** 已启用且配置了 Key 的信息接口，暴露为进程内 tool。 */
export function infoToolDescriptors(settings: { infoEndpoints?: Parameters<typeof infoToolGrantUris>[0] }): ResourceDescriptor[] {
  const uris = infoToolGrantUris(settings.infoEndpoints);
  const out: ResourceDescriptor[] = [];
  if (uris.includes(INFO_TOOL_URIS.search)) {
    out.push({
      uri: INFO_TOOL_URIS.search,
      kind: "tool",
      distance: "local",
      authority: "local",
      path: "web.search",
      title: "web.search",
      interfaces: [{ protocol: "inproc" }],
      operations: [{ name: "search", risk: "read" }],
    });
  }
  if (uris.includes(INFO_TOOL_URIS.fetch)) {
    out.push({
      uri: INFO_TOOL_URIS.fetch,
      kind: "tool",
      distance: "local",
      authority: "local",
      path: "web.fetch",
      title: "web.fetch",
      interfaces: [{ protocol: "inproc" }],
      operations: [{ name: "fetch", risk: "read" }],
    });
  }
  return out;
}

/**
 * 构造 `host/resource/*` 的宿主实现。
 *
 * `discover`：按 selector 在**已发现**清单里查（不涉及授权判断 —— 发现 ≠ 可用；
 * 是否可用由 UI 展示的 reasons 与 invoke 时的授权判定共同表达）。
 *
 * `invoke`：走 `invokeResource`，**授权判定只在这里发生**。
 */
export function buildResourceInvokeHost(deps: ResourceRuntimeDeps) {
  return async (args: {
    op: "discover" | "invoke";
    resource?: string;
    operation?: string;
    args?: Record<string, unknown>;
    prompt?: string;
    selector?: unknown;
    timeoutMs?: number;
    /** 发起步骤的 cwd（报告渲染等写入型工具用） */
    cwd?: string;
  }): Promise<Record<string, unknown>> => {
    const discovered = currentDiscovered(deps);

    if (args.op === "discover") {
      const selector = args.selector && typeof args.selector === "object" ? args.selector : {};
      // 复述发现时限定在「已发现」范围内：resource 前缀 + selector 共同收窄
      const scoped = args.resource
        ? { ...(selector as object), pathPrefix: `${args.resource}/` } as never
        : (selector as never);
      const { selectResources } = await import("../shared/resource-registry");
      return { ok: true, resources: selectResources(discovered, scoped) };
    }

    if (!args.resource) {
      return { ok: false, text: "", error: "缺少 resource", errorCode: "not-found" };
    }

    const ctx: ResourceInvokeContext = {
      layers: currentResourceGrantLayers(deps),
      managed: currentManagedGrants(deps),
      discovered,
      resolveMcpServer: (d) => resolveMcpServerFor(deps, d),
      inprocTools: {
        ...createInfoInprocTools(() => deps.settings()),
        ...createNotifierInprocTools(() => deps.settings()),
        ...createReportInprocTools({
          appRoot: deps.appRoot,
          isPackaged: deps.isPackaged,
          resourcesPath: deps.resourcesPath,
          cwd: () => args.cwd ?? deps.cwd(),
        }),
      },
      runLocal: async (_d, prompt) => {
        const snap = deps.settings();
        const r = await runEphemeralTaskKernel({
          kernel: String(snap.defaultKernel ?? "claude"),
          prompt,
          cwd: deps.cwd() ?? deps.userData,
          settings: snap,
          appRoot: deps.appRoot,
          isPackaged: deps.isPackaged,
          resourcesPath: deps.resourcesPath,
        });
        return { ok: r.ok, text: r.text ?? "", ...(r.error ? { error: r.error } : {}) };
      },
      runRemote: deps.runRemote,
    };

    const res = await invokeResource(
      { uri: args.resource, operation: args.operation ?? "", args: args.args, prompt: args.prompt, timeoutOverrideMs: args.timeoutMs },
      ctx,
    );
    return res as unknown as Record<string, unknown>;
  };
}

/** 内置 MCP 的 uri → `McpServer` 配置（复用 builtin-mcp，不重写一份命令拼装）。 */
function resolveMcpServerFor(
  deps: ResourceRuntimeDeps,
  d: ResourceDescriptor,
): ReturnType<typeof builtinMcpServers>[number]["server"] | null {
  if (d.authority !== "local") return null;
  // 用户覆盖优先：同名内置 MCP 被禁用/改成远端时，以 settings 为准。
  const name = d.path;
  const cfg = deps.settings().mcpServers?.[name];
  if (cfg) return cfg.enabled === false ? null : cfg;
  const entries = builtinMcpServers(deps.appRoot, deps.isPackaged, deps.resourcesPath);
  for (const e of entries) {
    if (name === e.name) return e.server;
  }
  return null;
}

/**
 * 进程内 web.search / web.fetch。
 * 工作流 `use` 步骤经 host/resource/invoke 调到这里；直连模型工具循环也调这里。
 * 一次只选一个已启用且有 Key 的提供方（见 pickInfoEndpoint），不并行。
 */
export function createInfoInprocTools(
  getSettings: () => {
    infoEndpoints?: import("../shared/info-endpoints").InfoEndpoint[];
    preferredInfoSearch?: string;
    preferredInfoFetch?: string;
  },
) {
  return {
    "web.search": async (args: Record<string, unknown>) => {
      const snap = getSettings();
      const ep = pickInfoEndpoint(
        snap.infoEndpoints,
        "search",
        typeof args.endpointId === "string" ? args.endpointId : undefined,
        snap.preferredInfoSearch,
      );
      if (!ep) throw new Error(INFO_ENDPOINT_ERRORS.noSearch);
      const result = await callInfoEndpoint(ep, {
        kind: "search",
        query: typeof args.query === "string" ? args.query : "",
        ...(typeof args.count === "number" ? { count: args.count } : {}),
        ...(args.oriQuestion === null || typeof args.oriQuestion === "string" ? { oriQuestion: args.oriQuestion } : {}),
        ...(typeof args.localization === "string" ? { localization: args.localization } : {}),
        ...(typeof args.needContent === "boolean" ? { needContent: args.needContent } : {}),
      });
      if (!result.ok) throw new Error(result.error);
      if (result.kind !== "search") throw new Error(INFO_ENDPOINT_ERRORS.kindMismatch);
      return { results: result.results };
    },
    "web.fetch": async (args: Record<string, unknown>) => {
      const snap = getSettings();
      const ep = pickInfoEndpoint(
        snap.infoEndpoints,
        "fetch",
        typeof args.endpointId === "string" ? args.endpointId : undefined,
        snap.preferredInfoFetch,
      );
      if (!ep) throw new Error(INFO_ENDPOINT_ERRORS.noFetch);
      const result = await callInfoEndpoint(ep, {
        kind: "fetch",
        url: typeof args.url === "string" ? args.url : "",
      });
      if (!result.ok) throw new Error(result.error);
      if (result.kind !== "fetch") throw new Error(INFO_ENDPOINT_ERRORS.kindMismatch);
      return { title: result.title, content: result.content };
    },
  };
}

export { remoteRunAndWait };