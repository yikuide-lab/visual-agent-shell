import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useStore, type KernelHubPage } from "../store";
import type { KernelId } from "../../shared/protocol";
import { KERNEL_DESCRIPTORS, kernelInstalledForToggle } from "../../shared/kernels";
import { providerIsUsable } from "../../shared/default-kernel";
import { kernelInstallHint } from "../../shared/kernel-install-hint";
import { useDisableUninstalledKernels } from "../hooks/useDisableUninstalledKernels";
import { ComparisonPanel } from "./ComparisonRadar";
import { KernelSelect } from "./KernelSelect";
import { kernelVisual } from "./KernelChips";
import { SurfaceRegionControl } from "./SurfaceRegionControl";
import { useTranslation } from "../i18n";
import { formatShortcut } from "../shortcuts";
import {
  Activity,
  ArrowRight,
  Check,
  Cpu,
  FileText,
  FlaskConical,
  Gauge,
  Play,
  Plus,
  Puzzle,
  Radar,
  Settings,
  Split,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";

const TABS: { id: KernelHubPage; label: string; icon: LucideIcon }[] = [
  { id: "overview", label: "总览", icon: Gauge },
  { id: "install", label: "安装与自定义", icon: Puzzle },
  { id: "providers", label: "套餐绑定", icon: Settings },
  { id: "capabilities", label: "能力画像", icon: Activity },
  { id: "comparison", label: "业界对照", icon: Radar },
  { id: "ab", label: "A/B", icon: Split },
  { id: "diagnostics", label: "诊断", icon: Wrench },
];

/**
 * 内核中心 — 多内核配置 / 画像 / 实验 / 诊断的单一主列壳。
 * 不是工作流工作室 tab；与 Morph「项目库」(library) 无关。
 */
export function KernelHub() {
  const t = useTranslation();
  const page = useStore((s) => s.kernelHubPage);
  const setPage = useStore((s) => s.setKernelHubPage);
  const toggleKernelHub = useStore((s) => s.toggleKernelHub);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      toggleKernelHub();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleKernelHub]);

  return (
    <div className="kernel-hub" data-testid="kernel-hub">
      <header className="kernel-hub-head">
        <div>
          <h2>
            <Cpu size={16} /> {t("内核中心")}
          </h2>
          <p className="kernel-hub-hint">
            {t("管理多内核：默认内核、安装、套餐绑定、能力画像与诊断。会话里只做薄选型。")}
          </p>
        </div>
        <div className="kernel-hub-actions">
          <SurfaceRegionControl surface="kernelHub" />
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("关闭内核中心")}
            aria-label={t("关闭内核中心")}
            data-testid="kernel-hub-close"
            onClick={() => toggleKernelHub()}
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <nav className="kernel-hub-tabs" aria-label={t("内核中心页签")}>
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`kernel-hub-tab${page === id ? " active" : ""}`}
            data-testid={`kernel-hub-tab-${id}`}
            onClick={() => setPage(id)}
          >
            <Icon size={13} />
            {t(label)}
          </button>
        ))}
      </nav>

      <div className="kernel-hub-body">
        {page === "overview" && <OverviewTab />}
        {page === "install" && <InstallTab />}
        {page === "providers" && <ProvidersTab />}
        {page === "capabilities" && <KernelCapabilityTable />}
        {page === "comparison" && <ComparisonPanel />}
        {page === "ab" && <AbComparisonPanel />}
        {page === "diagnostics" && <DiagnosticsTab />}
      </div>
    </div>
  );
}

type GapItem = { id: string; level: "warn" | "info"; text: string; action?: () => void; actionLabel?: string };

