/**
 * 壳层 VAS Agent：主进程持多轮 history，经 Host LLM（completeWorkflowLlm）作答。
 * 不创建普通会话，不污染 session 列表。
 * 讨论记录落盘 userData/vas-agent-history.json，重启后可续聊。
 *
 * 历史键：
 * - mode: chat | bind | scan | tune（v1 兼容）
 * - 子代理线程：sub:<id>（v2；仅讨论咨询路径使用）
 */
import fs from "node:fs";
import path from "node:path";
import type { Settings } from "../shared/settings";
import type { WorkflowSettings } from "../shared/workflow-settings";
import {
  buildWorkflowLlmRoutes,
  completeWorkflowLlm,
  pickWorkflowLlmRoute,
} from "./workflow-llm";
import { queryProjectIssues, type ProjectIssuesResult } from "./task-query";
import {
  appendPersonalityToSystem,
  resolveActivePersonality,
} from "../shared/vas-agent-personality";
import {
  appendSubAgentToSystem,
  resolveActiveSubAgent,
  searchVasHistoryThreads,
  type VasHistoryThread,
} from "../shared/vas-agent-subagents";
import { isVasAgentSkillId, type VasAgentSkillId } from "../shared/vas-agent-skills";

export type VasAgentMode = VasAgentSkillId;

export type VasAgentChatMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

const HISTORY_CAP = 40;
const HISTORY_FILE = "vas-agent-history.json";
const MODES: readonly VasAgentMode[] = ["chat", "bind", "scan", "tune", "agents"];

/** 线程键：mode 或 sub:<id> */
type HistoryKey = string;

const historyByKey = new Map<HistoryKey, VasAgentChatMessage[]>();
let historyUserData: string | null = null;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function isMode(v: unknown): v is VasAgentMode {
  return isVasAgentSkillId(v);
}

export function parseVasAgentMode(v: unknown): VasAgentMode {
  return isMode(v) ? v : "chat";
}

function isSubKey(v: string): boolean {
  return /^sub:[A-Za-z0-9._:-]{1,80}$/.test(v);
}

function sanitizeStoredMessages(raw: unknown): VasAgentChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: VasAgentChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if (role !== "user" && role !== "assistant") continue;
    if (typeof content !== "string" || !content.trim()) continue;
    out.push({ role, content: content.slice(0, 100_000) });
    if (out.length >= HISTORY_CAP) break;
  }
  return out;
}

function historyFilePath(userData: string): string {
  return path.join(userData, HISTORY_FILE);
}

function historyKeyFor(mode: VasAgentMode, subAgentId?: string | null): HistoryKey {
  const sid = typeof subAgentId === "string" ? subAgentId.trim() : "";
  if (mode === "chat" && sid) return `sub:${sid.slice(0, 80)}`;
  return mode;
}

function flushHistoryToDisk(): void {
  if (!historyUserData) return;
  const byMode: Record<string, VasAgentChatMessage[]> = {};
  const bySubAgent: Record<string, VasAgentChatMessage[]> = {};
  for (const [key, msgs] of historyByKey) {
    if (!msgs.length) continue;
    if (isMode(key)) byMode[key] = msgs;
    else if (isSubKey(key)) bySubAgent[key.slice(4)] = msgs;
  }
  const payload = {
    version: 2 as const,
    byMode,
    ...(Object.keys(bySubAgent).length ? { bySubAgent } : {}),
  };
  try {
    fs.writeFileSync(historyFilePath(historyUserData), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  } catch {
    // 落盘失败不阻断对话
  }
}

function schedulePersist(): void {
  if (!historyUserData) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushHistoryToDisk();
  }, 200);
}

/**
 * 绑定 userData 并加载已保存的讨论记录。应用启动时调用一次。
 * 测试可传入临时目录；传空字符串可关闭持久化。
 * 兼容 v1（仅 byMode）与 v2（byMode + bySubAgent）。
 */
