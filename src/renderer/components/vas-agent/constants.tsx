import {
  Bot,
  Link2,
  MessageSquare,
  Radar,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from "lucide-react";
import { type DomainBindProposal } from "../../../shared/domain-bind-suggest";
import {
  normalizeCapabilityBindings,
  type WorkflowCapabilityBinding,
} from "../../../shared/workflow-settings";
import { personalityDisplayIcon } from "../../../shared/vas-agent-personality";
import type { VasAgentSkillId } from "../../../shared/vas-agent-skills";

export const HISTORY_COLLAPSE_KEEP = 4;
/** 与 Resizable / SettingsModal 一致：localStorage 持久化卷起偏好 */
export const HISTORY_COLLAPSE_KEY = "vas.agent.historyCollapsed";
/** 各技能预设问题轮换起点（轻量持久化） */
export const PRESET_ROTATION_KEY = "vas.agent.presetRotation";
/** 空态同时展示的预设条数 */
export const PRESET_VISIBLE = 3;

export function readHistoryCollapsed(): boolean {
  if (typeof localStorage === "undefined") return true;
  try {
    const raw = localStorage.getItem(HISTORY_COLLAPSE_KEY);
    if (raw === null) return true;
    return raw === "1";
  } catch {
    return true;
  }
}

export function writeHistoryCollapsed(collapsed: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(HISTORY_COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    /* localStorage 不可用时忽略 */
  }
}

export type PresetRotationMap = Partial<Record<VasAgentSkillId, number>>;

export function readPresetRotation(): PresetRotationMap {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(PRESET_ROTATION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PresetRotationMap;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writePresetRotation(map: PresetRotationMap): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PRESET_ROTATION_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

/** 各技能预设问题池（中文源键；经 t() 本地化）。展示时按轮换索引取 PRESET_VISIBLE 条。 */
export const PRESET_POOLS: Record<VasAgentSkillId, readonly string[]> = {
  chat: [
    "帮我梳理这个方案的目标和约束",
    "这个问题可以从哪几个角度拆开？",
    "对比两种做法的利弊并给建议",
    "根据套餐意愿创建文案、开发、调研子代理",
    "VAS Agent 能做什么？",
    "如何配置能力与模型绑定？",
    "总结当前项目状态并指出风险",
    "帮我起草一封给团队的进展说明",
  ],
  bind: [
    "根据套餐意愿建议绑定",
    "有哪些能力还没绑定模型？",
    "请为 coding@hard 推荐模型并给出 JSON 提案",
    "按延迟档优化现有绑定",
    "哪些绑定可以换成更便宜的模型？",
    "为 reasoning@hard 推荐模型并给出 JSON 提案",
  ],
  scan: [
    "检查全部最近项目的完成情况与待办",
    "哪些项目有未关闭的 P1？",
    "汇总完成率并给出下一步建议",
    "列出最近一周有进度的项目",
    "找出卡住超过三天的任务",
    "按完成率排序最近项目",
  ],
  tune: [
    "把全局字号调大一点，状态栏紧凑些",
    "侧栏字号略小，输入区更疏朗",
    "恢复接近默认的界面微调",
    "顶栏更紧凑，对话区字号加大",
    "降低侧栏不透明度并略增圆角",
    "按钮高度略增，圆角更柔和",
  ],
  agents: [
    "根据套餐意愿创建文案、开发、调研子代理",
    "为写作类任务设计一个子代理并推荐模型",
    "列出已有子代理并建议补强",
    "创建一个翻译审校子代理",
    "为调研任务推荐子代理与模型",
    "合并重复的子代理职责",
  ],
};

export function pickRotatedPresets(pool: readonly string[], start: number, count: number): string[] {
  if (pool.length === 0) return [];
  const n = Math.min(count, pool.length);
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(pool[(start + i) % pool.length]!);
  }
  return out;
}

export function wantsSubAgentContext(text: string): boolean {
  return /子代理|创建.*(文案|开发|调研|翻译|审校)|修改|更新|编辑|spawn\s*sub|sub-?agent/i.test(
    text,
  );
}

export type SubAgentEditDraft = {
  id?: string;
  name: string;
  rolePrompt: string;
  description: string;
  role: string;
  icon: string;
  preferredModel: string;
  tags: string;
  /** AWF domain id；空串 = 未分类 */
  domain: string;
};

export type PersonalityEditDraft = {
  id?: string;
  name: string;
  systemPrompt: string;
  description: string;
  icon: string;
};

export type Mode = VasAgentSkillId;

export type ChatMsg = { role: "user" | "assistant" | "system"; content: string };

export const SKILL_ICONS: Record<VasAgentSkillId, LucideIcon> = {
  chat: MessageSquare,
  bind: Link2,
  scan: Radar,
  tune: SlidersHorizontal,
  agents: Users,
};

export const LABEL_ICON = 12;
export const TAB_ICON = 13;
export const ACTION_ICON = 14;

export function VasAgentPersonalityGlyph({
  icon,
  size,
}: {
  icon?: string;
  size: number;
}) {
  const emoji = personalityDisplayIcon({ icon });
  if (emoji) {
    return (
      <span
        className="vas-agent-personality-emoji"
        style={{ fontSize: size }}
        aria-hidden
        data-testid="vas-agent-personality-glyph"
      >
        {emoji}
      </span>
    );
  }
  return <Bot size={size} aria-hidden data-testid="vas-agent-personality-glyph" />;
}

export function proposalFromJson(raw: Record<string, unknown> | null): DomainBindProposal | null {
  if (!raw || !Array.isArray(raw.bindings)) return null;
  const bindings = normalizeCapabilityBindings(
    raw.bindings as WorkflowCapabilityBinding[],
  );
  if (bindings.length === 0) return null;
  const domainId =
    typeof raw.domainId === "string" && raw.domainId.trim() ? raw.domainId.trim() : "general";
  return {
    domainId,
    bindings,
    rationale: typeof raw.rationale === "object" && raw.rationale && !Array.isArray(raw.rationale)
      ? (raw.rationale as Record<string, string>)
      : {},
    suggestionMode: true,
    layer: raw.layer === "L1" ? "L1" : "L0",
  };
}
