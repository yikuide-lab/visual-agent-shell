import type { AllowedProgram, KernelId } from "./protocol";
import { isAllowedProgram, isCustomKernelId } from "./protocol";
import type { KnowledgeSettingsSlice } from "./knowledge";
import type { ProviderEntry } from "./providers";
import type { IntentRouteSettings } from "./intent-routes";
import type { ModelProfilesSettings } from "./model-profiles";
import type { RouteGroup } from "./route-groups";
import type { UiTuneSettings } from "./ui-tune";
import type { VasAgentPersonality } from "./vas-agent-personality";
import type { VasSubAgent } from "./vas-agent-subagents";
import type { WorkspaceBackendId, WorkspaceLayerfsSettings } from "./workspace";

/** Hooks 类型定义（与 src/main/hooks.ts 同构，但放 shared 层避免跨层 import）。
 * 事件分两类（见 src/main/hooks.ts）：
 * - 信息型（turn.* / tool.started / tool.completed / session.* / turn.step）：
 *   经 broadcast 的 HOOK_EVENT_MAP 触发，只旁观不拦截；
 * - 决策型（tool.check / tool.describe / prompt.submit）：在拦截点触发，
 *   hook 可返回 deny（阻断）/ modify（打补丁）。
 */
export type HookEvent =
  | "turn.started"
  | "turn.completed"
  | "turn.step"
  | "tool.started"
  | "tool.completed"
  | "tool.check"
  | "tool.describe"
  | "prompt.submit"
  | "permission.requested"
  | "permission.resolved"
  | "session.created"
  | "session.closed";

export interface HookConfig {
  event: HookEvent;
  program: string;
  args: string[];
  enabled: boolean;
  kernelFilter?: string;
  /**
   * hook 执行失败策略：
   * - "fail-open"：hook 跑不起来 = 放行（默认，信息型事件）
   * - "fail-closed"：hook 跑不起来 = 拒绝（安全类事件默认）
   * 未配置时由 sanitize 按事件类别解析默认值（见 src/main/hooks.ts）。
   */
  onError?: "fail-open" | "fail-closed";
}

/** 单内核配置（安全边界：只能追加参数/环境变量/默认模型，
 * 不能替换可执行程序本身——程序名固定在 launch-kernel.ts）。
 */
export interface KernelSettings {
  args?: string[];
  env?: Record<string, string>;
  model?: string;
  /** 套餐路由：绑定 provider 注册表条目 id（claude/codex/gemini/qwen 内核生效） */
  provider?: string;
  /**
   * 是否在会话选择器中启用（缺省 true）。
   * false 时 probeKernels 标为不可用，会话相关可用列表立即剔除。
   */
  enabled?: boolean;
}

/**
 * 用户自定义 ACP 内核（别名）。
 * program 必须属于 AllowedProgram 白名单；id 形如 custom:<slug>。
 */
export interface CustomKernelEntry {
  id: `custom:${string}`;
  label: string;
  protocol: "acp";
  program: AllowedProgram;
  defaultArgs: string[];
  hint?: string;
  enabled: boolean;
}

export interface RecentProject {
  path: string;
  lastOpenedAt: number;
  /** 置顶（排序最前，不受 lastOpenedAt 影响） */
  pinned?: boolean;
  /** 自定义显示名（默认取路径 basename） */
  displayName?: string;
  /** 自定义图标 emoji（默认 📁） */
  icon?: string;
  /** 标记为未读（高亮显示） */
  unread?: boolean;
}

/** MCP 服务器（统一 schema；各第三方配置格式各有翻译器）。 */
export interface McpServer {
  /** stdio = 本地命令子进程；remote = http/sse 远程端点 */
  type: "stdio" | "remote";
  enabled: boolean;
  /** stdio：可执行命令（完整路径或 PATH 名） */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** remote：服务端 URL（http/https） */
  url?: string;
  /** remote 传输协议：v2 = streamable HTTP（默认，2025-03-26+）；compat = 旧版 HTTP+SSE（2024-11-05） */
  transport?: "v2" | "compat";
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** 来源：user（本应用添加）/ import:<source> / plugin:<name> */
  source?: string;
}

export interface SkillsSettings {
  /** 禁用的 skill 目录绝对路径 */
  disabled: string[];
  /** 额外发现根（目录，其下每个子目录的 SKILL.md 会被扫描） */
  extraRoots: string[];
}

