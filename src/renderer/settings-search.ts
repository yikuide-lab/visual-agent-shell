/**
 * 设置页轻量搜索：大小写不敏感子串 + 多 token AND，无额外依赖。
 * 索引含 section / 中文源 label / desc / 可选英文关键词。
 */

export type SettingsSectionId =
  | "centers"
  | "general"
  | "appearance"
  | "features"
  | "kernels"
  | "security"
  | "workspace"
  | "providers"
  | "mcp"
  | "skills"
  | "plugins"
  | "controlplane"
  | "about";

export interface SettingsSearchEntry {
  section: SettingsSectionId;
  /** 中文源文案（与 t() 键一致） */
  label: string;
  desc?: string;
  keywords?: string[];
}

/** 导航分组 + 主要设置行；keywords 便于英文/别名检索。 */
export const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  // —— 导航（section 级）——
  {
    section: "centers",
    label: "中心",
    desc: "打开工作流中心与内核中心（应用主界面入口，非展示偏好）。",
    keywords: ["hub", "center", "workflow", "kernel hub"],
  },
  {
    section: "general",
    label: "界面",
    desc: "语言与对话展示行为偏好，修改即时生效。",
    keywords: ["general", "ui", "language", "interface"],
  },
  {
    section: "appearance",
    label: "外观",
    desc: "主题、图标风格、界面微调与对话列宽度。",
    keywords: ["appearance", "theme", "icon", "width", "ui tune"],
  },
  {
    section: "features",
    label: "模块",
    desc: "驾驶舱与模型相关功能开关、日用量上限。",
    keywords: ["features", "modules", "time master", "free model", "token"],
  },
  {
    section: "kernels",
    label: "内核",
    desc: "附加启动参数与自定义 ACP 内核。程序名仅限白名单字面量，不能替换任意可执行路径。",
    keywords: ["kernel", "agent", "acp", "args"],
  },
  {
    section: "security",
    label: "安全与数据",
    desc: "本地优先：数据驻留位置、沙箱边界与权限审计日志。",
    keywords: ["security", "sandbox", "audit", "privacy"],
  },
  {
    section: "security",
    label: "网络代理",
    desc: "共享代理定义（主机/端口/类型/认证）；默认流量仍直连，套餐与 AWF 可单独 opt-in。",
    keywords: ["proxy", "socks", "http proxy", "networkProxy", "VPN"],
  },
  {
    section: "security",
    label: "启用代理定义",
    desc: "仅保存共享代理定义，不会让全应用流量走代理",
    keywords: ["proxy enable", "networkProxy.enabled"],
  },
  {
    section: "providers",
    label: "经网络代理访问",
    desc: "该套餐的探活与 Host LLM 请求经网络代理；默认直连",
    keywords: ["useProxy", "provider proxy"],
  },
  {
    section: "workspace",
    label: "工作区",
    desc: "存储上限与自动清理：归档、检查点与审计日志。",
    keywords: ["workspace", "storage", "archive", "checkpoint", "prune"],
  },
  {
    section: "about",
    label: "关于",
    desc: "应用版本与更新通道（经 AWF 平台发布）。",
    keywords: ["about", "version", "update"],
  },
  {
    section: "providers",
    label: "模型与套餐",
    desc: "GLM / Kimi / DeepSeek / MiMo / Magpie 等套餐接入：API Key 本地保存，自动注入四协议内核（Claude Code / Codex / Gemini CLI / Qwen Code）。",
    keywords: ["provider", "model", "api key", "plan", "glm", "kimi", "deepseek", "magpie", "gateway", "priority", "P5"],
  },
  {
    section: "providers",
    label: "模型优先级",
    desc: "P5 最优先，P1 最低（空为中性）",
    keywords: ["usagePriority", "priority", "P1", "P5"],
  },
  {
    section: "providers",
    label: "套餐优先级（绑定建议）",
    desc: "P5 最优先，P1 最低（空为中性）",
    keywords: ["plan priority", "usagePriority", "P5"],
  },
  {
    section: "providers",
    label: "场景方案",
    desc: "一键保存/切换默认核、启用套餐、内核绑定、成本偏向与节点路由绑定草稿（不含路由组）",
    keywords: ["modelProfiles", "profile", "方案", "场景方案", "Magpie", "一键切换", "costBias"],
  },
  {
    section: "providers",
    label: "路由",
    desc: "成本偏向、内核绑定与模型路由组；领域路由在节点配置",
    keywords: ["routeGroups", "route group", "failover", "group:", "Magpie", "smart", "rotate", "inherit", "成本偏向"],
  },
  {
    section: "providers",
    label: "接入与模型",
    desc: "套餐 Key/URL/额度与跨套餐模型清单",
    keywords: ["provider", "catalog", "接入", "全部模型", "价表"],
  },
  {
    section: "centers",
    label: "意图与难度分流",
    desc: "意图档案映射领域×难度×角色，经路由绑定选模型；输入栏手动点选或关键词探测（工作流中心）",
    keywords: ["intentRoutes", "intent", "difficulty", "routeBindings", "Magpie", "workflow"],
  },
  {
    section: "providers",
    label: "API Key 套餐池",
    desc: "同一供应商多 Key；Host LLM 遇 401/429 等自动换备用 Key",
    keywords: ["apiKeys", "key failover", "401", "429", "备用 Key"],
  },
  {
    section: "mcp",
    label: "MCP",
    desc: "连接外部工具服务器：导入、连通性探测，并注入到各内核配置。",
    keywords: ["mcp", "server", "tools"],
  },
  {
    section: "mcp",
    label: "信息接口",
    desc: "网页搜索与抓取走 DeepSeek 兼容接口。请求由主进程发出，使用 Bearer 鉴权。API Key 只保存在本机设置。",
    keywords: ["deepseek", "search", "fetch", "web search", "info endpoint", "/v1/tools/search"],
  },
  {
    section: "controlplane",
    label: "能力形态",
    desc: "启停 API / MCP / Agent 能力形态，查看 token、端口与运行状态。",
    keywords: ["controlplane", "能力形态", "形态", "api", "token", "port", "ControlPlane"],
  },
  {
    section: "skills",
    label: "Skills",
    desc: "发现与启停技能包；注入 pi（--skill）、kimi（--skills-dir）与 claude（--plugin-dir）。",
    keywords: ["skills", "skill"],
  },
  {
    section: "plugins",
    label: "插件",
    desc: "含 vca-plugin.json 的静态资源包，聚合 MCP 与 Skills，不执行 JS。",
    keywords: ["plugin", "vca-plugin"],
  },

  // —— 中心 ——
  { section: "centers", label: "工作流中心", keywords: ["workflow", "hub"] },
  { section: "centers", label: "内核中心", keywords: ["kernel hub", "agent hub"] },

  // —— 界面 ——
  { section: "general", label: "显示语言", keywords: ["language", "locale", "i18n"] },
  { section: "general", label: "显示思考过程", keywords: ["thoughts", "reasoning"] },
  { section: "general", label: "默认展开工具卡片", keywords: ["tools", "expand"] },
  { section: "general", label: "附带项目上下文", keywords: ["context", "project"] },

  // —— 模块 ——
  { section: "features", label: "套餐额度选路", keywords: ["quota routing", "plan", "hard gate", "额度选路"] },
  { section: "features", label: "套餐与额度", keywords: ["time master", "时间大师", "quota", "panel"] },
  { section: "features", label: "免费模型搜索", keywords: ["free model", "search", "seeker"] },
  { section: "features", label: "研读模块", keywords: ["study", "reader", "paper"] },
  { section: "features", label: "知识库导航", keywords: ["knowledge", "nav", "kb"] },
  { section: "features", label: "本机 Dogfood 指标", keywords: ["dogfood", "metrics", "ttft"] },
  { section: "features", label: "AI 管家巡检", keywords: ["steward", "scan", "health"] },
  { section: "features", label: "讨论咨询时注入知识库", keywords: ["knowledge", "kb", "inject", "consult"] },
  { section: "features", label: "知识库默认作用域", keywords: ["knowledge", "scope", "project", "global"] },
  {
    section: "features",
    label: "向量检索（可选）",
    desc: "启用后知识库检索按 BM25 + 向量混合排序；未配置或调用失败自动回落 BM25。",
    keywords: [
      "embedding",
      "vector",
      "rag",
      "local",
      "remote",
      "onnx",
      "知识库",
      "向量",
      "本地模型",
      "远程模型",
    ],
  },
  { section: "features", label: "日 Token 上限", keywords: ["token", "budget", "daily"] },

  // —— 外观 ——
  { section: "appearance", label: "对话列宽度", keywords: ["chat width", "width"] },
  { section: "appearance", label: "主题色调", keywords: ["theme", "color"] },
  { section: "appearance", label: "图标风格", keywords: ["icon"] },
  { section: "appearance", label: "界面微调", keywords: ["ui tune", "density", "font"] },

  // —— 安全 ——
  { section: "security", label: "会话记录与归档", keywords: ["archive", "session"] },
  { section: "security", label: "内核调试日志 / 权限审计", keywords: ["audit", "log"] },
  { section: "security", label: "文件检查点", keywords: ["checkpoint"] },
  { section: "security", label: "遥测", keywords: ["telemetry"] },
  { section: "security", label: "内核程序白名单", keywords: ["allowlist", "whitelist", "spawn"] },
  { section: "security", label: "文件读写限制", keywords: ["fs", "sandbox"] },
  { section: "security", label: "渲染端沙箱", keywords: ["sandbox", "isolation"] },
  { section: "security", label: "未知权限请求一律拒绝", keywords: ["permission", "deny"] },
  {
    section: "features",
    label: "生命周期 Hooks",
    desc: "回合/工具/会话事件上运行白名单命令；可拦截 tool.check / prompt.submit",
    keywords: ["hooks", "hook", "lifecycle", "fail-closed", "notify-send", "生命周期"],
  },

  // —— 工作区 ——
  { section: "workspace", label: "归档文件数上限", keywords: ["archive"] },
  { section: "workspace", label: "归档总大小上限", keywords: ["archive", "mb"] },
  { section: "workspace", label: "检查点回合数/会话", keywords: ["checkpoint"] },
  { section: "workspace", label: "检查点总量上限", keywords: ["checkpoint"] },
  { section: "workspace", label: "超限自动清理", keywords: ["prune", "auto"] },
  { section: "workspace", label: "回收站保留天数", keywords: ["trash", "retention"] },
  { section: "workspace", label: "立即清理", keywords: ["prune", "clean"] },

  // —— 内核 ——
  { section: "kernels", label: "默认内核", keywords: ["default kernel", "default agent"] },
  { section: "kernels", label: "VAS Agent 默认模型", keywords: ["vas agent", "model"] },
  { section: "kernels", label: "自定义 ACP 内核", keywords: ["custom", "acp"] },

  // —— 能力形态 ——
  { section: "controlplane", label: "API 形态", keywords: ["api"] },
  { section: "controlplane", label: "MCP 形态", keywords: ["mcp"] },
  { section: "controlplane", label: "Agent 形态", keywords: ["agent"] },
  { section: "controlplane", label: "API Token", keywords: ["token"] },
  { section: "controlplane", label: "API 端口", keywords: ["port"] },
  { section: "controlplane", label: "形态自动重启", keywords: ["restart"] },
];

