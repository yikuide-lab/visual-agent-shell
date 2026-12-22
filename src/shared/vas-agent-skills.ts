/**
 * VAS Agent 技能 / 功能（与「人设个性」正交）。
 * 对应侧栏 mode：chat / bind / scan / tune / agents；硬规则仍在 main/vas-agent.ts 的 mode system。
 */

export type VasAgentSkillId = "chat" | "bind" | "scan" | "tune" | "agents";

export type VasAgentSkill = {
  id: VasAgentSkillId;
  /** 展示名（中文源文案；UI 经 i18n t()） */
  name: string;
  /** 一句话能力说明 */
  description: string;
};

/** 可提供的功能 / 技能（原「绑定顾问」等功能表述迁至此）。 */
export const VAS_AGENT_SKILLS: readonly VasAgentSkill[] = [
  {
    id: "chat",
    name: "讨论咨询",
    description: "方案讨论与问题咨询；多轮记录可保留，侧栏可切换模型",
  },
  {
    id: "bind",
    name: "绑定协助",
    description: "能力×难度→模型绑定建议；可生成可写回的绑定提案",
  },
  {
    id: "scan",
    name: "项目巡检",
    description: "依据最近项目任务事实包汇报完成率、阻塞与建议下一步",
  },
  {
    id: "tune",
    name: "界面微调",
    description: "XFCE 风格界面疏密/字号/控件微调；可生成白名单写回提案",
  },
  {
    id: "agents",
    name: "子代理",
    description: "按套餐意愿与模型偏置建议专业化子代理；确认后写入本机",
  },
] as const;

export function resolveVasAgentSkill(id: string | undefined): VasAgentSkill {
  const want = (id ?? "chat").trim() as VasAgentSkillId;
  return VAS_AGENT_SKILLS.find((s) => s.id === want) ?? VAS_AGENT_SKILLS[0]!;
}

export function isVasAgentSkillId(v: unknown): v is VasAgentSkillId {
  return (
    v === "chat" || v === "bind" || v === "scan" || v === "tune" || v === "agents"
  );
}
