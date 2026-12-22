/**
 * 将 vendored 引擎（resources/workflow-engine）英文校验消息映射为
 * VAS 侧可本地化结构（中文模板 + messageParts）。
 * 不改引擎源码：re-vendor 安全；映射按前缀/正则容错。
 */
import { rawReason, type ReasonPart } from "./route-suggest";

export interface EngineIssueInput {
  path: string;
  message: string;
  severity?: string;
  code?: string;
}

export interface LocalizedEngineIssue {
  /** 未翻译中文原文（兼容/日志） */
  message: string;
  messageParts: ReasonPart[];
}

type Rule = {
  /** 精确匹配或 RegExp；RegExp 捕获组填入模板 {0}/{1}/… */
  match: string | RegExp;
  /** 可选引擎 code 优先命中 */
  code?: string;
  template: string;
};

const RULES: Rule[] = [
  { match: "Name is required", template: "必须填写名称" },
  { match: "Name must be [a-z0-9-]+", template: "名称须为 [a-z0-9-]+" },
  { match: "Name must be <= 63 chars", template: "名称长度不能超过 63" },
  {
    code: "capability_missing",
    match: /^Capability not available on this engine:\s*(.+?)(?:\s*\(|$)/i,
    template: "本引擎不支持能力：{0}（平台专用类型仍可同步到 AWF）",
  },
  {
    code: "resource_unenforced",
    match: /^Resource "([^"]+)" is declared but not enforced/i,
    template: "资源「{0}」已声明但未强制执行（仅实现 concurrency）",
  },
  {
    match: /^Resource "([^"]+)" limit must be a positive number/i,
    template: "资源「{0}」的 limit 必须为正数",
  },
  { match: "spec.steps must be an array", template: "spec.steps 必须是数组" },
  // —— use 步骤（资源使用；授权判定在 Host，不在引擎）——
  {
    match: /^Use step requires "resource"$/i,
    template: "use 步骤需要填写 resource（资源 URI）",
  },
  {
    match: /^Use step action must be discover or invoke$/i,
    template: "use 步骤的 action 只能是 discover 或 invoke",
  },
  // —— knowledge 步骤（只读知识检索；Host 侧 fail-closed）——
  {
    match: /^Knowledge step requires "query"$/i,
    template: "knowledge 步骤需要填写 query（支持 {{ 变量 }}）",
  },
  {
    match: /^Knowledge step scope must be project, global, team, remote, or all/i,
    template: "knowledge 步骤的 scope 只能是 project / global / team / remote / all（all 不能与其它层并列）",
  },
  {
    match: /^Knowledge step limit must be an integer between 1 and 8$/i,
    template: "knowledge 步骤的 limit 必须是 1–8 的整数",
  },
  {
    match: /^Knowledge step tags must be an array of strings$/i,
    template: "knowledge 步骤的 tags 必须是字符串数组",
  },
  // —— dispatch=awf-executor（跨机器执行声明）——
  {
    match: /^dispatch must be local or awf-executor$/i,
    template: "dispatch 只能是 local 或 awf-executor",
  },
  {
    match: /^Dispatch is only supported on llm\/task steps$/i,
    template: "dispatch 仅支持 llm / task 步骤",
  },
  {
    match: /^dispatch_options requires dispatch=awf-executor$/i,
    template: "dispatch_options 需要同时声明 dispatch: awf-executor",
  },
  {
    match: /^dispatch_options must be an object$/i,
    template: "dispatch_options 必须是对象",
  },
  {
    match: /^dispatch_options\.labels must be a string mapping$/i,
    template: "dispatch_options.labels 必须是字符串映射",
  },
  {
    match: /^dispatch label keys\/values are invalid$/i,
    template: "dispatch_options.labels 的键或值非法",
  },
  {
    match: /^dispatch_options\.deadline_sec must be an integer between 30 and 86400$/i,
    template: "dispatch_options.deadline_sec 必须是 30–86400 的整数",
  },
  {
    match: /^dispatch_options\.permission_policy must be a string of at most 64 chars$/i,
    template: "dispatch_options.permission_policy 必须是不超过 64 字符的字符串",
  },
  // —— spec.grants（需求声明语法校验；授权判定在 preflight，不在此）——
  {
    code: "grant_malformed",
    match: /^spec\.grants must be an array$/i,
    template: "spec.grants 必须是数组",
  },
  {
    code: "grant_malformed",
    match: /^spec\.grants must have at most (\d+) entries$/i,
    template: "spec.grants 最多允许 {0} 条",
  },
  {
    code: "grant_malformed",
    match: /^Each grant must be an object$/i,
    template: "每条 grant 必须是对象",
  },
  {
    code: "grant_malformed",
    match: /^grant\.resource must be a non-empty string$/i,
    template: "grant.resource 必须是非空字符串",
  },
  {
    code: "grant_malformed",
    match: /^grant\.resource must be <= (\d+) chars$/i,
    template: "grant.resource 长度不能超过 {0}",
  },
  {
    code: "grant_malformed",
    match: /^grant\.(reason|ops|maxCalls|distance|trust|onMissing)\b/,
    template: "grant 字段格式不正确：{0}",
  },
  {
    code: "seedless_empty",
    match: /^Empty steps \(seedless\)/i,
    template: "步骤为空（无种子）；监督者将生长图",
  },
  { match: "At least one step is required", template: "至少需要一个步骤" },
  { match: "Duplicate step ID", template: "步骤 ID 重复" },
  {
    match: /^Dependency "([^"]+)" not found/i,
    template: "找不到依赖「{0}」",
  },
  { match: "Workflow contains a cycle", template: "工作流存在环" },
  { match: "Step ID must be [a-z0-9-]+", template: "步骤 ID 须为 [a-z0-9-]+" },
  {
    match: /^Invalid step type:\s*(.+)$/i,
    template: "无效的步骤类型：{0}",
  },
  { match: "run must be a string", template: "run 必须是字符串" },
  { match: "timeout must be a non-negative number", template: "timeout 必须是非负数" },
  { match: "prompt must be a string", template: "prompt 必须是字符串" },
  { match: "question must be a string", template: "question 必须是字符串" },
  { match: "options must be an array of strings", template: "options 必须是字符串数组" },
  { match: "pass must be an array of strings", template: "pass 必须是字符串数组" },
  { match: "ref must be a string", template: "ref 必须是字符串" },
  { match: "env must be a string mapping", template: "env 必须是字符串映射" },
  {
    match: "maxTokens must be a non-negative number",
    template: "maxTokens 必须是非负数",
  },
  { match: 'Script step requires "run"', template: "script 步骤需要填写 run" },
  {
    match: 'Task step requires "inputs" or "run"',
    template: "task 步骤需要填写 inputs 或 run",
  },
  { match: 'LLM step requires "prompt"', template: "llm 步骤需要填写 prompt" },
  {
    match: 'Approval step requires "question"',
    template: "approval 步骤需要填写 question",
  },
  {
    match: 'Approval step requires "options"',
    template: "approval 步骤需要填写 options",
  },
  {
    match: 'Sub-workflow step requires "ref"',
    template: "sub_workflow 步骤需要填写 ref",
  },
  {
    match: 'Collab peer step requires "peer"',
    template: "协作 peer 步骤需要填写 peer",
  },
  {
    match: 'Collab peer requires "peer.kind"',
    template: "协作 peer 需要填写 peer.kind",
  },
  {
    match: "peer.kind must be session, agent, or workflow",
    template: "peer.kind 须为 session、agent 或 workflow",
  },
  {
    match: 'Closed peer (open=false) requires "peer.jid"',
    template: "封闭 peer（open=false）需要填写 peer.jid",
  },
  {
    match: 'Open peer requires "peer.slot"',
    template: "开放 peer 需要填写 peer.slot",
  },
  {
    match: "peer.rejoin must be resume, replace, or reject",
    template: "peer.rejoin 须为 resume、replace 或 reject",
  },
  {
    match: "retries must be a non-negative integer",
    template: "retries 必须是非负整数",
  },
  {
    match: "on_failure must be fail, skip, compensate, or heal",
    template: "on_failure 须为 fail、skip、compensate 或 heal",
  },
  {
    match: 'on_failure=compensate requires "compensation"',
    template: "on_failure=compensate 时需要填写 compensation",
  },
  /** 兜底：保留原文信息量，外层包一层可本地化前缀 */
  { match: /^(.*)$/s, template: "引擎校验：{0}" },
];

