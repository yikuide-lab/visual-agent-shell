/**
 * 插件 commands → Composer slash 合并（无 JS 执行）。
 * action: prompt（填入/发送）| shell-ui（壳内白名单面板动作）。
 */

export type PluginCommandAction = "prompt" | "shell-ui";

/** manifest / PluginInfo 上的 command 形状（sanitize 后）。 */
export interface PluginCommand {
  title: string;
  args: string[];
  /** slash 名；缺省由 title 派生 */
  name: string;
  action: PluginCommandAction;
  /** prompt 时是否直接发送（缺省 false = 仅填入 Composer） */
  submit: boolean;
  /** 来源插件名（合并时填充） */
  pluginName?: string;
}

/** shell-ui 可映射的壳内 SlashAction 白名单（禁止任意程序名）。 */
export const PLUGIN_SHELL_UI_WHITELIST = [
  "compact",
  "clear",
  "export",
  "rewind",
  "dashboard",
  "settings",
  "notes",
  "files",
  "log",
  "market",
  "new",
  "model",
  "permission",
  "context",
  "usage",
  "help",
  "fork",
  "ab",
  "steward",
  "workflow",
  "terminal",
  "morph",
  "policy",
] as const;

export type PluginShellUiAction = (typeof PLUGIN_SHELL_UI_WHITELIST)[number];

const SHELL_UI_SET = new Set<string>(PLUGIN_SHELL_UI_WHITELIST);

export function isPluginShellUiAction(v: string): v is PluginShellUiAction {
  return SHELL_UI_SET.has(v);
}

/** 从 title 派生 slash 名；纯非 ASCII 标题回落为 cmd-<hash>。 */
export function slugifyCommandName(title: string): string | null {
  const trimmed = title.trim();
  if (!trimmed) return null;
  const s = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (s && /^[a-z0-9][a-z0-9-]*$/.test(s)) return s;
  let h = 0;
  for (let i = 0; i < trimmed.length; i++) h = (Math.imul(31, h) + trimmed.charCodeAt(i)) >>> 0;
  return `cmd-${h.toString(36).slice(0, 8)}`;
}

export function parseCommandName(raw: unknown, title: string): string | null {
  if (typeof raw === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(raw)) return raw;
  return slugifyCommandName(title);
}

export function parseCommandAction(raw: unknown): PluginCommandAction {
  return raw === "shell-ui" ? "shell-ui" : "prompt";
}

/** shell-ui 目标取自 args[0]；非法则 null（整条 command 应丢弃）。 */
export function resolveShellUiTarget(args: string[]): PluginShellUiAction | null {
  const t = args[0]?.trim();
  if (!t || !isPluginShellUiAction(t)) return null;
  return t;
}

export interface BuiltinSlashName {
  name: string;
  desc: string;
  action?: string;
  alias?: string[];
}

export interface MergedSlashCommand {
  name: string;
  desc: string;
  /** builtin 有 action；plugin prompt/shell-ui 另存 */
  kind: "builtin" | "plugin";
  builtinAction?: string;
  plugin?: PluginCommand;
  /** 补全副标题（含来源 / 冲突提示） */
  subtitle?: string;
  alias?: string[];
}

/**
 * 合并：内置优先；插件同名（含内置 alias）丢弃。
 * 返回可展示的补全项（被丢弃的不进入列表；调用方可另取 skipped）。
 */
export function mergeSlashCommands(
  builtins: BuiltinSlashName[],
  pluginCmds: PluginCommand[],
): { merged: MergedSlashCommand[]; skipped: { name: string; pluginName: string; reason: string }[] } {
  const taken = new Set<string>();
  for (const b of builtins) {
    taken.add(b.name);
    for (const a of b.alias ?? []) taken.add(a);
  }
  const merged: MergedSlashCommand[] = builtins.map((b) => ({
    name: b.name,
    desc: b.desc,
    kind: "builtin" as const,
    builtinAction: b.action,
    alias: b.alias,
  }));
  const skipped: { name: string; pluginName: string; reason: string }[] = [];
  for (const c of pluginCmds) {
    if (taken.has(c.name)) {
      skipped.push({
        name: c.name,
        pluginName: c.pluginName ?? "?",
        reason: "conflicts with builtin",
      });
      continue;
    }
    if (c.action === "shell-ui" && !resolveShellUiTarget(c.args)) {
      skipped.push({
        name: c.name,
        pluginName: c.pluginName ?? "?",
        reason: "invalid shell-ui target",
      });
      continue;
    }
    taken.add(c.name);
    merged.push({
      name: c.name,
      desc: c.title,
      kind: "plugin",
      plugin: c,
      subtitle: c.pluginName ? `plugin:${c.pluginName}` : "plugin",
    });
  }
  return { merged, skipped };
}

/** 从已启用插件收集 commands（调用方传入 PluginInfo 切片）。 */
export function collectEnabledPluginCommands(
  plugins: { name: string; enabled: boolean; commands: PluginCommand[] }[],
): PluginCommand[] {
  const out: PluginCommand[] = [];
  for (const p of plugins) {
    if (!p.enabled) continue;
    for (const c of p.commands) {
      out.push({ ...c, pluginName: p.name });
    }
  }
  return out;
}
