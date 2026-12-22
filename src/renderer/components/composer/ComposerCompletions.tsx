import { useEffect, useMemo, useState } from "react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import { formatShortcutsInText } from "../../shortcuts";
import { collectEnabledPluginCommands, mergeSlashCommands } from "../../../shared/plugin-commands";

/** 内置 slash 命令表（常见斜杠功能项）。 */
export type SlashAction =
  | "compact" | "clear" | "export" | "export-html" | "rewind" | "dashboard" | "settings"
  | "notes" | "files" | "log" | "market" | "new" | "model" | "permission"
  | "context" | "usage" | "help" | "fork" | "ab" | "steward" | "workflow"
  | "terminal" | "morph" | "policy";

export const SLASH_COMMANDS: { name: string; desc: string; action?: SlashAction; alias?: string[] }[] = [
  // —— 上下文管理 ——
  { name: "compact", desc: "压缩上下文（将对话历史精简为执行摘要）", action: "compact" },
  { name: "context", desc: "添加文件上下文（同 📎 按钮）", action: "context" },
  { name: "usage", desc: "查看上下文用量与模型信息", action: "usage" },

  // —— 会话操作 ——
  { name: "clear", desc: "清空当前输入框与附件", action: "clear" },
  { name: "export", desc: "导出会话为 Markdown 文件", action: "export" },
  { name: "export-html", desc: "导出会话为 HTML 文件", action: "export-html", alias: ["exporthtml"] },
  { name: "rewind", desc: "回滚到之前的检查点（含变更预览）", action: "rewind" },
  { name: "new", desc: "新建会话 (⌘N)", action: "new" },
  { name: "model", desc: "切换模型", action: "model" },
  { name: "fork", desc: "复制当前会话为新会话", action: "fork" },

  // —— 权限与沙箱 ——
  { name: "permission", desc: "切换会话权限模式（默认/自动接受/只读）", action: "permission", alias: ["perm"] },

  // —— 导航与面板 ——
  { name: "dashboard", desc: "打开驾驶舱 (⌘D)", action: "dashboard" },
  { name: "settings", desc: "打开设置 (⌘,)", action: "settings" },
  { name: "notes", desc: "打开项目笔记", action: "notes" },
  { name: "files", desc: "打开文件面板 (⌘B)", action: "files" },
  { name: "log", desc: "查看内核调试日志 (⌘J)", action: "log" },
  { name: "terminal", desc: "打开内置终端（当前项目目录；⌘`）", action: "terminal" },
  { name: "market", desc: "打开工作流市场（AWF 模板）", action: "market" },

  // —— 编排与检查 ——
  { name: "workflow", desc: "打开工作流选择（与对话模式二选一）", action: "workflow" },
  { name: "ab", desc: "A/B 对照（同一提示双内核并行）", action: "ab" },
  { name: "steward", desc: "AI 健康检查（分析当前工作区状态）", action: "steward" },
  {
    name: "morph",
    desc: "提出形态武装建议（需确认，不静默应用）",
    action: "morph",
    alias: ["transform", "arm"],
  },
  {
    name: "policy",
    desc: "提出策略变更建议（权限模式等，需确认）",
    action: "policy",
  },

  // —— 帮助 ——
  { name: "help", desc: "显示所有可用命令", action: "help" },
];

export function getMergedSlashCommands(): ReturnType<typeof mergeSlashCommands> {
  const plugins = useStore.getState().plugins;
  const pluginCmds = collectEnabledPluginCommands(plugins);
  return mergeSlashCommands(SLASH_COMMANDS, pluginCmds);
}

