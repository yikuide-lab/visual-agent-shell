import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { CAPABILITY_PRESETS } from "../../shared/workflow-settings";
import type {
  SuperviseMode,
  SuperviseTierRoute,
  WorkflowDynamicMode,
  WorkflowSupervisorConfig,
} from "../../shared/workflow-supervisor-config";
import {
  DEFAULT_LIVE_GUARDS,
  DYNAMIC_MODE_LABEL_KEYS,
  applyDynamicMode,
  dynamicModeFromConfig,
} from "../../shared/workflow-supervisor-config";
import { useTranslation } from "../i18n";

/** 设计页监督/动态配置卷起偏好（轻量，对齐 VAS history collapse） */
const SUPERVISOR_COLLAPSE_KEY = "vas.wfDesign.supervisorCollapsed";

function readSupervisorCollapsed(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    const raw = localStorage.getItem(SUPERVISOR_COLLAPSE_KEY);
    if (raw === null) return false;
    return raw === "1";
  } catch {
    return false;
  }
}

function writeSupervisorCollapsed(collapsed: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(SUPERVISOR_COLLAPSE_KEY, collapsed ? "1" : "0");
  } catch {
    /* ignore */
  }
}

const DYNAMIC_MODE_OPTIONS: WorkflowDynamicMode[] = ["conventional", "seedless"];

const MODE_OPTIONS: { value: SuperviseMode; labelKey: string }[] = [
  { value: "auto", labelKey: "自动（有 ref 先子工作流）" },
  { value: "inline", labelKey: "仅内联 LLM" },
  { value: "workflow", labelKey: "强制预置工作流" },
];

const TIER_CAPS = [...CAPABILITY_PRESETS, "draft", "reasoning", "supervisor", "supervisor-hard"] as const;

function TierRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: SuperviseTierRoute;
  onChange: (next: SuperviseTierRoute) => void;
}) {
  const t = useTranslation();
  const cap = value.capability ?? "";
  return (
    <label className="wf-supervisor-field">
      <span>{label}</span>
      <select
        value={cap}
        data-testid={`wf-supervisor-tier-${label}`}
        onChange={(e) =>
          onChange({
            ...value,
            capability: e.target.value || undefined,
          })
        }
      >
        <option value="">{t("（继承默认能力）")}</option>
        {TIER_CAPS.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
        {cap && !(TIER_CAPS as readonly string[]).includes(cap) && <option value={cap}>{cap}</option>}
      </select>
    </label>
  );
}

/**
 * 设计器内监督者策略面板：模式 / 钉死路由 / 难度档 / 子工作流 / 护栏 / 审批。
 */
export function WorkflowSupervisorPanel({
  config,
  onChange,
  workflowNames,
  runActive = false,
  stepCount,
}: {
  config: WorkflowSupervisorConfig;
  onChange: (next: WorkflowSupervisorConfig) => void;
  /** 项目库工作流名，供 ref 下拉；缺省则纯文本 */
  workflowNames?: readonly string[];
  /** 当前会话有进行中的 Run 时强化「中途改模式不生效」提示 */
  runActive?: boolean;
  /** 当前 YAML 步骤数；常规 + 空步骤时提示改无种子或补步骤 */
  stepCount?: number;
}) {
  const t = useTranslation();
  const [collapsed, setCollapsed] = useState(readSupervisorCollapsed);
  const patch = (partial: Partial<WorkflowSupervisorConfig>) => onChange({ ...config, ...partial });
  const names = workflowNames ?? [];
  const dynamicMode = dynamicModeFromConfig(config);
  const conventionalEmpty =
    dynamicMode === "conventional" && typeof stepCount === "number" && stepCount === 0;
  const setCollapsedPersist = (next: boolean): void => {
    setCollapsed(next);
    writeSupervisorCollapsed(next);
  };
  const collapsedSummary = [
    t(DYNAMIC_MODE_LABEL_KEYS[dynamicMode]),
    config.enabled ? t("监督者") : t("监督者关"),
    config.enabled
      ? config.requireApproval
        ? t("改图需审批")
        : t("全自动闭环")
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className={`wf-supervisor-panel${collapsed ? " is-collapsed" : ""}`}
      data-testid="wf-supervisor-panel"
      data-collapsed={collapsed ? "1" : "0"}
    >
      <div className="wf-supervisor-chrome">
        <button
          type="button"
          className="wf-supervisor-collapse"
          data-testid="wf-supervisor-collapse"
          title={collapsed ? t("展开面板") : t("卷起面板")}
          aria-label={collapsed ? t("展开监督配置") : t("卷起监督配置")}
          aria-expanded={!collapsed}
          onClick={() => setCollapsedPersist(!collapsed)}
        >
          <span className="wf-supervisor-collapse-chev" aria-hidden>
            {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </span>
          <span className="wf-supervisor-chrome-title">{t("动态与监督")}</span>
        </button>
        {collapsed ? (
          <span className="muted wf-supervisor-summary" data-testid="wf-supervisor-summary">
            {collapsedSummary}
          </span>
        ) : (
          <span className="muted wf-supervisor-hint">
            {config.requireApproval ? t("改图需审批") : t("全自动闭环")}
          </span>
        )}
      </div>
      {!collapsed && (
        <>
      <div className="wf-dynamic-mode" data-testid="wf-dynamic-mode">
        <label className="wf-supervisor-field">
          <span>{t("动态模式")}</span>
          <select
            value={dynamicMode}
            data-testid="wf-dynamic-mode-select"
            onChange={(e) => onChange(applyDynamicMode(config, e.target.value as WorkflowDynamicMode))}
          >
            {DYNAMIC_MODE_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {t(DYNAMIC_MODE_LABEL_KEYS[m])}
              </option>
            ))}
          </select>
        </label>
        <p className="setting-desc wf-dynamic-mode-hint" data-testid="wf-dynamic-mode-hint">
          {runActive
            ? t(
                "当前有进行中的 Run：此处改模式不会改写该 Run，需中止后重跑或续跑后生效。",
              )
            : t(
                "模式在设计保存与 Run 启动时快照写入；运行中修改不会影响当前 Run，需重启或续跑后生效。",
              )}
        </p>
        {dynamicMode === "seedless" && (
          <p className="setting-desc wf-dynamic-mode-hint" data-testid="wf-dynamic-mode-seedless-hint">
            {t("无种子模式允许空步骤起步，并由监督者生长图；已自动建议启用监督者。")}
          </p>
        )}
        {dynamicMode === "seedless" && !config.enabled && (
          <p
            className="setting-desc wf-dynamic-mode-hint wf-dynamic-mode-warn"
            data-testid="wf-dynamic-mode-seedless-supervisor-off"
          >
            {t("无种子模式依赖监督者生长图；关闭后仅能尝试首包生长，建议保持启用。")}
          </p>
        )}
        {conventionalEmpty && (
          <>
            <p
              className="setting-desc wf-dynamic-mode-hint wf-dynamic-mode-warn"
              data-testid="wf-dynamic-mode-conventional-empty"
            >
              {t(
                "常规模式需要至少一个步骤；空步骤请改用「无种子动态图」，或先添加步骤。仅启用监督者不会放行空图。",
              )}
            </p>
            <div className="awf-node-row">
              <button
                type="button"
                className="btn btn-sm"
                data-testid="wf-dynamic-mode-migrate-seedless"
                onClick={() => onChange(applyDynamicMode(config, "seedless"))}
              >
                {t("改写为无种子动态图")}
              </button>
              <span className="muted small">
                {t("将写齐 vas-dynamic / dynamic.mode / supervisor.seedless")}
              </span>
            </div>
          </>
        )}
      </div>
      <div className="wf-supervisor-head">
        <label className="wf-supervisor-toggle">
          <input
            type="checkbox"
            checked={config.enabled}
            data-testid="wf-supervisor-enabled"
            onChange={(e) => patch({ enabled: e.target.checked })}
          />
          <span>{t("启用监督者（自反馈改图）")}</span>
        </label>
      </div>
      {config.enabled && (
        <div className="wf-supervisor-fields">
          <label className="wf-supervisor-field">
            <span>{t("监督模式")}</span>
            <select
              value={config.mode ?? "auto"}
              data-testid="wf-supervisor-mode"
              onChange={(e) => patch({ mode: e.target.value as SuperviseMode })}
            >
              {MODE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {t(o.labelKey)}
                </option>
              ))}
            </select>
          </label>

          <label className="wf-supervisor-field">
            <span>{t("监督者能力")}</span>
            <select
              value={config.capability}
              data-testid="wf-supervisor-capability"
              onChange={(e) => patch({ capability: e.target.value })}
            >
              {CAPABILITY_PRESETS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              {!CAPABILITY_PRESETS.includes(config.capability as (typeof CAPABILITY_PRESETS)[number]) &&
                config.capability && (
                  <option value={config.capability}>{config.capability}</option>
                )}
            </select>
          </label>

          <div className="wf-supervisor-pin" data-testid="wf-supervisor-pin">
            <label className="wf-supervisor-field">
              <span>{t("钉死 provider")}</span>
              <input
                type="text"
                value={config.provider ?? ""}
                placeholder={t("空=按难度/能力动态选")}
                data-testid="wf-supervisor-provider"
                onChange={(e) => patch({ provider: e.target.value })}
              />
            </label>
            <label className="wf-supervisor-field">
              <span>{t("钉死 model")}</span>
              <input
                type="text"
                value={config.model ?? ""}
                placeholder={t("与 provider 同时填写才生效")}
                data-testid="wf-supervisor-model"
                onChange={(e) => patch({ model: e.target.value })}
              />
            </label>
          </div>

          <div className="wf-supervisor-tiers" data-testid="wf-supervisor-tiers">
            <span className="wf-supervisor-tiers-label">{t("难度档能力（动态路由）")}</span>
            <TierRow
              label="easy"
              value={config.tierEasy ?? {}}
              onChange={(tierEasy) => patch({ tierEasy })}
            />
            <TierRow
              label="standard"
              value={config.tierStandard ?? {}}
              onChange={(tierStandard) => patch({ tierStandard })}
            />
            <TierRow
              label="hard"
              value={config.tierHard ?? {}}
              onChange={(tierHard) => patch({ tierHard })}
            />
          </div>

          <label className="wf-supervisor-field">
            <span>{t("子工作流 ref")}</span>
            {names.length > 0 ? (
              <select
                value={config.ref}
                data-testid="wf-supervisor-ref"
                onChange={(e) => patch({ ref: e.target.value })}
              >
                <option value="">{t("空=内联 LLM")}</option>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
                {config.ref && !names.includes(config.ref) && (
                  <option value={config.ref}>{config.ref}</option>
                )}
              </select>
            ) : (
              <input
                type="text"
                value={config.ref}
                placeholder={t("空=内联 LLM；如 supervisor-decide")}
                data-testid="wf-supervisor-ref"
                onChange={(e) => patch({ ref: e.target.value })}
              />
            )}
          </label>

          <div className="wf-supervisor-guards" data-testid="wf-supervisor-guards">
            <label className="wf-supervisor-field">
              <span>{t("最大步骤数")}</span>
              <input
                type="number"
                min={1}
                value={config.maxSteps ?? DEFAULT_LIVE_GUARDS.maxSteps}
                data-testid="wf-supervisor-max-steps"
                onChange={(e) =>
                  patch({ maxSteps: Math.max(1, Number(e.target.value) || DEFAULT_LIVE_GUARDS.maxSteps) })
                }
              />
            </label>
            <label className="wf-supervisor-field">
              <span>{t("每 Run 最大改图次数")}</span>
              <input
                type="number"
                min={1}
                value={config.maxPatchesPerRun ?? DEFAULT_LIVE_GUARDS.maxPatchesPerRun}
                data-testid="wf-supervisor-max-patches"
                onChange={(e) =>
                  patch({
                    maxPatchesPerRun: Math.max(
                      1,
                      Number(e.target.value) || DEFAULT_LIVE_GUARDS.maxPatchesPerRun,
                    ),
                  })
                }
              />
            </label>
            <label className="wf-supervisor-field">
              <span>{t("单次最多新增步骤")}</span>
              <input
                type="number"
                min={1}
                value={config.maxAddsPerPatch ?? DEFAULT_LIVE_GUARDS.maxAddsPerPatch}
                data-testid="wf-supervisor-max-adds"
                onChange={(e) =>
                  patch({
                    maxAddsPerPatch: Math.max(
                      1,
                      Number(e.target.value) || DEFAULT_LIVE_GUARDS.maxAddsPerPatch,
                    ),
                  })
                }
              />
            </label>
          </div>
          <label className="wf-supervisor-toggle wf-supervisor-field">
            <input
              type="checkbox"
              checked={config.requireApproval}
              data-testid="wf-supervisor-require-approval"
              onChange={(e) => patch({ requireApproval: e.target.checked })}
            />
            <span>{t("改图前需人工审批")}</span>
          </label>
          <p className="setting-desc wf-supervisor-desc">
            {t(
              "关闭审批后，监督者可在步骤 settle 后自动增删改活图节点（含挂到已成功步骤、supersede），形成自反馈闭环。路由：钉死 provider/model > 难度档 > 默认能力；也可选用预置工作流作监督者。",
            )}
          </p>
        </div>
      )}
        </>
      )}
    </div>
  );
}