export function configureVasAgentHistoryStore(userData: string | null): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  historyByKey.clear();
  historyUserData = userData && userData.trim() ? userData.trim() : null;
  if (!historyUserData) return;
  try {
    const raw = fs.readFileSync(historyFilePath(historyUserData), "utf8");
    const parsed = JSON.parse(raw) as { byMode?: unknown; bySubAgent?: unknown };
    const byMode = parsed?.byMode;
    if (byMode && typeof byMode === "object" && !Array.isArray(byMode)) {
      for (const [k, v] of Object.entries(byMode as Record<string, unknown>)) {
        if (!isMode(k)) continue;
        const msgs = sanitizeStoredMessages(v);
        if (msgs.length) historyByKey.set(k, msgs);
      }
    }
    const bySub = parsed?.bySubAgent;
    if (bySub && typeof bySub === "object" && !Array.isArray(bySub)) {
      for (const [id, v] of Object.entries(bySub as Record<string, unknown>)) {
        const sid = id.trim().slice(0, 80);
        if (!sid || !/^[A-Za-z0-9._:-]+$/.test(sid)) continue;
        const msgs = sanitizeStoredMessages(v);
        if (msgs.length) historyByKey.set(`sub:${sid}`, msgs);
      }
    }
  } catch {
    // 无文件或损坏：从空历史开始
  }
}

/** 测试用：立即落盘（若已配置 store）。 */
export function persistVasAgentHistoryNow(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  flushHistoryToDisk();
}

function getHistory(key: HistoryKey): VasAgentChatMessage[] {
  return historyByKey.get(key) ?? [];
}

function setHistory(key: HistoryKey, messages: VasAgentChatMessage[]): void {
  const next = messages.slice(-HISTORY_CAP);
  if (next.length === 0) historyByKey.delete(key);
  else historyByKey.set(key, next);
  schedulePersist();
}

export function resetVasAgentHistory(mode?: VasAgentMode, subAgentId?: string | null): void {
  if (mode) {
    const key = historyKeyFor(mode, subAgentId);
    historyByKey.delete(key);
    // 清空主 chat 时不连带清子代理线程；显式无 mode = 全清
  } else {
    historyByKey.clear();
  }
  schedulePersist();
}

export function getVasAgentHistory(
  mode: VasAgentMode,
  subAgentId?: string | null,
): VasAgentChatMessage[] {
  return [...getHistory(historyKeyFor(mode, subAgentId))];
}

/** 全部可搜索线程（mode + 子代理）。 */
export function listVasAgentHistoryThreads(): VasHistoryThread[] {
  const threads: VasHistoryThread[] = [];
  for (const mode of MODES) {
    const msgs = getHistory(mode);
    if (!msgs.length) continue;
    threads.push({ threadKey: mode, mode, messages: [...msgs] });
  }
  for (const [key, msgs] of historyByKey) {
    if (!key.startsWith("sub:") || !msgs.length) continue;
    const subAgentId = key.slice(4);
    threads.push({
      threadKey: key,
      mode: "chat",
      subAgentId,
      messages: [...msgs],
    });
  }
  return threads;
}

/** 全局搜索已保留讨论记录。 */
export function searchVasAgentHistory(query: string, limit = 40) {
  return searchVasHistoryThreads(listVasAgentHistoryThreads(), query, limit);
}

const BIND_SYSTEM = `你是 VAS 壳层助手，帮助用户配置「能力 + 难度 → 模型」绑定。
规则：
- 结合上下文中的现有绑定、可用模型路由、套餐意愿/优先级作答。
- 信息不足时用简短问题多轮澄清，不要编造不存在的 provider/model。
- 当你准备好一份可写回的建议时，在回复末尾附加且仅附加一个 JSON 代码块，格式：
\`\`\`json
{"domainId":"...","bindings":[{"capability":"...","difficulty":"easy|standard|hard","models":["provider/model"]}],"suggestionMode":true,"layer":"L0"}
\`\`\`
- 未准备好写回时不要输出该 JSON 块。
- 不要输出 API Key 或 baseURL。`;

const SCAN_SYSTEM = `你是 VAS 壳层助手，根据「最近项目」的任务事实包生成完成情况与待办报告。
规则：
- 只依据事实包中的项目与 bd 任务数据，不要臆造 issue id。
- 输出结构清晰的 Markdown：总览 → 各项目完成率/进行中/阻塞（P1）→ 建议下一步。
- 若某项目无 .beads 或查询失败，如实写出原因。`;