/** 通知器：邮件 / 即时消息，统一走 HTTP(S) Webhook（v1 不直连 SMTP）。 */
export type NotifierKind = "email" | "im";
export type NotifierPayloadPreset = "generic" | "slack" | "feishu" | "dingtalk";

export interface NotifierEntry {
  /** 稳定 id（小写 slug），步骤参数 notifierId 引用它 */
  id: string;
  kind: NotifierKind;
  label: string;
  enabled: boolean;
  /** Webhook 地址：https；本机中继允许 http://127.0.0.1 */
  url: string;
  /** 额外请求头（可放鉴权；不进入步骤 YAML） */
  headers?: Record<string, string>;
  /** email 默认收件人（逗号分隔） */
  to?: string;
  /** payload 形态；缺省 generic */
  provider?: NotifierPayloadPreset;
  /** 请求超时（1000–60000） */
  timeoutMs?: number;
}

export interface NotifierSettings {
  entries: NotifierEntry[];
}
/** Webhook 地址安全判定：https；本机中继允许 http://127.0.0.1 / localhost / [::1]。 */
export function isSafeNotifierUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw.trim());
    if (!u.hostname || u.username || u.password) return false;
    if (u.protocol === "https:") return true;
    if (u.protocol !== "http:") return false;
    const host = u.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * 会话级能力开关（会话右侧面板精细控制本会话可用的 MCP / Skills）。
 * 语义三态：字段缺省 = 跟随全局；空数组 = 本会话全禁；非空 = 本会话仅这些。
 * 变更在下次启动内核时生效（MCP 走启动注入过滤，skills 走启动参数）。
 */
export interface SessionCaps {
  /** 本会话允许的 MCP 服务器名（缺省跟随全局 enabled） */
  mcp?: string[];
  /** 本会话允许的 skill 目录绝对路径（缺省跟随全局 skills.disabled） */
  skills?: string[];
  /**
   * 本会话的资源授权层（`mcp://…` / `tool://…` / `agent://…` / `workflow://…`）。
   *
   * **与 `mcp` 并列而非取代**：`mcp` 是「MCP 服务器**名字**白名单」，喂给既有的
   * `filterMcpByAllow`（src/main/mcp.ts）给内核注入用；这里是 **URI + allow/deny/
   * denyAll 三态**的资源授权，走 `src/shared/resource-grants.ts` 的判定。
   * 两者表达力不同，合并会让已稳定的「换会话重配 MCP」路径承担新语义。
   * 判定语义（allow 并集 / deny 与 denyAll 跨层不可上抬）见该模块头注释。
   */
  resources?: import("./resource-registry").ResourceKindRules;
}

/**
 * 会话级预算/治理。键为 sessionId，缺省字段 = 不限/跟随全局。
 * 由 SessionManager 注入的访问器读取（壳层守卫用）。
 */
export interface SessionBudget {
  /** per-turn 毫秒软预算：回合墙钟超限 → 壳层主动 cancel */
  turnBudgetMs?: number;
  /** 每会话 effort 档位 */
  effort?: import("./protocol").EffortLevel;
  /** 每会话 token 上限（context.usage 累计超限触发降级/中止） */
  sessionTokenLimit?: number;
}

/** 全局 token 成本上限。 */
export interface TokenBudget {
  /** 自然日（本地时区）累计用量上限（基于 usage-ledger 估算） */
  dailyTokenLimit?: number;
  /** 触顶后的壳层行为 */
  onLimit?: "notify" | "cancel";
}

export interface PluginsSettings {
  /** 已安装插件目录名 → 是否启用（缺省视为启用） */
  enabled: Record<string, boolean>;
  /** 额外插件来源目录 */
  sources: string[];
  /**
   * 插件目录（catalog）JSON 的 http(s)/file URL。
   * 空 = 不拉取远程（浏览时返回空列表）。
   */
  catalogUrl?: string;
  /**
   * Ed25519 信任根公钥列表（PEM SPKI、SPKI DER base64、或 raw 32 字节 hex/base64）。
   * 与内置信任根合并后用于校验 catalog `signature`。
   */
  trustRoots?: string[];
  /**
   * 为 true 时，目录安装仅接受 signatureStatus === verified 的条目。
   * 缺省 false：未签名 / 未校验 / 无效签名仍可装（UI 标注）。
   */
  requireSignedCatalog?: boolean;
}

/**
 * 壳层 VAS Agent（状态栏侧栏多轮对话）。
 * defaultModel 为 providerId/modelId；空则回落 kernels.llm.model → 路由默认。
 * personalities 仅存用户自定义 / 自 AWF 克隆的条目；内置预设由代码提供。
 */
