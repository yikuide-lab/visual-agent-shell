import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Archive,
  BookMarked,
  BookOpen,
  Bot,
  Box,
  Brain,
  ClipboardList,
  Cpu,
  Database,
  ExternalLink,
  FileLock2,
  Gift,
  Globe,
  HardDrive,
  History,
  Info,
  KeyRound,
  Layers,
  Link2,
  ListChecks,
  Lock,
  Monitor,
  MoveHorizontal,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  Radar,
  RotateCcw,
  ScrollText,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Timer,
  Trash2,
  UnfoldVertical,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import { kernelVisual } from "./KernelChips";
import { KernelSelect } from "./KernelSelect";
import { useStore } from "../store";
import { useLocale, useTranslation } from "../i18n";
import { LanguageSelect } from "./LanguageSelect";
import { ALLOWED_PROGRAMS } from "../../shared/protocol";
import { KERNEL_DESCRIPTORS, kernelInstalledForToggle, type KernelArgPreset } from "../../shared/kernels";
import { useDisableUninstalledKernels } from "../hooks/useDisableUninstalledKernels";
import { useDebouncedValue } from "../hooks/useDebounce";
import { ThemeSection, UiTuneSection } from "./ThemePanel";
import { AboutUpdateSection } from "./AboutUpdateSection";
import { ShortcutCenter } from "./ShortcutCenter";
import { requestConfirm } from "./ui/ConfirmHost";
import { HooksSettingsSection } from "./HooksSettingsSection";
import {
  matchingLabelsInSection,
  matchingSections,
  type SettingsSectionId,
} from "../settings-search";
import { SettingsSearchCtx, SettingRow, type ProvidersLeaveGate } from "./settings/shared";
import { SurfaceRegionControl } from "./SurfaceRegionControl";
import { ProviderRegistry } from "./settings/ProviderRegistrySection";
import {
  EmbeddingSettingsRow,
  VasAgentModelSelect,
  WorkspaceSettingsSection,
} from "./settings/WorkspaceSettingsSection";
import { CustomKernelsSection } from "./settings/CustomKernelsSection";
import { ControlPlaneSettingsSection } from "./settings/ControlPlaneSettingsSection";
import { McpSection } from "./settings/McpSection";
import { PluginsSection } from "./settings/PluginsSection";
import { SkillsSection } from "./settings/SkillsSection";

type Section = SettingsSectionId;

interface NavItem {
  id: Section;
  label: string;
  icon: LucideIcon;
  desc: string;
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "常规",
    items: [
      { id: "general", label: "界面", icon: Monitor, desc: "语言与对话展示行为偏好，修改即时生效。" },
      { id: "appearance", label: "外观", icon: Palette, desc: "主题、图标风格、界面微调与对话列宽度。" },
      {
        id: "features",
        label: "模块",
        icon: Puzzle,
        desc: "驾驶舱、模型功能开关、日用量上限与生命周期 Hooks。",
      },
      { id: "about", label: "关于", icon: Info, desc: "应用版本与更新通道（经 AWF 平台发布）。" },
    ],
  },
  {
    group: "能力",
    items: [
      { id: "providers", label: "模型与套餐", icon: Wallet, desc: "GLM / Kimi / DeepSeek / MiMo / Magpie 等套餐接入：API Key 本地保存，自动注入四协议内核（Claude Code / Codex / Gemini CLI / Qwen Code）。" },
      { id: "kernels", label: "内核", icon: Cpu, desc: "附加启动参数与自定义 ACP 内核。程序名仅限白名单字面量，不能替换任意可执行路径。" },
      { id: "workspace", label: "工作区", icon: HardDrive, desc: "会话工作区后端、存储上限与自动清理（归档、检查点、审计日志）。" },
      { id: "security", label: "安全与数据", icon: ShieldCheck, desc: "本地优先：数据驻留位置、沙箱边界与权限审计日志。" },
      { id: "mcp", label: "MCP", icon: Server, desc: "连接外部工具服务器：导入、连通性探测，并注入到各内核配置。" },
      { id: "skills", label: "Skills", icon: Sparkles, desc: "发现与启停技能包；注入 pi（--skill）、kimi（--skills-dir）与 claude（--plugin-dir）。" },
      { id: "plugins", label: "插件", icon: Puzzle, desc: "含 vca-plugin.json 的静态资源包，聚合 MCP 与 Skills，不执行 JS。" },
      {
        id: "controlplane",
        label: "能力形态",
        icon: Radar,
        desc: "启停 API / MCP / Agent 能力形态，查看 token、端口与运行状态。",
      },
    ],
  },
];

const LEGACY_CENTERS_ITEM: NavItem = {
  id: "centers",
  label: "中心",
  icon: Layers,
  desc: "打开工作流中心与内核中心（应用主界面入口，非展示偏好）。",
};

const SECTION_KEY = "vca-settings-section";
const NAV_COLLAPSED_KEY = "vas.settingsNavCollapsed";

function readLocalFlag(key: string): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeLocalFlag(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    // localStorage 不可用时忽略
  }
}

function allItems(): NavItem[] {
  return [...NAV.flatMap((g) => g.items), LEGACY_CENTERS_ITEM];
}