const CHAT_SYSTEM = `你是 VAS（Visual Agent Shell）壳层助手，擅长「方案讨论」与「问题咨询」。
规则：
- 帮用户理清目标、约束、选项与取舍；可用简短提纲、对比表或分步追问。
- 信息不足时先澄清关键前提，不要编造本机未提供的配置、模型或项目事实。
- 也可回答工作流绑定、任务与设置的一般问题；回答简洁，使用用户语言。
- 创建子代理请优先引导用户切换到「子代理」技能；若用户坚持在本模式完成，可在末尾附加 JSON：
\`\`\`json
{"subAgents":[{"id":"sub-copy-1","name":"文案子代理","rolePrompt":"…","preferredModel":"provider/model","tags":["writing"]}]}
\`\`\`
- preferredModel 必须是本机已有的 provider/model；未准备好写回时不要输出该 JSON 块。`;

const TUNE_SYSTEM = `你是 VAS 壳层助手，帮助用户做「XFCE 风格」界面控件级微调。
规则：
- 只能建议白名单全局字段与控件 id（见上下文），不要发明 CSS 或任意选择器。
- 全局：fontScale(0.85–1.35)、density(0.8–1.3)、radiusScale(0.7–1.4)。
- 控件 props：fontScale、density、opacity(0.4–1)、hidden(boolean)。
- 信息不足时简短澄清；准备好写回时在回复末尾附加且仅附加一个 JSON 代码块：
\`\`\`json
{"tune":{"fontScale":1,"density":1,"radiusScale":1,"controls":{"statusbar":{"fontScale":0.95}}}}
\`\`\`
- 未准备好写回时不要输出该 JSON 块。`;

const AGENTS_SYSTEM = `你是 VAS 壳层助手，帮助用户按本机模型套餐意愿与能力偏置，设计专业化「子代理」。
规则：
- 子代理 = 名称 + 角色提示词 + 可选首选模型(provider/model) + 可选 tags（如 writing/coding/research）。
- 结合上下文中的 usageIntent/preferFor、priceTier、可用路由与既有子代理；不要编造不存在的 provider/model。
- 典型例子：文案子代理、开发子代理、调研子代理；也可按用户目标自定义。
- 更新已有子代理：复用相同 id，mode 用 merge；可只输出要改的字段（须带 id）。
- 信息不足时用简短问题多轮澄清。
- 准备好写回时在回复末尾附加且仅附加一个 JSON 代码块：
\`\`\`json
{"subAgents":[{"id":"sub-writing","name":"文案子代理","rolePrompt":"…","preferredModel":"provider/model","tags":["writing"]}],"mode":"merge"}
\`\`\`
- 未准备好写回时不要输出该 JSON 块。
- 不要输出 API Key 或 baseURL。`;

function systemForMode(mode: VasAgentMode): string {
  if (mode === "bind") return BIND_SYSTEM;
  if (mode === "scan") return SCAN_SYSTEM;
  if (mode === "tune") return TUNE_SYSTEM;
  if (mode === "agents") return AGENTS_SYSTEM;
  return CHAT_SYSTEM;
}

function resolveModelRoute(
  settings: Settings,
  wfSettings: WorkflowSettings,
  modelOverride?: string,
) {
  const routes = buildWorkflowLlmRoutes(settings.providers ?? {}, wfSettings, {
    routeGroups: settings.routeGroups,
      costBias: settings.ui?.modelCostBias,
  });
  const want =
    (typeof modelOverride === "string" && modelOverride.trim()) ||
    settings.vasAgent?.defaultModel?.trim() ||
    settings.kernels?.llm?.model?.trim() ||
    "";
  if (want) {
    const picked = pickWorkflowLlmRoute(routes, { model: want });
    if (picked) return { route: picked, model: want, routes };
  }
  const fallback = routes.__default__;
  return { route: fallback, model: fallback?.route ?? "", routes };
}

/** 汇总 recentProjects 的 bd 任务（顺序查询，最多 12 个）。 */
export async function gatherRecentProjectIssues(
  projects: readonly { path: string }[],
  limit = 12,
): Promise<Array<{ cwd: string; name: string; result: ProjectIssuesResult }>> {
  const out: Array<{ cwd: string; name: string; result: ProjectIssuesResult }> = [];
  const seen = new Set<string>();
  for (const p of projects) {
    const cwd = typeof p.path === "string" ? p.path.trim() : "";
    if (!cwd || seen.has(cwd)) continue;
    seen.add(cwd);
    const result = await queryProjectIssues(cwd);
    out.push({ cwd, name: path.basename(cwd) || cwd, result });
    if (out.length >= limit) break;
  }
  return out;
}