export interface VasAgentSettings {
  /** Host LLM 路由：providerId/modelId */
  defaultModel?: string;
  /** 用户自定义或从 AWF 克隆的个性（不含内置） */
  personalities?: VasAgentPersonality[];
  /** 当前启用的个性 id（内置或本地） */
  activePersonalityId?: string;
  /** 本机子代理（文案/开发/调研等；对话提案确认后写入） */
  subAgents?: VasSubAgent[];
  /** 当前选中的子代理 id；空/省略=主讨论 */
  activeSubAgentId?: string;
}

export type AwfAuthInvalidReason = "device_mismatch" | "decrypt_failed" | "unavailable" | "invalid";

/**
 * 共享网络代理定义（settings.networkProxy）。
 * enabled 仅表示「定义可用」，不会让全应用流量走代理；
 * 各套餐 / AWF 等路径需单独 opt-in（useProxy）。
 */
export type NetworkProxyType = "http" | "socks5";

export interface NetworkProxySettings {
  /** 定义开关：false 时即使各路径勾选 useProxy 也直连 */
  enabled: boolean;
  type: NetworkProxyType;
  host: string;
  port: number;
  username?: string;
  /** 明文存本机 settings.json（与 provider API Key 同级安全边界） */
  password?: string;
}

export interface AwfSettings {
  /** AWF 平台 API Base（默认 https://awf.seedwill.com） */
  baseUrl: string;
  /**
   * 可选 Bearer token。
   * 主进程内存为明文；落盘为按设备 safeStorage 信封；settings:get 对渲染端脱敏（见 secret-box / secret-mask）。
   */
  token?: string;
  /**
   * 上次加载凭据失败原因（仅内存提示；不落盘）。
   * 换机或密钥环损坏时出现，需重新登录。
   */
  authInvalidReason?: AwfAuthInvalidReason;
  /**
   * 是否经 settings.networkProxy 访问 AWF（缺省 false = 直连）。
   * 仅当 networkProxy.enabled 且 host/port 合法时生效。
   */
  useProxy?: boolean;
}

