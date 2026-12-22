/**
 * 能力工具目录的主进程采集：把 settings / 插件 / 内置 MCP / 技能 / 资源清单
 * 收敛成 `CapabilityToolCatalogSnapshot`。
 *
 * 为什么在主进程：技能发现要扫文件系统，内置 MCP 要解析随包脚本路径，
 * 资源清单来自 resource-runtime。渲染端只拿快照，避免自己拼第二套口径。
 */
import os from "node:os";
import { collectPluginSkillRoots } from "./plugins";
import { builtinMcpServers } from "./builtin-mcp";
import { discoverSkills } from "./skills";
import { INFO_TOOL_URIS, infoToolGrantUris } from "../shared/info-endpoints";
import { notifierResourceDescriptors } from "./notifier-tools";
import { resolveModelClass, type ProviderEntry } from "../shared/providers";
import type { PluginInfo } from "../shared/ipc";
import type { Settings } from "../shared/settings";
import type { ResourceDescriptor } from "../shared/resource-registry";
import {
  buildCapabilityToolCatalog,
  type CapabilityToolCatalogSnapshot,
  type CapabilityToolMcpSource,
  type CapabilityToolModelSource,
  type CapabilityToolSkillSource,
  type CapabilityToolStaticSource,
} from "../shared/capability-tool-catalog";

export interface CapabilityToolCatalogDeps {
  settings: Settings;
  plugins: PluginInfo[];
  discovered?: readonly ResourceDescriptor[];
  cwd?: string;
  home?: string;
  appRoot: string;
  isPackaged: boolean;
  resourcesPath: string;
  domains?: readonly { id: string; title: string }[];
  /** 本机可用的子工作流（project / global 作用域） */
  workflows?: readonly { name: string; title?: string; scope?: "project" | "global" }[];
  now?: string;
}

function providerHasKey(entry: ProviderEntry): boolean {
  if (entry.options?.apiKey?.trim()) return true;
  return (entry.options?.apiKeys ?? []).some((slot) => !!slot?.key?.trim());
}

function modelSources(settings: Settings): CapabilityToolModelSource[] {
  const out: CapabilityToolModelSource[] = [];
  for (const entry of Object.values(settings.providers ?? {})) {
    if (!entry?.id) continue;
    const hasKey = providerHasKey(entry);
    for (const [modelId, info] of Object.entries(entry.models ?? {})) {
      if (!modelId) continue;
      const cls = resolveModelClass(modelId, info).cls;
      out.push({
        providerId: entry.id,
        providerName: entry.name || entry.id,
        modelId,
        route: `${entry.id}/${modelId}`,
        providerEnabled: entry.enabled !== false,
        modelEnabled: info?.enabled !== false,
        hasKey,
        capabilities: [...(info?.capabilities ?? [])],
        cls,
      });
    }
  }
  return out.sort((a, b) => a.route.localeCompare(b.route));
}

function mcpSources(
  settings: Settings,
  plugins: PluginInfo[],
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
): CapabilityToolMcpSource[] {
  const builtin = builtinMcpServers(appRoot, isPackaged, resourcesPath);
  const configured = settings.mcpServers ?? {};
  const out: CapabilityToolMcpSource[] = [];
  const seen = new Set<string>();

  for (const entry of builtin) {
    const override = configured[entry.name];
    seen.add(entry.name);
    out.push({
      name: entry.name,
      enabled: override ? override.enabled !== false : entry.server.enabled !== false && entry.defaultEnabled,
      type: override?.type ?? entry.server.type,
      origin: "builtin",
      summary: override?.type === "remote" ? "内置 MCP · 远端" : "内置 MCP · 本机",
    });
  }
  for (const [name, server] of Object.entries(configured)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const plugin = typeof server.source === "string" && server.source.startsWith("plugin:");
    out.push({
      name,
      enabled: server.enabled !== false,
      type: server.type === "remote" ? "remote" : "stdio",
      origin: plugin ? "plugin" : "user",
      summary: plugin ? `插件 MCP · ${server.source}` : server.type === "remote" ? "用户 MCP · 远端" : "用户 MCP · 本机",
    });
  }
  // 插件 MCP 暂不进「能力工具」：resource-runtime 目前只解析内置与用户 settings.mcpServers。
  // 插件 MCP 仍可在设置页用于内核注入；等运行时接线后再加入这里，避免拖出必失败的节点。
  return out;
}

function skillSources(deps: CapabilityToolCatalogDeps): CapabilityToolSkillSource[] {
  const home = deps.home ?? os.homedir();
  const list = discoverSkills({
    home,
    projectCwd: deps.cwd,
    extraRoots: deps.settings.skills?.extraRoots ?? [],
    pluginSkillRoots: collectPluginSkillRoots(deps.plugins),
    disabled: deps.settings.skills?.disabled ?? [],
  });
  return list.map((s) => ({
    id: s.id,
    name: s.name,
    ...(s.description ? { description: s.description } : {}),
    root: s.root,
    source: s.source,
    enabled: s.enabled,
  }));
}