export function SettingsModal() {
  const t = useTranslation();
  const locale = useLocale();
  const open = useStore((s) => s.settingsOpen);
  const toggle = useStore((s) => s.toggleSettings);
  const requestedSection = useStore((s) => s.settingsRequestedSection);
  const clearRequestedSection = useStore((s) => s.clearSettingsRequestedSection);
  const openSettingsWorkflowCenter = useStore((s) => s.openSettingsWorkflowCenter);
  const openSettingsKernelCenter = useStore((s) => s.openSettingsKernelCenter);
  const settings = useStore((s) => s.settings);
  const kernels = useStore((s) => s.kernels);
  const updateCheck = useStore((s) => s.updateCheck);
  const updateSeenVersion = useStore((s) => s.updateSeenVersion);
  const showAboutUpdateDot = Boolean(
    updateCheck &&
      (updateCheck.status === "available" || updateCheck.status === "forced") &&
      updateCheck.latest &&
      (updateCheck.status === "forced" || updateSeenVersion !== updateCheck.latest.version),
  );
  const updateSettings = useStore((s) => s.updateSettings);
  const openUrl = useStore((s) => s.openUrl);
  const [section, setSection] = useState<Section>(() => {
    if (typeof localStorage === "undefined") return "general";
    const v = localStorage.getItem(SECTION_KEY);
    if (!v || v === "centers") return "general";
    return allItems().some((i) => i.id === (v as Section)) ? (v as Section) : "general";
  });
  useDisableUninstalledKernels(open && section === "kernels");
  const [navCollapsed, setNavCollapsed] = useState(() => readLocalFlag(NAV_COLLAPSED_KEY));
  const [searchDraft, setSearchDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const firstMatchNavRef = useRef<HTMLButtonElement | null>(null);
  const providersLeaveGateRef = useRef<ProvidersLeaveGate | null>(null);
  const [providersLeavePending, setProvidersLeavePending] = useState<
    null | { type: "section"; id: Section } | { type: "close" }
  >(null);
  const [providersLeaveBusy, setProvidersLeaveBusy] = useState(false);
  const [kernelArgs, setKernelArgs] = useState<Record<string, string>>({});
  /** 常用参数模板：把预设 argv 追加进该内核附加参数（去重），草稿与设置同步更新 */
  const applyArgPreset = (kernel: string, preset: KernelArgPreset): void => {
    if (!settings) return;
    let current: string[] = settings.kernels[kernel]?.args ?? [];
    const draft = kernelArgs[kernel];
    if (draft !== undefined) {
      try {
        const v: unknown = JSON.parse(draft);
        if (Array.isArray(v) && v.every((x) => typeof x === "string")) current = v as string[];
      } catch { /* 草稿无效则回落到已保存值 */ }
    }
    const next = [...current];
    for (const a of preset.args) if (!next.includes(a)) next.push(a);
    setKernelArgs({ ...kernelArgs, [kernel]: JSON.stringify(next) });
    setArgsError({ ...argsError, [kernel]: "" });
    void updateSettings({
      kernels: { ...settings.kernels, [kernel]: { ...settings.kernels[kernel], args: next } },
    });
  };
  const [argsError, setArgsError] = useState<Record<string, string>>({});

  const refreshMcpSources = useStore((s) => s.refreshMcpSources);
  const refreshSkills = useStore((s) => s.refreshSkills);
  const refreshPlugins = useStore((s) => s.refreshPlugins);
  const refreshAudit = useStore((s) => s.refreshAudit);
  const auditEntries = useStore((s) => s.auditEntries);
  useEffect(() => {
    if (!open) return;
    if (section === "mcp" && useStore.getState().mcpSources === null) void refreshMcpSources();
    if (section === "skills" && useStore.getState().skillItems.length === 0) void refreshSkills();
    if (section === "plugins" && useStore.getState().plugins.length === 0) void refreshPlugins();
    if (section === "security") void refreshAudit();
  }, [open, section, refreshMcpSources, refreshSkills, refreshPlugins, refreshAudit]);


  const applySection = useCallback((id: Section): void => {
    setSection(id);
    try {
      localStorage.setItem(SECTION_KEY, id);
    } catch {
      // localStorage 不可用时忽略（不记忆即可）
    }
  }, []);

  useEffect(() => {
    if (!open || !requestedSection) return;
    if (allItems().some((i) => i.id === (requestedSection as Section))) {
      applySection(requestedSection as Section);
    }
    clearRequestedSection?.();
  }, [open, requestedSection, applySection, clearRequestedSection]);

  const requestClose = useCallback((): void => {
    if (section === "providers" && providersLeaveGateRef.current?.isDirty()) {
      setProvidersLeavePending({ type: "close" });
      return;
    }
    toggle();
  }, [section, toggle]);

  const requestSection = useCallback(
    (id: Section): void => {
      if (id === section) return;
      if (section === "providers" && providersLeaveGateRef.current?.isDirty()) {
        setProvidersLeavePending({ type: "section", id });
        return;
      }
      applySection(id);
    },
    [section, applySection],
  );

  const resolveProvidersLeave = useCallback(
    (action: "save" | "discard" | "cancel"): void => {
      if (!providersLeavePending) return;
      if (action === "cancel") {
        setProvidersLeavePending(null);
        return;
      }
      const gate = providersLeaveGateRef.current;
      if (action === "discard") {
        gate?.discard();
        const next = providersLeavePending;
        setProvidersLeavePending(null);
        if (next.type === "close") toggle();
        else applySection(next.id);
        return;
      }
      setProvidersLeaveBusy(true);
      try {
        const ok = gate?.save() !== false;
        if (!ok) return;
        const next = providersLeavePending;
        setProvidersLeavePending(null);
        if (next.type === "close") toggle();
        else applySection(next.id);
      } finally {
        setProvidersLeaveBusy(false);
      }
    },
    [providersLeavePending, toggle, applySection],
  );

  // Esc：搜索有内容时先清空；离开确认开着则取消；否则关闭设置
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (providersLeavePending) {
        e.preventDefault();
        setProvidersLeavePending(null);
        return;
      }
      if (searchDraft.trim() || searchQuery.trim()) {
        e.preventDefault();
        setSearchDraft("");
        setSearchQuery("");
        return;
      }
      requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, requestClose, searchDraft, searchQuery, providersLeavePending]);

  // 轻量防抖（dogfooding useDebouncedValue）
  const debouncedSearch = useDebouncedValue(searchDraft, 140);
  useEffect(() => {
    setSearchQuery(debouncedSearch.trim());
  }, [debouncedSearch]);

  // 关闭设置时清空搜索，避免下次打开残留过滤
  useEffect(() => {
    if (!open) {
      setSearchDraft("");
      setSearchQuery("");
    }
  }, [open]);

  const matchedSectionIds = useMemo(
    () => matchingSections(searchQuery, undefined, t),
    [searchQuery, t],
  );

  const matchedLabels = useMemo(
    () => matchingLabelsInSection(searchQuery, section, undefined, t),
    [searchQuery, section, t],
  );

  const filteredNav = useMemo(() => {
    if (!searchQuery) return NAV;
    const allow = new Set(matchedSectionIds);
    return NAV.map((g) => ({
      ...g,
      items: g.items.filter((item) => allow.has(item.id)),
    })).filter((g) => g.items.length > 0);
  }, [searchQuery, matchedSectionIds]);

  // 有查询且当前 section 不在结果中时，跳到首个匹配（经离开闸门）
  useEffect(() => {
    if (!searchQuery || matchedSectionIds.length === 0) return;
    if (!matchedSectionIds.includes(section)) {
      requestSection(matchedSectionIds[0]!);
    }
  }, [searchQuery, matchedSectionIds, section, requestSection]);

  // 高亮首个匹配导航项并滚入视野
  useEffect(() => {
    if (!searchQuery || !firstMatchNavRef.current) return;
    firstMatchNavRef.current.scrollIntoView({ block: "nearest" });
  }, [searchQuery, matchedSectionIds]);

  const select = (id: Section): void => {
    requestSection(id);
  };

  const clearSearch = useCallback(() => {
    setSearchDraft("");
    setSearchQuery("");
    searchInputRef.current?.focus();
  }, []);

  const toggleNavCollapsed = useCallback(() => {
    setNavCollapsed((prev) => {
      const next = !prev;
      writeLocalFlag(NAV_COLLAPSED_KEY, next);
      return next;
    });
  }, []);

  if (!open || !settings) return null;

  const current = allItems().find((i) => i.id === section) ?? allItems()[0];
  const searchActive = searchQuery.length > 0;
  let assignedFirstMatch = false;

  return (
    <div className="modal settings-modal" data-testid="settings-modal">
      <SettingsSearchCtx.Provider value={{ query: searchQuery, matchedLabels }}>
        <div className={`settings-shell${navCollapsed ? " nav-collapsed" : ""}`}>
          <aside
            className="settings-nav"
            aria-label={t("设置分类")}
            data-testid="settings-nav"
            data-collapsed={navCollapsed ? "1" : "0"}
          >
            <div className="settings-nav-toolbar">
              <button
                type="button"
                className="btn btn-ghost btn-icon settings-nav-toggle"
                data-testid="settings-nav-toggle"
                title={navCollapsed ? t("展开设置导航") : t("收起设置导航")}
                aria-label={navCollapsed ? t("展开设置导航") : t("收起设置导航")}
                aria-expanded={!navCollapsed}
                onClick={toggleNavCollapsed}
              >
                {navCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
              </button>
            </div>
            {!navCollapsed && (
              <div className="settings-nav-search">
                <Search size={13} className="settings-nav-search-icon" aria-hidden />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="input settings-nav-search-input"
                  data-testid="settings-search"
                  placeholder={t("搜索设置…")}
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  aria-label={t("搜索设置…")}
                />
                {searchDraft ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon settings-nav-search-clear"
                    data-testid="settings-search-clear"
                    title={t("清除搜索")}
                    aria-label={t("清除搜索")}
                    onClick={clearSearch}
                  >
                    <X size={12} />
                  </button>
                ) : null}
              </div>
            )}
            {searchActive && filteredNav.length === 0 ? (
              <div className="settings-nav-empty" data-testid="settings-search-empty">
                {t("无匹配设置项")}
              </div>
            ) : (
              filteredNav.map((g) => (
                <div key={g.group} className="settings-nav-group">
                  {!navCollapsed && <div className="settings-nav-title">{t(g.group)}</div>}
                  {g.items.map((item) => {
                    const isFirstMatch = searchActive && !assignedFirstMatch;
                    if (isFirstMatch) assignedFirstMatch = true;
                    return (
                      <button
                        key={item.id}
                        ref={isFirstMatch ? firstMatchNavRef : undefined}
                        className={`settings-nav-item ${section === item.id ? "active" : ""}${
                          searchActive ? " is-match" : ""
                        }`}
                        data-section={item.id}
                        title={navCollapsed ? t(item.label) : undefined}
                        onMouseDown={(e) => {
                          // 先于 input blur：保留草稿供 isDirty 判定，并阻止失焦自动提交
                          if (e.button !== 0) return;
                          if (
                            section === "providers" &&
                            item.id !== "providers" &&
                            providersLeaveGateRef.current?.isDirty()
                          ) {
                            e.preventDefault();
                            setProvidersLeavePending({ type: "section", id: item.id });
                          }
                        }}
                        onClick={() => select(item.id)}
                      >
                        <item.icon size={15} strokeWidth={2} />
                        {!navCollapsed && <span>{t(item.label)}</span>}
                        {item.id === "about" && showAboutUpdateDot && (
                          <span
                            className={`settings-nav-update-dot${updateCheck?.status === "forced" ? " is-forced" : ""}`}
                            data-testid="settings-about-update-dot"
                            aria-hidden
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
            <button
              type="button"
              className={`settings-nav-item ${section === "centers" ? "active" : ""}`}
              data-section="centers"
              style={{ display: "none" }}
              onClick={() => select("centers")}
              aria-hidden="true"
            >
              <Layers size={15} strokeWidth={2} />
              <span>{t("中心")}</span>
            </button>
          </aside>

          <div className="settings-main">
            <header className="settings-head">
              <div className="settings-head-text">
                <h2>{t(current.label)}</h2>
                <p>{t(current.desc)}</p>
              </div>
              <div className="settings-head-actions">
                <SurfaceRegionControl surface="settings" />
                <button
                  type="button"
                  className="btn btn-ghost btn-icon settings-close"
                  data-testid="settings-close"
                  onMouseDown={(e) => {
                    if (e.button !== 0) return;
                    if (section === "providers" && providersLeaveGateRef.current?.isDirty()) {
                      e.preventDefault();
                      setProvidersLeavePending({ type: "close" });
                    }
                  }}
                  onClick={requestClose}
                  title={t("关闭 (Esc)")}
                  aria-label={t("关闭 (Esc)")}
                >
                  <X size={16} />
                </button>
              </div>
            </header>

            <div className="settings-body" key={section} data-settings-search={searchActive ? "1" : "0"}>
              {section === "centers" && (
                <section className="settings-section">
                  <div className="setting-card" data-testid="settings-centers">
                    <SettingRow
                      icon={Layers}
                      name={t("工作流中心")}
                      desc={t("工作流：项目库 / AWF 市场 / 节点配置 / 协作")}
                      searchKey="工作流中心"
                      control={
                        <button
                          type="button"
                          className="btn btn-ghost"
                          data-testid="settings-open-workflow-center"
                          onClick={() => {
                            setSection("centers");
                            try {
                              localStorage.setItem(SECTION_KEY, "centers");
                            } catch {
                              /* ignore */
                            }
                            openSettingsWorkflowCenter();
                          }}
                        >
                          {t("打开工作流中心")}
                        </button>
                      }
                    />
                    <SettingRow
                      icon={Cpu}
                      name={t("内核中心")}
                      desc={t("统一管理已安装内核与默认设置")}
                      searchKey="内核中心"
                      control={
                        <button
                          type="button"
                          className="btn btn-ghost"
                          data-testid="settings-open-kernel-center"
                          onClick={() => {
                            setSection("centers");
                            try {
                              localStorage.setItem(SECTION_KEY, "centers");
                            } catch {
                              /* ignore */
                            }
                            openSettingsKernelCenter("overview");
                          }}
                        >
                          {t("打开内核中心")}
                        </button>
                      }
                    />
                  </div>
                </section>
              )}

              {section === "general" && (
                <section className="settings-section">
                  <div className="setting-card" data-testid="settings-interface">
                    <SettingRow
                      icon={Monitor}
                      name={t("显示语言")}
                      desc={t("选择应用界面语言，修改即时生效。")}
                      searchKey="显示语言"
                      control={<LanguageSelect testId="settings-language" />}
                    />
                    <SettingRow
                      icon={Brain}
                      name={t("显示思考过程")}
                      desc={t("在对话流中展开模型的思考内容（可折叠）。")}
                      searchKey="显示思考过程"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.showThoughts}
                          onChange={(e) =>
                            void updateSettings({ ui: { ...settings.ui, showThoughts: e.target.checked } })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={UnfoldVertical}
                      name={t("默认展开工具卡片")}
                      desc={t("新产生的工具调用默认展开输入与输出详情。")}
                      searchKey="默认展开工具卡片"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.autoExpandTools}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, autoExpandTools: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={BookOpen}
                      name={t("附带项目上下文")}
                      desc={t("新会话首条消息自动附上 .vca/project/context.md（跨内核共享的项目记忆；未编辑的模板不会附带）。")}
                      searchKey="附带项目上下文"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.injectProjectContext ?? true}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, injectProjectContext: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                  </div>
                  <h3 className="settings-group-title"><KeyRound size={14} />{t("键盘快捷键")}</h3>
                  <ShortcutCenter />
                </section>
              )}

              {section === "features" && (
                <section className="settings-section">
                  <div className="setting-card" data-testid="settings-features">
                    <SettingRow
                      icon={Timer}
                      name={t("套餐额度选路")}
                      desc={t("新建会话时按有效期与额度避开耗尽套餐（可换内核或改绑）；缺省开启，与驾驶舱面板无关。")}
                      searchKey="套餐额度选路"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.quotaRouting !== false}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, quotaRouting: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={Wallet}
                      name={t("套餐与额度面板")}
                      desc={t("驾驶舱用量区展示套餐有效期、额度、预定义任务与 AI 编排。")}
                      searchKey="套餐与额度"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.timeMaster !== false}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, timeMaster: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={Gift}
                      name={t("免费模型搜索")}
                      desc={t("在「模型与套餐」底部显示扫描/标记面板：用 priceTier=free 维护免费模型列表，复用模型优先级。缺省关闭。")}
                      searchKey="免费模型搜索"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.freeModelSeeker ?? false}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, freeModelSeeker: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={BookOpen}
                      name={t("研读模块")}
                      desc={t("在主导航与欢迎席显示研读入口（论文/PDF 阅读器）。缺省关闭。")}
                      searchKey="研读模块"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.studyModule === true}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, studyModule: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={BookMarked}
                      name={t("知识库导航")}
                      desc={t("在主导航显示知识库入口（右侧抽屉）。缺省关闭；开启后可从顶栏打开。")}
                      searchKey="知识库导航"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.knowledgeModule === true}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, knowledgeModule: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={Radar}
                      name={t("本机 Dogfood 指标")}
                      desc={t("驾驶舱系统区显示 TTFT/返工/崩溃等本机指标。缺省关闭。")}
                      searchKey="本机 Dogfood 指标"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.dogfoodMetrics === true}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, dogfoodMetrics: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={Sparkles}
                      name={t("AI 管家巡检")}
                      desc={t("驾驶舱与命令面板显示「AI 检查」入口。缺省关闭。")}
                      searchKey="AI 管家巡检"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.ui.stewardScan === true}
                          onChange={(e) =>
                            void updateSettings({
                              ui: { ...settings.ui, stewardScan: e.target.checked },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={BookMarked}
                      name={t("讨论咨询时注入知识库")}
                      desc={t("开启后，VAS Agent 讨论咨询会检索本地知识库并注入上下文；库空则跳过。")}
                      searchKey="讨论咨询时注入知识库"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          checked={settings.knowledge?.injectOnConsult !== false}
                          onChange={(e) =>
                            void updateSettings({
                              knowledge: {
                                ...settings.knowledge,
                                injectOnConsult: e.target.checked,
                              },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={Database}
                      name={t("知识库默认作用域")}
                      desc={t("讨论咨询检索范围：项目、全局或全部（team/remote 尚未接线）。")}
                      searchKey="知识库默认作用域"
                      control={
                        <select
                          className="input"
                          style={{ minWidth: 120 }}
                          value={settings.knowledge?.defaultScope ?? "project"}
                          onChange={(e) => {
                            const v = e.target.value;
                            const defaultScope =
                              v === "all" || v === "global" || v === "project" ? v : "project";
                            void updateSettings({
                              knowledge: { ...settings.knowledge, defaultScope },
                            });
                          }}
                        >
                          <option value="project">{t("项目")}</option>
                          <option value="global">{t("全局")}</option>
                          <option value="all">{t("全部")}</option>
                        </select>
                      }
                    />
                    <EmbeddingSettingsRow knowledge={settings.knowledge} />
                    <SettingRow
                      icon={Wallet}
                      name={t("日 Token 上限")}
                      desc={t("自然日累计用量（账本估算）触顶后通知或中止回合；0 或空表示不限制。")}
                      searchKey="日 Token 上限"
                      control={
                        <div className="chat-width-control" style={{ gap: 8 }}>
                          <input
                            className="input"
                            type="number"
                            min={0}
                            step={1000}
                            placeholder="0"
                            style={{ width: 110 }}
                            value={settings.tokenBudget?.dailyTokenLimit ?? ""}
                            onChange={(e) => {
                              const n = Number(e.target.value);
                              const dailyTokenLimit =
                                Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
                              void updateSettings({
                                tokenBudget: {
                                  ...settings.tokenBudget,
                                  dailyTokenLimit,
                                  onLimit: settings.tokenBudget?.onLimit ?? "notify",
                                },
                              });
                            }}
                          />
                          <select
                            className="select"
                            value={settings.tokenBudget?.onLimit ?? "notify"}
                            aria-label={t("触顶行为")}
                            onChange={(e) => {
                              const onLimit = e.target.value === "cancel" ? "cancel" : "notify";
                              void updateSettings({
                                tokenBudget: {
                                  ...settings.tokenBudget,
                                  onLimit,
                                },
                              });
                            }}
                          >
                            <option value="notify">{t("仅通知")}</option>
                            <option value="cancel">{t("通知并中止")}</option>
                          </select>
                        </div>
                      }
                    />
                  </div>
                  <HooksSettingsSection />
                </section>
              )}

              {section === "appearance" && (
                <section className="settings-section">
                  <div className="setting-card">
                    <SettingRow
                      icon={MoveHorizontal}
                      name={t("对话列宽度")}
                      desc={t("对话内容与输入区的显示宽度占主区域百分比（窄窗口有 560px 下限）。")}
                      control={
                        <div className="chat-width-control">
                          <input
                            type="range"
                            min={50}
                            max={100}
                            step={1}
                            value={settings.ui.chatMaxWidthPct ?? 96}
                            onChange={(e) =>
                              void updateSettings({
                                ui: { ...settings.ui, chatMaxWidthPct: Number(e.target.value) },
                              })
                            }
                          />
                          <span className="chat-width-value">{settings.ui.chatMaxWidthPct ?? 96}%</span>
                          <button
                            className="btn btn-ghost btn-icon"
                            title={t("恢复默认 96%")}
                            onClick={() =>
                              void updateSettings({
                                ui: { ...settings.ui, chatMaxWidthPct: 96 },
                              })
                            }
                          >
                            <RotateCcw size={12} />
                          </button>
                        </div>
                      }
                    />
                  </div>
                  <ThemeSection />
                  <UiTuneSection />
                </section>
              )}

              {section === "about" && <AboutUpdateSection />}

              {section === "security" && (
                <section className="settings-section">
                  <h3 className="settings-group-title"><Globe size={14} />{t("网络代理")}</h3>
                  <div className="setting-card" data-testid="settings-network-proxy">
                    <SettingRow
                      icon={Link2}
                      name={t("启用代理定义")}
                      desc={t("仅保存共享代理定义，不会让全应用流量走代理；各套餐与 AWF 需单独勾选「经网络代理访问」。")}
                      searchKey="网络代理"
                      control={
                        <input
                          type="checkbox"
                          className="switch"
                          data-testid="network-proxy-enabled"
                          checked={settings.networkProxy?.enabled === true}
                          onChange={(e) =>
                            void updateSettings({
                              networkProxy: {
                                enabled: e.target.checked,
                                type: settings.networkProxy?.type ?? "http",
                                host: settings.networkProxy?.host ?? "",
                                port: settings.networkProxy?.port ?? 7890,
                                username: settings.networkProxy?.username,
                                password: settings.networkProxy?.password,
                              },
                            })
                          }
                        />
                      }
                    />
                    <SettingRow
                      icon={Server}
                      name={t("代理类型")}
                      desc={t("HTTP 或 SOCKS5。仅对已勾选代理的套餐 / AWF 请求生效。")}
                      searchKey="代理类型"
                      control={
                        <select
                          className="select"
                          data-testid="network-proxy-type"
                          value={settings.networkProxy?.type ?? "http"}
                          onChange={(e) =>
                            void updateSettings({
                              networkProxy: {
                                enabled: settings.networkProxy?.enabled === true,
                                type: e.target.value === "socks5" ? "socks5" : "http",
                                host: settings.networkProxy?.host ?? "",
                                port: settings.networkProxy?.port ?? 7890,
                                username: settings.networkProxy?.username,
                                password: settings.networkProxy?.password,
                              },
                            })
                          }
                        >
                          <option value="http">HTTP</option>
                          <option value="socks5">SOCKS5</option>
                        </select>
                      }
                    />
                    <SettingRow
                      wide
                      icon={Globe}
                      name={t("代理主机与端口")}
                      desc={t("例如 127.0.0.1 与 7890。主机为空时即使启用定义也不会走代理。")}
                      searchKey="代理主机"
                      control={
                        <div className="network-proxy-host-port" style={{ display: "flex", gap: 8, width: "100%" }}>
                          <input
                            className="input input-mono"
                            data-testid="network-proxy-host"
                            placeholder="127.0.0.1"
                            value={settings.networkProxy?.host ?? ""}
                            onChange={(e) =>
                              void updateSettings({
                                networkProxy: {
                                  enabled: settings.networkProxy?.enabled === true,
                                  type: settings.networkProxy?.type ?? "http",
                                  host: e.target.value,
                                  port: settings.networkProxy?.port ?? 7890,
                                  username: settings.networkProxy?.username,
                                  password: settings.networkProxy?.password,
                                },
                              })
                            }
                          />
                          <input
                            className="input input-mono"
                            data-testid="network-proxy-port"
                            style={{ width: 96, flex: "0 0 auto" }}
                            inputMode="numeric"
                            placeholder="7890"
                            value={String(settings.networkProxy?.port ?? 7890)}
                            onChange={(e) => {
                              const n = Number(e.target.value.trim());
                              void updateSettings({
                                networkProxy: {
                                  enabled: settings.networkProxy?.enabled === true,
                                  type: settings.networkProxy?.type ?? "http",
                                  host: settings.networkProxy?.host ?? "",
                                  port: Number.isFinite(n) ? n : 7890,
                                  username: settings.networkProxy?.username,
                                  password: settings.networkProxy?.password,
                                },
                              });
                            }}
                          />
                        </div>
                      }
                    />
                    <SettingRow
                      wide
                      icon={KeyRound}
                      name={t("代理认证（可选）")}
                      desc={t("用户名与密码明文存本机 settings.json（与 API Key 同级边界）。")}
                      searchKey="代理认证"
                      control={
                        <div style={{ display: "flex", gap: 8, width: "100%" }}>
                          <input
                            className="input"
                            data-testid="network-proxy-username"
                            placeholder={t("用户名")}
                            value={settings.networkProxy?.username ?? ""}
                            onChange={(e) =>
                              void updateSettings({
                                networkProxy: {
                                  enabled: settings.networkProxy?.enabled === true,
                                  type: settings.networkProxy?.type ?? "http",
                                  host: settings.networkProxy?.host ?? "",
                                  port: settings.networkProxy?.port ?? 7890,
                                  username: e.target.value || undefined,
                                  password: settings.networkProxy?.password,
                                },
                              })
                            }
                          />
                          <input
                            className="input"
                            data-testid="network-proxy-password"
                            type="password"
                            placeholder={t("密码")}
                            value={settings.networkProxy?.password ?? ""}
                            onChange={(e) =>
                              void updateSettings({
                                networkProxy: {
                                  enabled: settings.networkProxy?.enabled === true,
                                  type: settings.networkProxy?.type ?? "http",
                                  host: settings.networkProxy?.host ?? "",
                                  port: settings.networkProxy?.port ?? 7890,
                                  username: settings.networkProxy?.username,
                                  password: e.target.value || undefined,
                                },
                              })
                            }
                          />
                        </div>
                      }
                    />
                  </div>

                  <h3 className="settings-group-title"><Database size={14} />{t("数据驻留（本地优先）")}</h3>
                  <div className="setting-card">
                    <SettingRow
                      wide
                      icon={Archive}
                      name={t("会话记录与归档")}
                      desc={t("全部保存在本机应用数据目录（archived-sessions/），不上传任何服务器。")}
                    />
                    <SettingRow
                      wide
                      icon={ScrollText}
                      name={t("内核调试日志 / 权限审计")}
                      desc={t("原始 JSONL 日志与 audit-log.jsonl 均只落本地磁盘；审计可在下方查看。")}
                    />
                    <SettingRow
                      wide
                      icon={History}
                      name={t("文件检查点")}
                      desc={t("写前快照保存在项目目录 .vca/checkpoints/ 下，随项目可见、可随时删除。")}
                    />
                    <SettingRow
                      wide
                      icon={Radar}
                      name={t("遥测")}
                      desc={t("桌面壳本身不发送任何遥测；内核进程自身的网络行为由各内核决定（见其官方文档）。")}
                    />
                  </div>

                  <h3 className="settings-group-title"><Box size={14} />{t("沙箱边界")}</h3>
                  <div className="setting-card">
                    <SettingRow
                      wide
                      icon={ListChecks}
                      name={t("内核程序白名单")}
                      desc={
                        <>
                          {t("spawn 只接受固定字面量程序名：")}
                          {ALLOWED_PROGRAMS.join(" / ")}
                          {t("；设置与会话参数都不能替换可执行文件。")}
                        </>
                      }
                    />
                    <SettingRow
                      wide
                      icon={FileLock2}
                      name={t("文件读写限制")}
                      desc={t("经壳的读写（ACP fs 能力、文件面板、检查点回滚）全部限制在会话目录内，含符号链接逃逸校验。")}
                    />
                    <SettingRow
                      wide
                      icon={Lock}
                      name={t("渲染端沙箱")}
                      desc={t("页面运行在 sandbox + context isolation 下，无 Node 能力；只暴露白名单 IPC。")}
                    />
                    <SettingRow
                      wide
                      icon={ShieldAlert}
                      name={t("未知权限请求一律拒绝")}
                      desc={t("未知类型的权限请求一律按拒绝处理，不静默放行。")}
                    />
                  </div>

                  <h3 className="settings-group-title"><KeyRound size={14} />{t("已保存的始终允许规则")}</h3>
                  <p className="settings-hint">
                    {t("在授权弹窗勾选「记住规则」后保存在此；命中规则的请求在默认模式下自动放行（只读模式仍拦截），可随时撤销。")}
                  </p>
                  <div className="setting-card" data-testid="settings-permission-rules">
                    {(settings.permissionAllowRules ?? []).length === 0 ? (
                      <div className="audit-empty">{t("暂无已保存规则")}</div>
                    ) : (
                      <>
                        <div className="permission-rules-list">
                          {(settings.permissionAllowRules ?? []).map((rule) => (
                            <div key={rule.id} className="permission-rule-item" data-testid="permission-rule-item">
                              <span className="permission-rule-scope">
                                {rule.scope === "command" ? t("命令") : t("工具")}
                              </span>
                              <code className="permission-rule-pattern">{rule.pattern}</code>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                data-testid={`revoke-rule-${rule.id}`}
                                onClick={() => {
                                  const next = (settings.permissionAllowRules ?? []).filter((r) => r.id !== rule.id);
                                  void updateSettings({ permissionAllowRules: next });
                                }}
                              >
                                <Trash2 size={12} aria-hidden /> {t("撤销")}
                              </button>
                            </div>
                          ))}
                        </div>
                        <div className="permission-rules-footer">
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => {
                              void (async () => {
                                if (
                                  await requestConfirm({
                                    message: t("确定清空全部已保存的始终允许规则？"),
                                    danger: true,
                                  })
                                ) {
                                  void updateSettings({ permissionAllowRules: [] });
                                }
                              })();
                            }}
                          >
                            {t("清空全部规则")}
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  <h3 className="settings-group-title"><ClipboardList size={14} />{t("权限审计日志（最近 200 条）")}</h3>
                  <p className="settings-hint">
                    {t("每次内核请求授权与你的决定、以及插件安装/启停，都记录在本机 audit-log.jsonl。")}
                  </p>
                  <div className="audit-list">
                    {auditEntries.length === 0 ? (
                      <div className="audit-empty">{t("暂无记录")}</div>
                    ) : (
                      auditEntries.map((a, i) => (
                        <div key={`${a.ts}-${i}`} className="audit-row">
                          <span className="audit-ts">{new Date(a.ts).toLocaleString(locale)}</span>
                          <span
                            className={`audit-kind k-${
                              a.kind === "permission.requested"
                                ? "req"
                                : a.kind.startsWith("plugin.")
                                  ? "plugin"
                                  : "res"
                            }`}
                          >
                            {a.kind === "permission.requested"
                              ? t("请求")
                              : a.kind === "permission.resolved"
                                ? t("决议")
                                : a.kind === "plugin.installed"
                                  ? t("插件安装")
                                  : a.kind === "plugin.uninstalled"
                                    ? t("插件卸载")
                                    : a.kind === "plugin.enabled"
                                      ? t("插件启用")
                                      : t("插件禁用")}
                          </span>
                          <span className="audit-title">{a.title}</span>
                          {a.detail && <span className="audit-detail">{a.detail}</span>}
                        </div>
                      ))
                    )}
                  </div>
                </section>
              )}

              {section === "workspace" && <WorkspaceSettingsSection />}
              {section === "providers" && (
                <section className="settings-section">
                  <ProviderRegistry
                    settings={settings}
                    updateSettings={updateSettings}
                    leaveGateRef={providersLeaveGateRef}
                  />
                </section>
              )}

              {section === "kernels" && (
                <section className="settings-section">
                  <div>
                    <div className="setting-card" data-testid="settings-default-kernel">
                      <SettingRow
                        wide
                        icon={Cpu}
                        name={t("默认内核")}
                        desc={t("下一会话与快捷新建的回落源；也可在「内核中心」修改。")}
                        control={
                          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                            <KernelSelect
                              value={
                                (settings.defaultKernel &&
                                kernels.some((k) => k.kernel === settings.defaultKernel)
                                  ? settings.defaultKernel
                                  : kernels.find((k) => k.available)?.kernel) ??
                                "llm"
                              }
                              onChange={(k) => void updateSettings({ defaultKernel: k })}
                              title={t("默认内核")}
                            />
                            <button
                              type="button"
                              className="btn btn-ghost"
                              data-testid="settings-open-kernel-hub"
                              onClick={() => {
                                openSettingsKernelCenter("install");
                              }}
                            >
                              {t("在内核中心打开")}
                            </button>
                          </div>
                        }
                      />
                      <SettingRow
                        wide
                        icon={Bot}
                        name={t("VAS Agent 默认模型")}
                        desc={t("状态栏唤起的壳层助手所用 Host LLM（provider/model）；空则回落 llm 内核默认。")}
                        control={
                          <VasAgentModelSelect
                            value={settings.vasAgent?.defaultModel ?? ""}
                            onChange={(model) => {
                              const next = { ...(settings.vasAgent ?? {}) };
                              if (model.trim()) next.defaultModel = model.trim();
                              else delete next.defaultModel;
                              void updateSettings({ vasAgent: next });
                            }}
                          />
                        }
                      />
                    </div>
                    <h3 className="settings-group-title"><Cpu size={14} />{t("已安装内核 · 附加参数")}</h3>
                    <p className="settings-hint">
                      {t("开关控制是否出现在会话可用列表；变更后立即刷新。附加参数为 JSON 数组，如 ")}
                      <code>["--model","xxx"]</code>
                      {t("。安全边界：程序名固定，不能替换可执行文件。")}
                    </p>
                    <div className="setting-card">
                      {kernels
                        .filter((k) => !String(k.kernel).startsWith("custom:"))
                        .map((k) => {
                          const descriptor = KERNEL_DESCRIPTORS.find((d) => d.kernel === k.kernel);
                          const argPresets = descriptor?.argPresets ?? [];
                          const homepage = descriptor?.homepage?.trim() ?? "";
                          const installed = kernelInstalledForToggle(k);
                          const enabled = installed && settings.kernels[k.kernel]?.enabled !== false;
                          return (
                          <SettingRow
                            key={k.kernel}
                            wide
                            icon={kernelVisual(k.kernel).icon}
                            name={
                              <>
                                <span
                                  className={`dot ${enabled && k.available ? "ok" : "off"}`}
                                  title={k.hint ? t(k.hint) : undefined}
                                />
                                <code className="setting-code">{k.kernel}</code>
                                <span className="muted setting-row-sub">{t(k.label)}</span>
                                {!installed && <span className="sg-badge">{t("未安装")}</span>}
                                {installed && !enabled && <span className="sg-badge">{t("已禁用")}</span>}
                                {homepage ? (
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-xs kernel-homepage"
                                    data-testid={`kernel-homepage-${k.kernel}`}
                                    onClick={() => openUrl(homepage)}
                                  >
                                    <ExternalLink size={12} aria-hidden />
                                    {t("打开主页")}
                                  </button>
                                ) : null}
                              </>
                            }
                            desc={
                              argsError[k.kernel] ||
                              (!installed
                                ? t("未安装，无法启用")
                                : !enabled
                                  ? t("已在设置中禁用")
                                  : k.hint
                                    ? t(k.hint)
                                    : undefined)
                            }
                            descError={!!argsError[k.kernel]}
                            control={
                              <div className={`kernel-args-control ${enabled ? "" : "is-disabled"}`}>
                                <label
                                  className="kernel-enabled"
                                  title={
                                    !installed
                                      ? t("未安装，无法启用")
                                      : enabled
                                        ? t("已启用（点击禁用）")
                                        : t("已禁用（点击启用）")
                                  }
                                >
                                  <input
                                    type="checkbox"
                                    className="switch"
                                    data-testid={`kernel-enabled-${k.kernel}`}
                                    checked={enabled}
                                    disabled={!installed}
                                    onChange={(e) => {
                                      if (!installed) return;
                                      void updateSettings({
                                        kernels: {
                                          ...settings.kernels,
                                          [k.kernel]: {
                                            ...settings.kernels[k.kernel],
                                            enabled: e.target.checked,
                                          },
                                        },
                                      });
                                    }}
                                  />
                                  <span>{enabled ? t("启用") : t("禁用")}</span>
                                </label>
                                <input
                                  className="input input-mono"
                                  placeholder={t('["--flag","值"]')}
                                  disabled={!enabled}
                                  value={
                                    kernelArgs[k.kernel] ??
                                    JSON.stringify(settings.kernels[k.kernel]?.args ?? [])
                                  }
                                  onChange={(e) => {
                                    setKernelArgs({ ...kernelArgs, [k.kernel]: e.target.value });
                                    setArgsError({ ...argsError, [k.kernel]: "" });
                                  }}
                                  onBlur={() => {
                                    const raw = kernelArgs[k.kernel];
                                    if (raw === undefined) return;
                                    try {
                                      const parsed: unknown = JSON.parse(raw);
                                      if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== "string")) {
                                        setArgsError({
                                          ...argsError,
                                          [k.kernel]: t('必须是字符串数组，如 ["--flag","值"]'),
                                        });
                                        return;
                                      }
                                      void updateSettings({
                                        kernels: {
                                          ...settings.kernels,
                                          [k.kernel]: {
                                            ...settings.kernels[k.kernel],
                                            args: parsed as string[],
                                          },
                                        },
                                      });
                                    } catch {
                                      setArgsError({ ...argsError, [k.kernel]: t("JSON 解析失败") });
                                    }
                                  }}
                                />
                                {argPresets.length > 0 && (
                                  <div className="arg-presets">
                                    <span className="arg-presets-label">{t("常用模板")}</span>
                                    {argPresets.map((p) => (
                                      <button
                                        key={p.label}
                                        type="button"
                                        className="arg-preset-chip"
                                        disabled={!enabled}
                                        title={`${p.args.join(" ")} · ${t("追加到附加参数（自动去重）")}`}
                                        onClick={() => applyArgPreset(k.kernel, p)}
                                      >
                                        {t(p.label)}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            }
                          />
                          );
                        })}
                    </div>
                  </div>
                  <CustomKernelsSection />
                </section>
              )}

              {section === "mcp" && <McpSection />}

              {section === "controlplane" && <ControlPlaneSettingsSection />}

              {section === "skills" && <SkillsSection />}

              {section === "plugins" && <PluginsSection />}
            </div>
          </div>
        </div>
        </SettingsSearchCtx.Provider>
        {providersLeavePending ? (
          <div
            className="wf-leave-backdrop"
            data-testid="providers-leave-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="providers-leave-title"
          >
            <div className="wf-leave-dialog">
              <h3 id="providers-leave-title">{t("有未保存的改动")}</h3>
              <p>{t("保存后离开，或放弃改动，或取消。")}</p>
              <div className="wf-leave-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={providersLeaveBusy}
                  data-testid="providers-leave-save"
                  onClick={() => resolveProvidersLeave("save")}
                >
                  {t("保存")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={providersLeaveBusy}
                  data-testid="providers-leave-discard"
                  onClick={() => resolveProvidersLeave("discard")}
                >
                  {t("放弃")}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={providersLeaveBusy}
                  data-testid="providers-leave-cancel"
                  onClick={() => resolveProvidersLeave("cancel")}
                >
                  {t("取消")}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
  );
}