export interface Settings {
  /**
   * 下一会话默认内核。缺省表示不预选（新装或旧的 mock 默认已卸下）。
   * 渲染端再按外部 CLI → 可用套餐 llm → 已启用工作流的 workflow 回落。
   */
  defaultKernel?: KernelId;
  /** 当前选中的项目（显式指针；缺省回落 recentProjects[0]。
   * 点击项目不再依赖数组重排表达选中——稳定排序与选中态解耦） */
  activeProjectPath?: string;
  kernels: Record<string, KernelSettings>;
  /** 用户登记的自定义 ACP 内核（侧栏/探测合并展示） */
  customKernels: CustomKernelEntry[];
  recentProjects: RecentProject[];
  ui: {
    language?: "en" | "zh-CN" | "zh-TW" | "fr" | "de" | "es" | "ko" | "ja";
    showThoughts: boolean;
    autoExpandTools: boolean;
    /** 新会话首条 prompt 注入 .vca/project/context.md（跨内核项目记忆） */
    injectProjectContext: boolean;
    /** 主题色调（ocean/breeze/forest/sunset/rose/midnight） */
    theme?: string;
    /** 图标风格（outline/filled） */
    iconStyle?: string;
    /** 对话列宽度百分比（50–100，手工微调；缺省 96） */
    chatMaxWidthPct?: number;
    /**
     * 套餐额度选路与新建会话硬闸门（缺省 true）。
     * 与驾驶舱「套餐与额度」面板解绑：关面板不关掉额度保护。
     */
    quotaRouting?: boolean;
    /**
     * 驾驶舱「套餐与额度」面板（有效期/额度 + 预定义任务 + AI 编排）。
     * 兼容旧键名 timeMaster；缺省 true（面板默认展示）。
     */
    timeMaster?: boolean;
    /** 套餐临期（≤3 天）或任一额度 ≥90% 时自动生成工作计划（12 小时节流） */
    timeMasterAutoPlan?: boolean;
    /** 预定义任务每日自动运行一次（距上次运行 ≥20 小时；失败走现有通知链路） */
    timeMasterAutoRun?: boolean;
    /** 上次自动编排时间戳（节流用，勿在 UI 直接展示） */
    timeMasterLastAutoPlanAt?: number;
    /**
     * 免费模型搜索：设置页「模型与套餐」底部扫描/标记/优先级面板。
     * 真相源仍为 providers.*.models.*.priceTier；本开关仅控制 UI 显隐。缺省 false。
     */
    freeModelSeeker?: boolean;
    /** 驾驶舱 Dogfood 本机指标看板（缺省 false） */
    dogfoodMetrics?: boolean;
    /** AI 管家巡检入口（驾驶舱按钮 / 命令面板；缺省 false） */
    stewardScan?: boolean;
    /** 研读模块：NavRail / 欢迎席入口（缺省 false） */
    studyModule?: boolean;
    /** 知识库一级导航（NavRail；缺省 false；开启后 TopBar dock 同步可用） */
    knowledgeModule?: boolean;
    /**
     * 打开「模型与套餐」时自动同步公开价表（节流，默认开）。
     * false 时仅手动「同步价格」。
     */
    pricingAutoSync?: boolean;
    /**
     * 全局模型成本偏向：影响路由建议排序；辅助设计默认与此同步。
     * cheap | balanced | ignore；缺省 balanced。
     */
    modelCostBias?: import("./model-pricing").DesignCostBias;
    /** 驾驶舱卷起（折叠）的子面板 id 列表 */
    cockpitCollapsed?: string[];
    /**
     * XFCE 风格界面微调：全局字号/疏密/圆角 + 具名控件属性树。
     * 经设置页或 VAS Agent tune 模式写回；仅白名单键。
     */
    tune?: UiTuneSettings;
    /**
     * 自由流节流：turn.completed 启发式识别工作计划/阶段成果后弹窗，
     * 可按 review 路由做 Host LLM 一次性审核（见 workflow-free-flow-throttle）。
     */
    freeFlowThrottle?: import("./workflow-free-flow-throttle").FreeFlowThrottleSettings;
  };
  mcpServers: Record<string, McpServer>;
  skills: SkillsSettings;
  plugins: PluginsSettings;
  /** 壳层 VAS Agent（侧栏多轮；可选） */
  vasAgent?: VasAgentSettings;
  /** 知识库 / 讨论咨询注入（见 docs/knowledge-base.md） */
  knowledge?: KnowledgeSettingsSlice;
  awf: AwfSettings;
  /**
   * 共享网络代理定义。配置本身不改变默认流量路径；
   * 仅 providers.*.useProxy / awf.useProxy 等 opt-in 路径使用。
   */
  networkProxy?: NetworkProxySettings;
  /** provider 注册表（条目 id → ProviderEntry；key 明文本地，见 docs/security.md） */
  providers: Record<string, ProviderEntry>;
  /**
   * 信息接口（网页搜索 / 抓取）。内置 Brave、Firecrawl、Tavily、DeepSeek，
   * 自定义条目为 DeepSeek 同形。Key 只存本机。
   */
  infoEndpoints?: import("./info-endpoints").InfoEndpoint[];
  /** 通知器（邮件 / IM Webhook）；步骤只引用 id，地址与密钥不进 YAML */
  notifiers?: NotifierSettings;
  /**
   * 首选搜索提供方 id。空缺时按 DeepSeek、Brave、Tavily、Firecrawl 用第一个已启用项。
   * 只调用这一家，不并行。
   */
  preferredInfoSearch?: string;
  /**
   * 首选抓取提供方 id。空缺时按 DeepSeek、Firecrawl、Tavily 用第一个已启用项。
   */
  preferredInfoFetch?: string;
  /**
   * 模型路由组（Magpie 风格）：有序候选 providerId/modelId。
   * Host LLM / 工作流路由键为 group:<id> 与 rg:<id>；失败时按 strategy 切换。
   */
  routeGroups?: RouteGroup[];
  /**
   * 意图/难度分流（Magpie 风格）：意图档案 → domain×difficulty×role → routeBindings。
   * 输入栏意图选项与可选关键词探测共用。
   */
  intentRoutes?: IntentRouteSettings;
  /**
   * 模型方案 Profile（Magpie 风格）：一键保存/切换默认核、套餐启用集、内核绑定与能力路由草稿。
   */
  modelProfiles?: ModelProfilesSettings;
  /** 壳层 Hooks（生命周期事件触发用户命令；见 src/main/hooks.ts） */
  hooks: HookConfig[];
  /** 持久化「始终允许」权限规则（在设置 → 安全中可随时查看/撤销） */
  permissionAllowRules?: import("./permission-policy").PermissionAllowRule[];
  /** 置顶会话 id 列表（会话任务菜单「置顶」，侧栏分组内浮顶） */
  pinnedSessions?: string[];
  /** 会话级能力开关（会话 id → 本会话可用的 MCP / Skills） */
  sessionCaps?: Record<string, SessionCaps>;
  /** 会话级预算/治理（per-turn 毫秒预算 / effort / token 上限） */
  sessionBudget?: Record<string, SessionBudget>;
  /** 全局 token 预算 */
  tokenBudget?: TokenBudget;
  /** 工作区环形管理（存储资源限制 + 环形淘汰） */
  workspace?: WorkspaceSettings;
}