/** 静态工具条目：进程内工具 + 设计器专用知识步骤。 */
/** VAS 子代理 → agent 资源条目（拖入画布生成带人设的 use 节点）。 */
export function vasAgentToolSources(settings: Settings): CapabilityToolStaticSource[] {
  const out: CapabilityToolStaticSource[] = [];
  for (const agent of settings.vasAgent?.subAgents ?? []) {
    const id = agent.id.trim().replace(/[^a-z0-9._-]/gi, "-").toLowerCase();
    if (!id) continue;
    const uri = `agent://local/${id}`;
    out.push({
      id: uri,
      kind: "agent",
      title: agent.name || agent.id,
      summary: agent.description || agent.role || "VAS 子代理",
      category: "代理",
      domainIds: [agent.domain || "general"],
      tags: agent.tags ?? [],
      uri,
      operations: [{ name: "prompt", summary: "以该子代理人设运行", risk: "write" }],
      availability: "ready",
      origin: "user",
      meta: {
        ...(agent.rolePrompt ? { rolePrompt: agent.rolePrompt } : {}),
        ...(agent.preferredModel ? { model: agent.preferredModel } : {}),
      },
    });
  }
  return out;
}

export function staticCapabilityTools(settings: Settings): CapabilityToolStaticSource[] {
  const granted = new Set(infoToolGrantUris(settings.infoEndpoints));
  const searchReady = granted.has(INFO_TOOL_URIS.search);
  const fetchReady = granted.has(INFO_TOOL_URIS.fetch);
  const notifierUris = new Set(notifierResourceDescriptors(settings).map((d) => d.uri));
  const emailReady = notifierUris.has("tool://local/notify.email");
  const imReady = notifierUris.has("tool://local/notify.im");
  return [
    {
      id: INFO_TOOL_URIS.search,
      title: "web.search",
      summary: "网页搜索（信息接口）",
      category: "工具",
      uri: INFO_TOOL_URIS.search,
      tags: ["检索"],
      operations: [{ name: "search", summary: "查询网页", risk: "read" }],
      availability: searchReady ? "ready" : "needs-config",
      ...(searchReady ? {} : { reason: "not-configured" as const }),
    },
    {
      id: INFO_TOOL_URIS.fetch,
      title: "web.fetch",
      summary: "网页抓取（信息接口）",
      category: "工具",
      uri: INFO_TOOL_URIS.fetch,
      tags: ["检索"],
      operations: [{ name: "fetch", summary: "抓取正文", risk: "read" }],
      availability: fetchReady ? "ready" : "needs-config",
      ...(fetchReady ? {} : { reason: "not-configured" as const }),
    },
    {
      id: "tool://local/report.render",
      title: "report.render",
      summary: "把 Markdown 渲染成 Light 报告 HTML",
      category: "工具",
      uri: "tool://local/report.render",
      tags: ["文档", "报告"],
      operations: [{ name: "render", summary: "写出报告 HTML", risk: "write" }],
      availability: "ready",
    },
    {
      id: "tool://local/notify.email",
      title: "notify.email",
      summary: "邮件通知（Webhook 中继）",
      category: "通知",
      uri: "tool://local/notify.email",
      tags: ["通知", "邮件"],
      operations: [{ name: "send", summary: "发送邮件通知", risk: "write" }],
      availability: emailReady ? "ready" : "needs-config",
      ...(emailReady ? {} : { reason: "not-configured" as const }),
    },
    {
      id: "tool://local/notify.im",
      title: "notify.im",
      summary: "即时消息通知（Webhook）",
      category: "通知",
      uri: "tool://local/notify.im",
      tags: ["通知", "即时消息"],
      operations: [{ name: "send", summary: "发送即时消息", risk: "write" }],
      availability: imReady ? "ready" : "needs-config",
      ...(imReady ? {} : { reason: "not-configured" as const }),
    },
    {
      id: "step:knowledge",
      title: "知识检索",
      summary: "只读检索项目 / 全局 / 团队知识库",
      category: "知识",
      tags: ["知识", "检索"],
      availability: "ready",
    },
  ];
}

/** 子工作流目录条目：拖入画布生成 sub_workflow 节点（不是 use）。 */
export function workflowToolSources(
  workflows: readonly { name: string; title?: string; scope?: "project" | "global" }[],
): CapabilityToolStaticSource[] {
  return workflows.map((w) => ({
    id: `workflow://local/${w.name}`,
    kind: "workflow",
    title: w.title?.trim() || w.name,
    summary: w.scope === "global" ? "全局子工作流" : "项目子工作流",
    category: "工作流",
    uri: `workflow://local/${w.name}`,
    tags: [w.scope ?? "project"],
    operations: [{ name: "invoke", summary: "以 ref 运行子工作流", risk: "read" }],
    availability: "ready",
    origin: "user",
    meta: { name: w.name, scope: w.scope ?? "project" },
  }));
}

export function collectCapabilityToolCatalog(
  deps: CapabilityToolCatalogDeps,
): CapabilityToolCatalogSnapshot {
  return buildCapabilityToolCatalog({
    now: deps.now,
    models: modelSources(deps.settings),
    routeGroups: Object.values(deps.settings.routeGroups ?? {}).map((g) => ({
      id: g.id,
      ...(g.label ? { label: g.label } : {}),
      candidates: [...(g.candidates ?? [])],
      enabled: g.enabled !== false,
    })),
    mcpServers: mcpSources(
      deps.settings,
      deps.plugins,
      deps.appRoot,
      deps.isPackaged,
      deps.resourcesPath,
    ),
    skills: skillSources(deps),
    tools: [
      ...staticCapabilityTools(deps.settings),
      ...workflowToolSources(deps.workflows ?? []),
      ...vasAgentToolSources(deps.settings),
    ],
    resources: deps.discovered ?? [],
    domains: deps.domains ?? [],
  });
}
