/**
 * 权限策略按模型类别分叉。
 *
 * 分化后的两端都会坏，用同一个策略必然顾此失彼：
 * - 实时响应型：TTFT 低，一分钟能发起十几次工具调用 → 逐条弹窗会把用户淹没，
 *   真正的写操作反而被淹没在噪音里；
 * - 深度思考型：单回合耗时长、无人值守时长 → 「自动接受」的危险窗口大得多。
 *
 * 故：用户显式设定的三档模式永远最高优先（尊重既有语义，不夺权）；
 * 仅在用户留在 default（弹窗）时，按模型类别给出**建议策略**。
 *
 * 只读类请求自动放行，但仍**逐条落审计**（main 侧 respondPermission 路径不变），
 * UI 侧保留可展开的自动放行清单——与本项目「隐私透明度」的既有定位一致：
 * 自动不等于不可见。
 */
import type { PermissionRequest } from "./protocol";
import type { LatencyClass } from "./providers";

/** 只读 = 不改变工作区与外部状态；其余（写/删/执行/网络）一律算写。 */
export type PermissionRisk = "read" | "write";

export type PermissionPolicy = "prompt" | "auto-read" | "auto-accept" | "auto-reject" | "allow-rule";

/** 持久化「始终允许」规则（保存在 settings.permissionAllowRules，可在设置 → 安全中随时撤销）。 */
export interface PermissionAllowRule {
  id: string;
  /** 匹配模式：工具/标题精确或前缀，或命令前缀（大小写不敏感） */
  pattern: string;
  /** 匹配维度：tool（工具/操作对象）或 command（命令前缀） */
  scope: "tool" | "command";
  /** 创建时间 ISO 字符串 */
  createdAt: string;
}

export interface PermissionMeta {
  objectName: string;
  kind?: string;
  command?: string;
  path?: string;
  risk: PermissionRisk;
  suggestedRule?: { scope: "tool" | "command"; pattern: string };
}

export interface PermissionDecision {
  policy: PermissionPolicy;
  /** 需要自动应答时的动作；undefined = 交给用户 */
  autoDecide?: "allow" | "reject";
  reason: string;
  matchedRuleId?: string;
}

/** 从原始请求中提取结构化元数据（供弹窗展示与规则匹配共用）。 */
export function extractPermissionMeta(req: PermissionRequest): PermissionMeta {
  const raw = req.raw as
    | {
        toolCall?: {
          title?: string;
          kind?: string;
          rawInput?: Record<string, unknown>;
        };
        params?: {
          toolCall?: { title?: string };
          path?: string;
          command?: string;
        };
        input?: Record<string, unknown>;
      }
    | undefined;
  const objectName = (req.title || raw?.toolCall?.title || raw?.params?.toolCall?.title || req.toolCallId || "").trim();
  const kind = raw?.toolCall?.kind?.trim() || undefined;
  const rawInput = raw?.toolCall?.rawInput ?? raw?.input;
  const strField = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
  const command =
    strField(raw?.params?.command) ??
    strField(rawInput?.command) ??
    strField(rawInput?.cmd);
  const path =
    strField(raw?.params?.path) ??
    strField(rawInput?.path) ??
    strField(rawInput?.file_path) ??
    strField(rawInput?.filePath);
  const risk = permissionRisk(req);

  let suggestedRule: { scope: "tool" | "command"; pattern: string } | undefined;
  if (command) {
    const tokens = command.split(/\s+/).filter(Boolean);
    const prefix = tokens.slice(0, Math.min(2, tokens.length)).join(" ");
    if (prefix) suggestedRule = { scope: "command", pattern: prefix };
  } else if (objectName) {
    suggestedRule = { scope: "tool", pattern: objectName };
  }

  return { objectName, kind, command, path, risk, suggestedRule };
}