export interface WorkspaceSettings {
  /** 归档文件数上限（默认 200） */
  maxArchives: number;
  /** 归档总大小上限 MB（默认 500） */
  maxArchiveTotalMB: number;
  /** 每会话检查点回合数上限（默认 50） */
  maxCheckpointsPerSession: number;
  /** 检查点总量上限 MB（默认 200） */
  maxCheckpointTotalMB: number;
  /** 自动环形淘汰（超限时从最旧开始移入回收站） */
  autoPrune: boolean;
  /** 回收站保留天数（默认 30；超期只提醒，不自动删除） */
  trashRetentionDays: number;
  /** 回收站提醒间隔小时（默认 24；0 = 关闭提醒） */
  remindIntervalHours: number;
  /**
   * 会话级工作区后端（默认 passthrough）。
   * 切换只影响**之后新建**的会话。
   */
  backend?: WorkspaceBackendId;
  /** 关闭会话时 worktree 清理策略：clean = 仅清理无改动；keep = 总是保留 */
  worktreeCleanup?: "clean" | "keep";
  /** worktree 根目录（绝对路径；缺省 userData/worktrees） */
  worktreeRoot?: string;
  /** LayerFS 可选后端配置（探测失败时功能灰显，不影响默认路径） */
  layerfs?: WorkspaceLayerfsSettings;
}

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** 校验并裁剪单条自定义内核；非法返回 null。 */
export function sanitizeCustomKernelEntry(v: unknown): CustomKernelEntry | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  let id: `custom:${string}`;
  if (isCustomKernelId(raw.id)) {
    id = raw.id;
  } else if (typeof raw.id === "string" && SLUG_RE.test(raw.id)) {
    id = `custom:${raw.id}`;
  } else if (typeof raw.slug === "string" && SLUG_RE.test(raw.slug)) {
    id = `custom:${raw.slug}`;
  } else {
    return null;
  }
  if (typeof raw.label !== "string" || !raw.label.trim() || raw.label.length > 80) return null;
  if (raw.protocol !== undefined && raw.protocol !== "acp") return null;
  if (!isAllowedProgram(raw.program)) return null;
  if (!Array.isArray(raw.defaultArgs) || !raw.defaultArgs.every((a) => typeof a === "string")) {
    return null;
  }
  if (raw.defaultArgs.some((a: string) => a.includes("\0") || a.length > 500)) return null;
  if (raw.defaultArgs.length > 64) return null;
  const out: CustomKernelEntry = {
    id,
    label: raw.label.trim(),
    protocol: "acp",
    program: raw.program,
    defaultArgs: raw.defaultArgs as string[],
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
  };
  if (typeof raw.hint === "string" && raw.hint.length <= 400) out.hint = raw.hint;
  return out;
}

export function sanitizeCustomKernels(v: unknown): CustomKernelEntry[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: CustomKernelEntry[] = [];
  for (const item of v) {
    const e = sanitizeCustomKernelEntry(item);
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
    if (out.length >= 32) break;
  }
  return out;
}

/** 界面语言白名单（新增语言时同步 LANGUAGES / 8 套词典 / tests/i18n.test.ts）。 */
export const UI_LANGUAGES = ["en", "zh-CN", "zh-TW", "fr", "de", "es", "ko", "ja"] as const;
export type UiLanguage = (typeof UI_LANGUAGES)[number];

/**
 * 把系统 locale（app.getLocale() / navigator.language）映射到受支持的界面语言。
 * 不支持的语言返回 null——调用方决定回退（首启默认仍为 zh-CN，不改变产品默认）。
 */
export function mapUiLanguage(locale: unknown): UiLanguage | null {
  if (typeof locale !== "string" || !locale) return null;
  const lower = locale.toLowerCase();
  if (lower.startsWith("zh")) {
    return lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.startsWith("zh-mo") ? "zh-TW" : "zh-CN";
  }
  const base = lower.split(/[-_]/)[0];
  return base !== "zh" && (UI_LANGUAGES as readonly string[]).includes(base) ? (base as UiLanguage) : null;
}
