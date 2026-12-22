/**
 * 内核 Skills 会话注入能力矩阵。
 * 发现列表对所有内核可见；仅下列模式会在启动参数中真实注入。
 * 无官方通道的内核保持 discover-only，禁止伪造注入。
 */

export type SkillsInjectionMode =
  | "pi-skill"
  | "kimi-skills-dir"
  | "claude-plugin-dir"
  | "none";

/** 返回该内核的会话注入模式；`none` = 发现可见、不注入。 */
export function skillsInjectionMode(kernel: string): SkillsInjectionMode {
  if (kernel === "pi") return "pi-skill";
  if (kernel === "kimi") return "kimi-skills-dir";
  if (kernel === "claude") return "claude-plugin-dir";
  return "none";
}

export function kernelInjectsSkills(kernel: string): boolean {
  return skillsInjectionMode(kernel) !== "none";
}