export function formatScanFactPack(
  rows: Array<{ cwd: string; name: string; result: ProjectIssuesResult }>,
): string {
  const lines: string[] = ["【最近项目任务事实包】"];
  if (rows.length === 0) {
    lines.push("（无 recentProjects）");
    return lines.join("\n");
  }
  for (const row of rows) {
    lines.push(`\n## ${row.name}`);
    lines.push(`path: ${row.cwd}`);
    if (!row.result.ok) {
      lines.push(`error: ${row.result.error ?? "查询失败"}`);
      continue;
    }
    const issues = row.result.issues ?? [];
    const closed = issues.filter((i) => i.status === "closed").length;
    const inProg = issues.filter((i) => i.status === "in-progress" || i.status === "in_progress").length;
    const open = issues.length - closed;
    lines.push(`total=${issues.length} open=${open} in_progress=${inProg} closed=${closed}`);
    const pct = issues.length ? Math.round((closed / issues.length) * 100) : 0;
    lines.push(`completion=${pct}%`);
    for (const i of issues
      .filter((x) => x.status !== "closed")
      .sort((a, b) => a.priority - b.priority)
      .slice(0, 15)) {
      lines.push(`- [P${i.priority}][${i.status}] ${i.id} ${i.title}`);
    }
  }
  return lines.join("\n");
}

export type VasAgentChatResult =
  | { ok: true; reply: string; model: string; messages: VasAgentChatMessage[] }
  | { ok: false; error: string; messages?: VasAgentChatMessage[] };

export async function runVasAgentChat(input: {
  settings: Settings;
  wfSettings: WorkflowSettings;
  mode: VasAgentMode;
  text: string;
  /** 附加上下文（绑定摘要 / 扫描事实包），仅本轮注入为 system 后缀 */
  context?: string;
  model?: string;
  reset?: boolean;
  /** 讨论咨询下启用的子代理 id（其它 mode 忽略） */
  subAgentId?: string;
}): Promise<VasAgentChatResult> {
  const mode = input.mode;
  const subAgentId = mode === "chat" ? input.subAgentId : undefined;
  const histKey = historyKeyFor(mode, subAgentId);
  if (input.reset) resetVasAgentHistory(mode, subAgentId);

  const text = input.text.trim();
  if (!text) return { ok: false, error: "消息为空" };

  const activeSub =
    mode === "chat"
      ? resolveActiveSubAgent(input.settings.vasAgent?.subAgents, subAgentId)
      : null;

  const modelOverride =
    (typeof input.model === "string" && input.model.trim()) ||
    activeSub?.preferredModel ||
    activeSub?.preferredModels?.[0] ||
    undefined;

  const { route, model } = resolveModelRoute(input.settings, input.wfSettings, modelOverride);
  if (!route) {
    return {
      ok: false,
      error: "无可用 Host LLM 路由：请在「模型与套餐」启用提供方，并配置 VAS Agent 默认模型",
    };
  }

  const prev = getHistory(histKey);
  const personality = resolveActivePersonality(
    input.settings.vasAgent?.personalities,
    input.settings.vasAgent?.activePersonalityId,
  );
  let system = appendPersonalityToSystem(systemForMode(mode), personality);
  system = appendSubAgentToSystem(system, activeSub);
  const systemParts = [system];
  if (input.context?.trim()) systemParts.push(input.context.trim());

  const messages: VasAgentChatMessage[] = [
    { role: "system", content: systemParts.join("\n\n") },
    ...prev.filter((m) => m.role !== "system"),
    { role: "user", content: text },
  ];

  const result = await completeWorkflowLlm(route, text, {
    messages,
    maxTokens: mode === "scan" ? 6144 : 4096,
    sessionId: `vas-agent-${histKey}`,
    activeIntentId: input.settings.intentRoutes?.activeIntentId,
  });

  if (!result.ok) {
    return { ok: false, error: result.error, messages: prev };
  }

  const next: VasAgentChatMessage[] = [
    ...prev.filter((m) => m.role !== "system"),
    { role: "user", content: text },
    { role: "assistant", content: result.text },
  ];
  setHistory(histKey, next);
  return {
    ok: true,
    reply: result.text,
    model: model || route.route,
    messages: getVasAgentHistory(mode, subAgentId),
  };
}

export { extractBindProposalJson } from "../shared/vas-agent-parse";
export { extractUiTuneProposalJson } from "../shared/ui-tune";
export { extractSubAgentsProposalJson } from "../shared/vas-agent-subagents";
export { extractSubAgentProposalJson } from "../shared/vas-agent-subagents";
