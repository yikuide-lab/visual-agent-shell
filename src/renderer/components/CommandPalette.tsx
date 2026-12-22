import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import type { KernelId } from "../../shared/protocol";
import {
  Bot,
  CircleHelp,
  Cpu,
  File,
  Folder,
  Gauge,
  Globe,
  Info,
  Layers,
  Monitor,
  Palette,
  PenLine,
  Puzzle,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Store,
  Wallet,
  Wrench,
  Zap,
  type LucideIcon,
  SquareTerminal,
} from "lucide-react";
import { useTranslation } from "../i18n";
import { effectiveShortcut, formatShortcut, loadCustomShortcuts } from "../shortcuts";
import { kernelDisplayName } from "../../shared/kernels";
import { ASP_CHAT_UI_ENABLED } from "../../shared/shell-morph";

/**
 * 全局命令面板（⌘P / ⌘K）：搜索 Agents / Files / Actions / Settings。
 * 纯前端搜索——数据全部在 store 或静态注册表中，无 IPC 延迟。
 */

type Category = "recent" | "agent" | "file" | "action" | "settings";

interface CommandItem {
  category: Category;
  label: string;
  detail?: string;
  icon: LucideIcon;
  /** 执行动作 */
  run: () => void;
}

const CATEGORY_LABEL: Record<Category, string> = {
  recent: "最近使用",
  agent: "Agents",
  file: "Files",
  action: "Actions",
  settings: "Settings",
};

const CATEGORY_ORDER: Category[] = ["recent", "action", "agent", "file", "settings"];
const RECENT_KEY = "vas.paletteRecent";
const RECENT_MAX = 5;

function readRecentLabels(): string[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(RECENT_KEY) : null;
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string").slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

function recordRecentLabel(label: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    const prev = readRecentLabels().filter((x) => x !== label);
    localStorage.setItem(RECENT_KEY, JSON.stringify([label, ...prev].slice(0, RECENT_MAX)));
  } catch {
    /* ignore */
  }
}