function OverviewTab() {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const createSession = useStore((s) => s.createSession);
  const pickFolder = useStore((s) => s.pickFolder);
  const openKernelHub = useStore((s) => s.openKernelHub);
  const setDraftKernel = useStore((s) => s.setDraftKernel);
  const creating = useStore((s) => s.creating);

  const visible = kernels;
  const defaultKernel = settings?.defaultKernel;

  const gaps = useMemo((): GapItem[] => {
    if (!settings) return [];
    const out: GapItem[] = [];
    for (const k of visible) {
      const enabled = settings.kernels[k.kernel]?.enabled !== false;
      if (!k.available) {
        out.push({
          id: `missing-${k.kernel}`,
          level: "warn",
          text: t("{0} 未安装或不可用").replace("{0}", k.label),
          action: () => openKernelHub("install"),
          actionLabel: t("查看安装"),
        });
      } else if (!enabled) {
        out.push({
          id: `disabled-${k.kernel}`,
          level: "info",
          text: t("{0} 已禁用").replace("{0}", k.label),
          action: () => openKernelHub("install"),
          actionLabel: t("去启用"),
        });
      }
      const providerRouted =
        k.kernel === "claude" || k.kernel === "codex" || k.kernel === "gemini" || k.kernel === "qwen";
      if (providerRouted && enabled && k.available && !settings.kernels[k.kernel]?.provider) {
        out.push({
          id: `nobind-${k.kernel}`,
          level: "warn",
          text: t("{0} 未绑定套餐 provider").replace("{0}", k.label),
          action: () => openKernelHub("providers"),
          actionLabel: t("去绑定"),
        });
      }
    }
    if (defaultKernel === "llm" || visible.some((k) => k.kernel === "llm" && k.available)) {
      const providers = Object.values(settings.providers ?? {});
      const ready = providers.some((p) => providerIsUsable(p));
      if (!ready) {
        out.push({
          id: "llm-key",
          level: "warn",
          text: t("直连模型缺少已启用且含 Base URL 的套餐"),
          action: () => openKernelHub("providers"),
          actionLabel: t("去配置"),
        });
      }
    }
    return out;
  }, [visible, settings, defaultKernel, openKernelHub, t]);

  const startWith = async (kernel: KernelId): Promise<void> => {
    setDraftKernel(kernel);
    const cwd = settings?.activeProjectPath ?? settings?.recentProjects[0]?.path;
    if (!cwd) {
      const dir = await pickFolder();
      if (dir) void createSession({ kernel, cwd: dir });
      return;
    }
    void createSession({ kernel, cwd });
  };

  return (
    <div className="kernel-hub-panel" data-testid="kernel-hub-overview">
      <div className="kernel-hub-card">
        <div className="kernel-hub-card-head">
          <h3>{t("默认内核")}</h3>
          <span className="muted">{t("下一会话回落源")}</span>
        </div>
        <div className="kernel-hub-default-row">
          <KernelSelect
            value={(defaultKernel && visible.some((k) => k.kernel === defaultKernel)
              ? defaultKernel
              : visible[0]?.kernel ?? "llm") as KernelId}
            onChange={(k) => void updateSettings({ defaultKernel: k })}
            title={t("默认内核（下一会话）")}
          />
          <button
            type="button"
            className="btn btn-ghost"
            disabled={!defaultKernel || creating}
            onClick={() => defaultKernel && void startWith(defaultKernel)}
          >
            <Plus size={12} aria-hidden />
            {t("用默认内核新建会话")}
          </button>
        </div>
      </div>

      <div className="kernel-hub-card">
        <div className="kernel-hub-card-head">
          <h3>{t("探测摘要")}</h3>
          <span className="muted">
            {t("可用")} {visible.filter((k) => k.available).length} / {visible.length}
          </span>
        </div>
        <ul className="kernel-hub-probe-list">
          {visible.map((k) => {
            const v = kernelVisual(k.kernel);
            const Icon = v.icon;
            const enabled = settings?.kernels[k.kernel]?.enabled !== false;
            return (
              <li key={k.kernel} className={!k.available || !enabled ? "is-dim" : ""}>
                <Icon size={13} style={{ color: v.color }} />
                <code>{k.kernel}</code>
                <span className="muted">{t(k.label)}</span>
                <span className={`sg-badge${k.available && enabled ? "" : " warn"}`}>
                  {!enabled ? t("已禁用") : k.available ? t("可用") : t("未安装")}
                </span>
                {k.available && enabled ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    disabled={creating}
                    onClick={() => void startWith(k.kernel)}
                  >
                    <Play size={11} aria-hidden />
                    {t("用此内核新建")}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="kernel-hub-card" data-testid="kernel-hub-gaps">
        <div className="kernel-hub-card-head">
          <h3>{t("缺口清单")}</h3>
          <span className="muted">{gaps.length ? t("{0} 项").replace("{0}", String(gaps.length)) : t("无缺口")}</span>
        </div>
        {gaps.length === 0 ? (
          <div className="kernel-hub-empty">{t("探测正常：无未安装 / 未绑定 / 已禁用缺口。")}</div>
        ) : (
          <ul className="kernel-hub-gap-list">
            {gaps.map((g) => (
              <li key={g.id} className={`gap-${g.level}`}>
                <span>{g.text}</span>
                {g.action && g.actionLabel ? (
                  <button type="button" className="btn btn-ghost btn-xs" onClick={g.action}>
                    <ArrowRight size={11} aria-hidden />
                    {g.actionLabel}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function InstallTab() {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const toggleSettings = useStore((s) => s.toggleSettings);
  const openKernelHub = useStore((s) => s.openKernelHub);
  const [hintKernel, setHintKernel] = useState<string | null>(null);
  useDisableUninstalledKernels(Boolean(settings));

  if (!settings) return <div className="kernel-hub-empty">{t("设置尚未加载")}</div>;

  const visible = kernels.filter((k) => !String(k.kernel).startsWith("custom:"));

  return (
    <div className="kernel-hub-panel" data-testid="kernel-hub-install">
      <div className="kernel-hub-card">
        <div className="kernel-hub-card-head">
          <h3>{t("默认内核")}</h3>
        </div>
        <KernelSelect
          value={(settings.defaultKernel ?? visible[0]?.kernel ?? "llm") as KernelId}
          onChange={(k) => void updateSettings({ defaultKernel: k })}
          title={t("写入 settings.defaultKernel")}
        />
        <p className="settings-hint" style={{ marginTop: 8 }}>
          {t("下一会话与快捷新建回落此值；Welcome / 侧栏启动器共享草稿。")}
        </p>
      </div>

      <div className="kernel-hub-card">
        <div className="kernel-hub-card-head">
          <h3>{t("启用与安装提示")}</h3>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => {
              useStore.setState({ settingsOpen: true, kernelHubOpen: false });
              setTimeout(
                () => document.querySelector<HTMLElement>('.settings-nav-item[data-section="kernels"]')?.click(),
                0,
              );
            }}
          >
            <Settings size={11} aria-hidden />
            {t("在设置中打开完整参数")}
          </button>
        </div>
        <ul className="kernel-hub-probe-list">
          {visible.map((k) => {
            const installed = kernelInstalledForToggle(k);
            const enabled = installed && settings.kernels[k.kernel]?.enabled !== false;
            const desc = KERNEL_DESCRIPTORS.find((d) => d.kernel === k.kernel);
            const v = kernelVisual(k.kernel);
            const Icon = v.icon;
            return (
              <li
                key={k.kernel}
                className={!installed || !enabled ? "is-dim" : ""}
                onClick={() => {
                  if (!installed) setHintKernel(k.kernel);
                }}
              >
                <Icon size={13} style={{ color: v.color }} aria-hidden />
                <code>{k.kernel}</code>
                <span className="muted">{t(k.label)}</span>
                <label
                  className="kernel-enabled"
                  title={!installed ? t("未安装，无法启用") : enabled ? t("已启用") : t("已禁用")}
                >
                  <input
                    type="checkbox"
                    className="switch"
                    data-testid={`kernel-hub-enabled-${k.kernel}`}
                    checked={enabled}
                    disabled={!installed}
                    onChange={(e) => {
                      if (!installed) return;
                      void updateSettings({
                        kernels: {
                          ...settings.kernels,
                          [k.kernel]: { ...settings.kernels[k.kernel], enabled: e.target.checked },
                        },
                      });
                    }}
                  />
                </label>
                <span className="muted" title={desc?.hint ? t(desc.hint) : undefined}>
                  {!installed
                    ? desc?.hint
                      ? t(desc.hint)
                      : t("未安装")
                    : enabled
                      ? t("已探测")
                      : t("已禁用")}
                </span>
              </li>
            );
          })}
        </ul>
        {hintKernel ? (
          <p className="kernel-install-hint" data-testid="kernel-hub-install-hint">
            {t(kernelInstallHint(hintKernel))}
          </p>
        ) : null}
      </div>

      <p className="settings-hint">
        <button type="button" className="btn btn-ghost" onClick={() => openKernelHub("diagnostics")}>
          <Wrench size={12} aria-hidden />
          {t("诊断")}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            toggleSettings();
          }}
        >
          <Settings size={12} aria-hidden />
          {t("自定义 ACP 内核请在设置「内核」添加")}
        </button>
      </p>
    </div>
  );
}

function ProvidersTab() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);

  if (!settings) return <div className="kernel-hub-empty">{t("设置尚未加载")}</div>;

  const boundKernels = ["claude", "codex", "gemini", "qwen"] as const;
  const providers = Object.values(settings.providers ?? {});

  return (
    <div className="kernel-hub-panel" data-testid="kernel-hub-providers">
      <div className="kernel-hub-card">
        <div className="kernel-hub-card-head">
          <h3>{t("协议内核 × 套餐绑定")}</h3>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={() => {
              useStore.setState({ settingsOpen: true, kernelHubOpen: false });
              setTimeout(
                () => document.querySelector<HTMLElement>('.settings-nav-item[data-section="providers"]')?.click(),
                0,
              );
            }}
          >
            <Settings size={11} aria-hidden />
            {t("打开模型与套餐")}
          </button>
        </div>
        <table className="cockpit-table">
          <thead>
            <tr>
              <th>{t("内核")}</th>
              <th>{t("绑定 provider")}</th>
            </tr>
          </thead>
          <tbody>
            {boundKernels.map((kernel) => (
              <tr key={kernel}>
                <td>
                  <code>{kernel}</code>
                </td>
                <td>
                  <select
                    className="select"
                    value={settings.kernels[kernel]?.provider ?? ""}
                    onChange={(ev) => {
                      const v = ev.target.value;
                      void updateSettings({
                        kernels: {
                          ...settings.kernels,
                          [kernel]: { ...(settings.kernels[kernel] ?? {}), provider: v || undefined },
                        },
                      });
                    }}
                  >
                    <option value="">{t("未绑定套餐")}</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.id})
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="settings-hint">{t("llm 直连模型走「模型与套餐」注册表，不经此矩阵。")}</p>
      </div>
    </div>
  );
}

/** 能力画像：探测列表 + 注册表协议；会话 caps 有则优先。 */
export function KernelCapabilityTable() {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const sessions = useStore((s) => s.sessions);
  const activeSessionId = useStore((s) => s.activeSessionId);

  const rows = useMemo(() => {
    const activeCaps = activeSessionId ? sessions[activeSessionId]?.meta.kernelCaps : undefined;
    const activeKernel = activeSessionId ? sessions[activeSessionId]?.meta.kernel : undefined;
    return kernels
      
      .map((k) => {
        const desc = KERNEL_DESCRIPTORS.find((d) => d.kernel === k.kernel);
        const caps = k.kernel === activeKernel ? activeCaps : undefined;
        const protocol = k.protocol || desc?.protocol || "—";
        const inferred = inferCapsFromProtocol(String(protocol));
        return {
          kernel: k.kernel,
          label: k.label,
          protocol: String(protocol),
          available: k.available,
          steer: caps?.steer ?? inferred.steer,
          tools: caps?.nativeTools ?? inferred.tools,
          rewind: caps?.rewind ?? inferred.rewind,
          timeline: caps?.timelineFetch ?? inferred.timeline,
        };
      });
  }, [kernels, sessions, activeSessionId]);

  return (
    <div className="kernel-hub-panel" data-testid="kernel-hub-capabilities">
      <p className="settings-hint">{t("优先读取活动会话 kernelCaps；否则按协议族推断，并结合探测可用性。")}</p>
      <table className="cockpit-table">
        <thead>
          <tr>
            <th>{t("内核")}</th>
            <th>{t("协议")}</th>
            <th>{t("可用")}</th>
            <th>{t("Steer")}</th>
            <th>{t("工具")}</th>
            <th>{t("回滚")}</th>
            <th>{t("时间线")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((k) => {
            const v = kernelVisual(k.kernel);
            const Icon = v.icon;
            return (
              <tr key={k.kernel}>
                <td style={{ fontWeight: 600 }}>
                  <span className="kernel-hub-kernel-cell">
                    <Icon size={13} style={{ color: v.color }} aria-hidden />
                    <span>{k.kernel}</span>
                    <span className="muted" style={{ fontWeight: 400 }}>
                      {t(k.label)}
                    </span>
                  </span>
                </td>
                <td style={{ fontSize: 11, color: "var(--text-2)" }}>{k.protocol}</td>
                <td className={`cap-cell ${k.available ? "yes" : "no"}`}>
                  {k.available ? <Check size={13} /> : "—"}
                </td>
                {([k.steer, k.tools, k.rewind, k.timeline] as const).map((cap, i) => (
                  <td key={i} className={`cap-cell ${cap ? "yes" : "no"}`}>
                    {cap ? <Check size={13} /> : "—"}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function inferCapsFromProtocol(protocol: string): {
  steer: boolean;
  tools: boolean;
  rewind: boolean;
  timeline: boolean;
} {
  if (protocol === "gemini-cli") {
    return { steer: false, tools: false, rewind: false, timeline: false };
  }
  if (protocol === "codex-json") {
    return { steer: false, tools: true, rewind: true, timeline: true };
  }
  if (protocol === "acp" || protocol === "pi-rpc" || protocol === "claude-stream" || protocol === "workflow-acp") {
    return { steer: false, tools: true, rewind: true, timeline: true };
  }
  return { steer: false, tools: false, rewind: true, timeline: true };
}

export function AbComparisonPanel() {
  const t = useTranslation();
  const creating = useStore((s) => s.creating);
  const runAb = useStore((s) => s.runAbComparison);
  const [kernelA, setKernelA] = useState<KernelId>("llm");
  const [kernelB, setKernelB] = useState<KernelId>("kimi");
  const [prompt, setPrompt] = useState(
    t("读取 package.json，只回答一个数字：name 字段值的字符数。不要修改文件。"),
  );

  return (
    <div className="kernel-hub-panel" data-testid="kernel-hub-ab">
      <div className="cockpit-ab-form kernel-hub-ab-form">
        <div className="cockpit-ab-row">
          <span>A</span>
          <KernelSelect value={kernelA} onChange={setKernelA} />
        </div>
        <div className="cockpit-ab-row">
          <span>B</span>
          <KernelSelect value={kernelB} onChange={setKernelB} />
        </div>
        <textarea
          className="input input-mono"
          rows={6}
          placeholder={t("对照 prompt")}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <div className="cockpit-ab-actions">
          <button
            className="btn btn-primary"
            disabled={creating || !prompt.trim() || kernelA === kernelB}
            title={kernelA === kernelB ? t("请选择不同的内核") : t("并行执行")}
            onClick={() => void runAb(prompt.trim(), kernelA, kernelB)}
          >
            <FlaskConical size={13} /> {t("并行执行")}
          </button>
        </div>
        <p className="settings-hint">{t("结果会出现在驾驶舱会话列表（双会话并行）。")}</p>
      </div>
    </div>
  );
}

function DiagnosticsTab() {
  const t = useTranslation();
  const kernels = useStore((s) => s.kernels);
  const toggleRawLog = useStore((s) => s.toggleRawLog);
  const active = useStore((s) => (s.activeSessionId ? s.sessions[s.activeSessionId] : undefined));

  return (
    <div className="kernel-hub-panel" data-testid="kernel-hub-diagnostics">
      <div className="kernel-hub-card">
        <div className="kernel-hub-card-head">
          <h3>{t("活动会话")}</h3>
        </div>
        {active ? (
          <ul className="kernel-hub-probe-list">
            <li>
              <span className="muted">{t("内核")}</span>
              <code>{active.meta.kernel}</code>
            </li>
            <li>
              <span className="muted">{t("协议")}</span>
              <code>{String(active.meta.kernelCaps ? "caps✓" : "—")}</code>
            </li>
            <li>
              <span className="muted">cwd</span>
              <code>{active.meta.cwd}</code>
            </li>
          </ul>
        ) : (
          <div className="kernel-hub-empty">{t("无活动会话")}</div>
        )}
        <button type="button" className="btn btn-ghost" onClick={() => toggleRawLog()}>
          <FileText size={12} aria-hidden />
          {t("查看内核日志")} ({formatShortcut("mod+J")})
        </button>
      </div>

      <div className="kernel-hub-card">
        <div className="kernel-hub-card-head">
          <h3>{t("探测明细")}</h3>
        </div>
        <ul className="kernel-hub-probe-list">
          {kernels
            
            .map((k) => (
              <li key={k.kernel}>
                <code>{k.kernel}</code>
                <span className="muted">{k.protocol}</span>
                <span className="muted" title={k.resolvedPath ?? k.hint}>
                  {k.resolvedPath ?? k.hint ?? "—"}
                </span>
              </li>
            ))}
        </ul>
      </div>
    </div>
  );
}

/** 驾驶舱深链卡片 */
export function KernelHubDeepLink({ children }: { children?: ReactNode }) {
  const t = useTranslation();
  const openKernelHub = useStore((s) => s.openKernelHub);
  return (
    <div className="kernel-hub-deeplink" data-testid="kernel-hub-deeplink">
      {children}
      <div className="kernel-hub-deeplink-actions">
        <button type="button" className="btn btn-ghost" onClick={() => openKernelHub("overview")}>
          <Cpu size={12} aria-hidden />
          {t("打开内核中心")}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => openKernelHub("capabilities")}>
          <Activity size={12} aria-hidden />
          {t("能力画像")}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => openKernelHub("comparison")}>
          <Radar size={12} aria-hidden />
          {t("业界对照")}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => openKernelHub("ab")}>
          <Split size={12} aria-hidden />
          {t("A/B")}
        </button>
      </div>
    </div>
  );
}