export function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/** 多 token AND：每个 token 都须出现在拼接 haystack 中（大小写不敏感子串）。 */
export function matchesSearch(query: string, ...parts: Array<string | undefined | null>): boolean {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return true;
  const hay = parts.filter((p): p is string => typeof p === "string" && p.length > 0).join(" ").toLowerCase();
  if (!hay) return false;
  return tokens.every((tok) => hay.includes(tok));
}

export function entryHaystack(entry: SettingsSearchEntry, translate?: (s: string) => string): string {
  const tr = translate ?? ((s: string) => s);
  return [
    entry.section,
    entry.label,
    tr(entry.label),
    entry.desc ?? "",
    entry.desc ? tr(entry.desc) : "",
    ...(entry.keywords ?? []),
  ].join(" ");
}

/** 返回有匹配条目的 section（保持索引首次出现顺序）。空查询返回全部 section。 */
export function matchingSections(
  query: string,
  entries: SettingsSearchEntry[] = SETTINGS_SEARCH_INDEX,
  translate?: (s: string) => string,
): SettingsSectionId[] {
  const tokens = tokenizeQuery(query);
  const hit = new Set<SettingsSectionId>();
  if (tokens.length === 0) {
    for (const e of entries) hit.add(e.section);
  } else {
    for (const e of entries) {
      if (matchesSearch(query, entryHaystack(e, translate))) hit.add(e.section);
    }
  }
  const out: SettingsSectionId[] = [];
  const seen = new Set<SettingsSectionId>();
  for (const e of entries) {
    if (!hit.has(e.section) || seen.has(e.section)) continue;
    seen.add(e.section);
    out.push(e.section);
  }
  return out;
}

/** 当前 section 内匹配的源 label（用于高亮/行过滤）。 */
export function matchingLabelsInSection(
  query: string,
  section: SettingsSectionId,
  entries: SettingsSearchEntry[] = SETTINGS_SEARCH_INDEX,
  translate?: (s: string) => string,
): Set<string> {
  const labels = new Set<string>();
  if (!tokenizeQuery(query).length) return labels;
  for (const e of entries) {
    if (e.section !== section) continue;
    if (matchesSearch(query, entryHaystack(e, translate))) labels.add(e.label);
  }
  return labels;
}