export function CommandPalette({ onClose, onOpenHelp }: { onClose: () => void; onOpenHelp: () => void }) {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const sessions = useStore((s) => s.sessions);
  const sessionOrder = useStore((s) => s.sessionOrder);
  const settings = useStore((s) => s.settings);
  const setActive = useStore((s) => s.setActive);
  const createSession = useStore((s) => s.createSession);
  const pickFolder = useStore((s) => s.pickFolder);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const toggleDashboard = useStore((s) => s.toggleDashboard);
  const openKernelHub = useStore((s) => s.openKernelHub);
  const toggleFilePanel = useStore((s) => s.toggleFilePanel);
  const toggleSessionPanel = useStore((s) => s.toggleSessionPanel);
  const toggleNotes = useStore((s) => s.toggleNotes);
  const toggleMarket = useStore((s) => s.toggleMarket);
  const toggleWorkflow = useStore((s) => s.toggleWorkflow);
  const openWorkflowDesigner = useStore((s) => s.openWorkflowDesigner);
  const toggleRawLog = useStore((s) => s.toggleRawLog);
  const compactContext = useStore((s) => s.compactContext);
  const runStewardScan = useStore((s) => s.runStewardScan);
  const toggleTerminal = useStore((s) => s.toggleTerminal);
  const openExternalTerminal = useStore((s) => s.openExternalTerminal);

  const [query, setQuery] = useState("");
  const [focusIdx, setFocusIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const items = useMemo((): CommandItem[] => {
    const out: CommandItem[] = [];

    // —— Actions ——
    const newSession = (kernel: KernelId): (() => void) => () => {
      const cwd = settings?.recentProjects[0]?.path;
      if (cwd) void createSession({ kernel, cwd });
      else void pickFolder().then((dir) => { if (dir) void createSession({ kernel, cwd: dir }); });
    };
    const shortcutOverrides = loadCustomShortcuts();
    const sc = (id: Parameters<typeof effectiveShortcut>[0]) =>
      formatShortcut(effectiveShortcut(id, shortcutOverrides));
    out.push(
      { category: "action", label: t("新建会话"), detail: sc("newSession"), icon: Plus_Icon, run: () => useStore.getState().newSessionQuick() },
      { category: "action", label: t("打开驾驶舱"), detail: sc("toggleDashboard"), icon: Gauge, run: () => { toggleDashboard(); onClose(); } },
      { category: "action", label: t("打开内核中心"), detail: t("统一管理已安装内核与默认设置"), icon: Cpu, run: () => { openKernelHub("overview"); onClose(); } },
      { category: "action", label: t("打开设置"), detail: sc("toggleSettings"), icon: Settings, run: () => { toggleSettings(); onClose(); } },
      { category: "action", label: t("打开使用帮助"), detail: t("欢迎页与命令面板"), icon: CircleHelp, run: () => { onOpenHelp(); onClose(); } },
      { category: "action", label: t("打开文件面板"), detail: sc("toggleFilePanel"), icon: File, run: () => { toggleFilePanel(); onClose(); } },
      { category: "action", label: t("打开会话能力面板"), detail: `Context / MCP / Skills · ${sc("toggleSessionPanel")}`, icon: Gauge, run: () => { toggleSessionPanel(); onClose(); } },
      { category: "action", label: t("打开内置终端"), detail: sc("toggleTerminal"), icon: SquareTerminal, run: () => { toggleTerminal(); onClose(); } },
      { category: "action", label: t("在外部终端打开工作目录"), icon: SquareTerminal, run: () => { openExternalTerminal(); onClose(); } },
      { category: "action", label: t("打开项目笔记"), icon: File, run: () => { toggleNotes(); onClose(); } },
      { category: "action", label: t("打开 AWF 市场"), detail: `${t("工作流")} · ${t("市场")}`, icon: Store, run: () => { toggleMarket(); onClose(); } },
      { category: "action", label: t("打开工作流"), detail: `${t("项目库")} / ${t("市场")} / ${t("节点配置")} / ${t("协作")}`, icon: Globe, run: () => { toggleWorkflow(); onClose(); } },
      { category: "action", label: t("打开工作流设计器"), detail: t("工作室设计页"), icon: PenLine, run: () => { openWorkflowDesigner(); onClose(); } },
      { category: "action", label: t("武装为设计器"), icon: PenLine, run: () => {
        const id = useStore.getState().activeSessionId;
        if (id) void useStore.getState().armSessionModule(id, "designer");
        onClose();
      } },
      { category: "action", label: t("武装为执行器"), icon: Zap, run: () => {
        const id = useStore.getState().activeSessionId;
        if (id) void useStore.getState().armSessionModule(id, "executor");
        onClose();
      } },
      { category: "action", label: t("打开工作流项目库"), icon: Cpu, run: () => {
        const id = useStore.getState().activeSessionId;
        if (id) void useStore.getState().armSessionModule(id, "library");
        onClose();
      } },
      { category: "action", label: t("武装为社区"), icon: Store, run: () => {
        const id = useStore.getState().activeSessionId;
        if (id) void useStore.getState().armSessionModule(id, "community");
        onClose();
      } },
      ...(ASP_CHAT_UI_ENABLED
        ? [
            {
              category: "action" as const,
              label: t("武装为 ASP 对话"),
              icon: Globe,
              run: () => {
                const id = useStore.getState().activeSessionId;
                if (id) void useStore.getState().armSessionModule(id, "aspChat");
                onClose();
              },
            },
          ]
        : []),
      { category: "action", label: t("还原为聊天 Agent"), icon: Bot, run: () => {
        const id = useStore.getState().activeSessionId;
        if (id) useStore.getState().reduceSessionMorph(id, "chat");
        onClose();
      } },
      { category: "action", label: t("建议武装设计器（需确认）"), icon: Sparkles, run: () => {
        const id = useStore.getState().activeSessionId;
        if (id) {
          useStore.getState().proposeMorphPatch(id, { modules: ["chat", "designer"], focus: "designer" }, t("命令面板建议武装设计器"));
        }
        onClose();
      } },
      { category: "action", label: t("建议只读权限（需确认）"), icon: Sparkles, run: () => {
        const id = useStore.getState().activeSessionId;
        if (id) {
          useStore.getState().proposePolicyPatch(id, { permissionMode: "readonly" }, t("命令面板建议切换只读权限"));
        }
        onClose();
      } },
      { category: "action", label: t("查看内核日志"), detail: sc("toggleRawLog"), icon: Wrench, run: () => { toggleRawLog(); onClose(); } },
      {
        category: "action",
        label: t("检查更新"),
        detail: useStore.getState().appVersion ? `v${useStore.getState().appVersion}` : undefined,
        icon: RefreshCw,
        run: () => {
          useStore.getState().openSettingsSection("about");
          void useStore.getState().checkForUpdates({ silent: false });
          onClose();
        },
      },
      ...(settings?.ui.stewardScan === true
        ? [{ category: "action" as const, label: t("AI 健康检查"), icon: Sparkles, run: () => { void runStewardScan(); onClose(); } }]
        : []),
      { category: "action", label: t("压缩上下文"), icon: Zap, run: () => { void compactContext(); onClose(); } },
      { category: "action", label: t("选择项目目录（命令）"), icon: Folder, run: () => { void pickFolder(); onClose(); } },
    );

    // —— Agents（活跃会话）——
    for (const id of sessionOrder) {
      const s = sessions[id];
      if (!s || s.closed) continue;
      out.push({
        category: "agent",
        label: s.meta.title,
        detail: `${t(kernelDisplayName(s.meta.kernel, kernels))} · ${s.items.filter((it) => it.kind === "user").length} ${t("回合")}`,
        icon: Bot,
        run: () => { setActive(id); onClose(); },
      });
    }

    // —— Agents（可新建的内核）——
    for (const k of kernels) {
      if (!k.available) continue;
      out.push({
        category: "agent",
        label: t("新建 {kernel} 会话").replace("{kernel}", t(k.label)),
        detail: k.protocol,
        icon: Cpu,
        run: () => { newSession(k.kernel as KernelId)(); onClose(); },
      });
    }

    // —— Files（最近项目目录）——
    for (const p of settings?.recentProjects ?? []) {
      out.push({
        category: "file",
        label: p.displayName ?? p.path.split("/").pop() ?? p.path,
        detail: p.path,
        icon: Folder,
        run: () => {
          useStore.getState().updateSettings({
            recentProjects: [p, ...(settings?.recentProjects ?? []).filter((x) => x.path !== p.path)],
          });
          onClose();
        },
      });
    }

    // —— Settings ——
    const settingSections: { id: string; label: string; icon: LucideIcon }[] = [
      { id: "centers", label: t("中心"), icon: Layers },
      { id: "general", label: t("界面"), icon: Monitor },
      { id: "appearance", label: t("外观"), icon: Palette },
      { id: "features", label: t("模块"), icon: Puzzle },
      { id: "kernels", label: t("内核（命令面板）"), icon: Cpu },
      { id: "security", label: t("安全与数据"), icon: ShieldCheck },
      { id: "about", label: t("关于"), icon: Info },
      { id: "providers", label: t("模型与套餐"), icon: Wallet },
      { id: "mcp", label: "MCP", icon: Server },
      { id: "skills", label: "Skills", icon: Sparkles },
      { id: "plugins", label: t("插件"), icon: Puzzle },
    ];
    for (const sec of settingSections) {
      out.push({
        category: "settings",
        label: `${t("设置")} · ${t(sec.label)}`,
        icon: sec.icon,
        run: () => {
          useStore.setState({
            settingsOpen: true,
            workflowOpen: false,
            dashboardOpen: false,
            kernelHubOpen: false,
            marketOpen: false,
          });
          setTimeout(() => document.querySelector<HTMLElement>(`.settings-nav-item[data-section="${sec.id}"]`)?.click(), 0);
          onClose();
        },
      });
    }

    // 过滤
    const q = query.toLowerCase().trim();
    const withRecents = out.map((it) => ({
      ...it,
      run: () => {
        recordRecentLabel(it.label);
        it.run();
      },
    }));
    if (!q) {
      const recentLabels = readRecentLabels();
      const recentItems: CommandItem[] = [];
      for (const lbl of recentLabels) {
        const match = withRecents.find((it) => it.label === lbl);
        if (match) recentItems.push({ ...match, category: "recent" });
      }
      return [...recentItems, ...withRecents];
    }
    return withRecents.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.detail ?? "").toLowerCase().includes(q) ||
        CATEGORY_LABEL[item.category].toLowerCase().includes(q),
    );
  }, [query, kernels, sessions, sessionOrder, settings, setActive, createSession, pickFolder, toggleSettings, toggleDashboard, openKernelHub, toggleFilePanel, toggleSessionPanel, toggleNotes, toggleMarket, toggleWorkflow, openWorkflowDesigner, toggleRawLog, compactContext, runStewardScan, toggleTerminal, openExternalTerminal, onClose, onOpenHelp, t]);

  // 按 category 分组排序
  const grouped = useMemo(() => {
    return [...items].sort(
      (a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category),
    );
  }, [items]);

  useEffect(() => setFocusIdx(0), [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); setFocusIdx((i) => Math.min(i + 1, grouped.length - 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setFocusIdx((i) => Math.max(i - 1, 0)); }
      if (e.key === "Enter") {
        e.preventDefault();
        const item = grouped[focusIdx];
        if (item) { item.run(); }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [grouped, focusIdx, onClose]);

  const rendered = useMemo(() => {
    const result: { category: Category; items: CommandItem[] }[] = [];
    for (const cat of CATEGORY_ORDER) {
      const catItems = grouped.filter((g) => g.category === cat);
      if (catItems.length > 0) result.push({ category: cat, items: catItems });
    }
    return result;
  }, [grouped]);

  let flatIndex = -1;

  return (
    <div className="cmd-palette-mask" onClick={onClose}>
      <div className="cmd-palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="cmd-palette-input"
          placeholder={t("搜索 Agents / Files / Actions / Settings…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="cmd-palette-list">
          {grouped.length === 0 && <div className="cmd-palette-empty">{t("无匹配结果")}</div>}
          {rendered.map(({ category, items: catItems }) => (
            <div key={category}>
              <div className="cmd-palette-category">{t(CATEGORY_LABEL[category])}</div>
              {catItems.map((item) => {
                flatIndex++;
                const Icon = item.icon;
                return (
                  <button
                    key={`${category}-${item.label}`}
                    className={`cmd-palette-item ${flatIndex === focusIdx ? "focused" : ""}`}
                    onMouseEnter={() => setFocusIdx(flatIndex)}
                    onClick={() => item.run()}
                  >
                    <Icon size={14} className="cmd-palette-icon" />
                    <span className="cmd-palette-label">{item.label}</span>
                    {item.detail && <span className="cmd-palette-detail">{item.detail}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cmd-palette-footer">{t("↑↓ 导航 · Enter 执行 · Esc 关闭")}</div>
      </div>
    </div>
  );
}

// 避免顶层 import Plus 与 lucide Plus 冲突
import { Plus as Plus_Icon } from "lucide-react";