export function sanitizePermissionAllowRules(raw: unknown): PermissionAllowRule[] {
  if (!Array.isArray(raw)) return [];
  const out: PermissionAllowRule[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const pattern = typeof r.pattern === "string" ? r.pattern.trim().slice(0, 160) : "";
    const scope = r.scope === "command" ? "command" : r.scope === "tool" ? "tool" : null;
    if (!pattern || !scope) continue;
    const dedupKey = `${scope}:${pattern.toLowerCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({
      id: typeof r.id === "string" && r.id.trim() ? r.id.trim().slice(0, 64) : dedupKey,
      pattern,
      scope,
      createdAt: typeof r.createdAt === "string" && r.createdAt ? r.createdAt : new Date().toISOString(),
    });
    if (out.length >= 200) break;
  }
  return out;
}

export function matchPermissionAllowRule(
  req: PermissionRequest,
  rules?: PermissionAllowRule[],
): PermissionAllowRule | undefined {
  if (!rules || rules.length === 0) return undefined;
  const meta = extractPermissionMeta(req);
  const objLower = meta.objectName.toLowerCase();
  const cmdLower = meta.command?.toLowerCase();
  for (const rule of rules) {
    const pat = rule.pattern.trim().toLowerCase();
    if (!pat) continue;
    if (rule.scope === "command") {
      if (cmdLower && (cmdLower === pat || cmdLower.startsWith(`${pat} `))) {
        return rule;
      }
    } else if (rule.scope === "tool") {
      if (objLower && (objLower === pat || objLower.startsWith(`${pat}:`) || objLower.startsWith(`${pat} `))) {
        return rule;
      }
    }
  }
  return undefined;
}

/** ACP / 各内核的 toolCall.kind → 只读判定。未知 kind 一律按 write（保守）。 */
const READ_KINDS = new Set(["read", "search", "fetch", "think"]);

/**
 * 从请求本身判定风险等级。
 * 优先用内核给的 toolCall.kind；拿不到时按标题做**保守**启发式——
 * 宁可多问一次，也不要在识别不出时误自动放行。
 */
export function permissionRisk(req: PermissionRequest): PermissionRisk {
  const raw = req.raw as { toolCall?: { kind?: string } } | undefined;
  const kind = raw?.toolCall?.kind?.trim().toLowerCase();
  if (kind) return READ_KINDS.has(kind) ? "read" : "write";
  const title = req.title.trim().toLowerCase();
  if (!title) return "write";
  const readVerbs = /^(read|view|cat|list|grep|search|glob|find|open|fetch|get)\b/;
  const writeVerbs = /\b(write|edit|delete|remove|move|rename|run|exec|shell|bash|commit|push|install)\b/;
  if (writeVerbs.test(title)) return "write";
  if (readVerbs.test(title)) return "read";
  return "write";
}

/**
 * 解析一条权限请求该怎么处理。
 *
 * @param mode 用户显式设定的会话权限模式（default/auto-accept/readonly）
 * @param latencyClass 当前会话绑定模型的延迟类别（未判定时传 undefined → 按 balanced）
 * @param allowRules 用户持久化保存的「始终允许」规则（可选）
 */
export function resolvePermission(
  mode: string,
  latencyClass: LatencyClass | undefined,
  req: PermissionRequest,
  allowRules?: PermissionAllowRule[],
): PermissionDecision {
  const risk = permissionRisk(req);
  // 1) 用户显式设定最高优先：不因模型类别夺权
  if (mode === "auto-accept") {
    return { policy: "auto-accept", autoDecide: "allow", reason: "用户设为自动接受" };
  }
  if (mode === "readonly") {
    return { policy: "auto-reject", autoDecide: "reject", reason: "用户设为只读" };
  }
  // 2) 用户显式保存的「始终允许」规则（仅在 default 档生效；readonly 仍最高优先拦截）
  const matched = matchPermissionAllowRule(req, allowRules);
  if (matched) {
    return {
      policy: "allow-rule",
      autoDecide: "allow",
      reason: `命中始终允许规则：${matched.pattern}`,
      matchedRuleId: matched.id,
    };
  }
  // 3) default 档：按模型类别给建议策略
  if (latencyClass === "realtime") {
    if (risk === "read") {
      return { policy: "auto-read", autoDecide: "allow", reason: "实时响应档 · 只读请求自动放行" };
    }
    return { policy: "prompt", reason: "实时响应档 · 写/执行请求仍需逐条确认" };
  }
  if (latencyClass === "deliberative") {
    // 深度档单回合耗时长，自动放行窗口过大：全部交给人
    return { policy: "prompt", reason: "深度思考档 · 无人值守窗口过长，全部需确认" };
  }
  return { policy: "prompt", reason: "均衡档 · 保持逐条确认" };
}