/** Slash 命令补全弹层：内置 + 启用插件 commands。 */
export function SlashCommandComplete({
  query,
  onPick,
  onClose,
}: {
  query: string;
  onPick: (cmd: string) => void;
  onClose: () => void;
}) {
  const t = useTranslation();
  const plugins = useStore((s) => s.plugins);
  const [focusIdx, setFocusIdx] = useState(0);
  const { merged } = useMemo(() => {
    const pluginCmds = collectEnabledPluginCommands(plugins);
    return mergeSlashCommands(SLASH_COMMANDS, pluginCmds);
  }, [plugins]);
  const q = query.toLowerCase();
  const matches = useMemo(
    () =>
      merged.filter(
        (c) => c.name.startsWith(q) || c.alias?.some((a) => a.startsWith(q)),
      ),
    [merged, q],
  );

  useEffect(() => setFocusIdx(0), [query]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (matches.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusIdx((i) => (i + 1) % matches.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusIdx((i) => (i - 1 + matches.length) % matches.length);
      } else if (e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
        if (matches[focusIdx]) onPick(matches[focusIdx].name);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [matches, focusIdx, onClose, onPick]);

  if (matches.length === 0) return null;
  return (
    <div className="atfile-complete" role="listbox" aria-label={t("命令补全")}>
      {matches.map((c, i) => (
        <button
          key={`${c.kind}:${c.name}`}
          role="option"
          aria-selected={i === focusIdx}
          className={`atfile-row ${i === focusIdx ? "focused" : ""}`}
          title={c.kind === "builtin" ? formatShortcutsInText(t(c.desc)) : c.desc}
          onMouseDown={(ev) => {
            ev.preventDefault();
            onPick(c.name);
          }}
        >
          <code className="composer-kbd-key">/{c.name}</code>
          <span style={{ marginLeft: 8, color: "var(--text-2)", fontSize: 11 }}>
            {c.kind === "builtin" ? formatShortcutsInText(t(c.desc)) : c.desc}
            {c.subtitle ? ` · ${c.subtitle}` : ""}
          </span>
        </button>
      ))}
      <div className="atfile-hint">{t("↑↓ 选择 · Tab/Enter 补全 · Esc 关闭")}</div>
    </div>
  );
}

export function AtFileComplete({
  query,
  sessionId,
  onPick,
  onClose,
}: {
  query: string;
  sessionId: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const [entries, setEntries] = useState<{ name: string; type: "file" | "dir" }[] | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);

  // 查询：query 含路径时切父目录 + 过滤词
  const dir = query.includes("/") ? query.slice(0, query.lastIndexOf("/")) : "";
  const filter = query.includes("/") ? query.slice(query.lastIndexOf("/") + 1) : query;

  useEffect(() => {
    if (!bridge || !sessionId) return;
    void bridge
      .fsList({ sessionId, path: dir })
      .then(({ entries: e }) => {
        setEntries(e.filter((x) => x.name.toLowerCase().includes(filter.toLowerCase())).slice(0, 8));
      })
      .catch(() => setEntries([]));
  }, [bridge, sessionId, dir, filter]);

  useEffect(() => setFocusIdx(0), [query]);

  // Esc 关闭 / ↑↓ 导航 / Tab/Enter 选中
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (!entries || entries.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusIdx((i) => (i + 1) % entries.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusIdx((i) => (i - 1 + entries.length) % entries.length);
      } else if (e.key === "Tab" || (e.key === "Enter" && entries[focusIdx]?.type === "dir")) {
        e.preventDefault();
        const sel = entries[focusIdx];
        if (sel) onPick(dir ? `${dir}/${sel.name}` : sel.name);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [entries, focusIdx, onClose, onPick, dir]);

  if (!entries || entries.length === 0) return null;

  return (
    <div className="atfile-complete" role="listbox" aria-label={t("文件引用补全")}>
      {entries.map((e, i) => (
        <button
          key={e.name}
          role="option"
          aria-selected={i === focusIdx}
          className={`atfile-row ${i === focusIdx ? "focused" : ""}`}
          title={e.type === "dir" ? t("进入 {0}/").replace("{0}", String(e.name)) : t("引用 {0}").replace("{0}", String(e.name))}
          onMouseDown={(ev) => {
            ev.preventDefault(); // 防 textarea 失焦
            if (e.type === "dir") onPick(dir ? `${dir}/${e.name}` : e.name);
            else onPick(dir ? `${dir}/${e.name}` : e.name);
          }}
        >
          {e.type === "dir" ? "📁" : "📄"} {e.name}
        </button>
      ))}
      <div className="atfile-hint">{t("↑↓ 选择 · Tab 补全 · Esc 关闭")}</div>
    </div>
  );
}