/** 引擎英文 diagnostic → 中文模板 + messageParts（供 renderReasonParts）。 */
export function localizeEngineIssue(raw: EngineIssueInput): LocalizedEngineIssue {
  const message = String(raw.message ?? "").trim();
  const code = typeof raw.code === "string" ? raw.code : undefined;

  for (const rule of RULES) {
    if (rule.code && code && code !== rule.code) continue;
    if (typeof rule.match === "string") {
      if (message !== rule.match && !message.startsWith(rule.match)) continue;
      const parts: ReasonPart[] = [{ template: rule.template }];
      return { message: rawReason(parts), messageParts: parts };
    }
    const m = message.match(rule.match);
    if (!m) continue;
    // code 规则在无 code 时仍允许按 message 命中（容错引擎措辞微调）
    const params = m.slice(1).map((g) => g ?? "");
    const parts: ReasonPart[] = [
      params.length > 0 ? { template: rule.template, params } : { template: rule.template },
    ];
    return { message: rawReason(parts), messageParts: parts };
  }

  const parts: ReasonPart[] = [{ template: "引擎校验：{0}", params: [message || "?"] }];
  return { message: rawReason(parts), messageParts: parts };
}

/** 测试与清单：全部中文模板键（不含兜底动态句）。 */
export function engineMessageTemplateKeys(): string[] {
  const keys = new Set<string>();
  for (const rule of RULES) {
    keys.add(rule.template);
  }
  return [...keys];
}
