import { useTranslation } from "../../i18n";
import {
  type ConceptualStep,
  type ConceptualStepPatch,
  describePhysicalStep,
  physicalRouteSourceLabel,
  stepHasPhysicalModelPin,
  stepHasPhysicalOverrides,
} from "../../../shared/workflow-cdm";
import {
  difficultyTierLabel,
  ON_FAILURE_POLICIES,
  type WorkflowSettings,
} from "../../../shared/workflow-settings";

/** 物理 PWF：查看解析细节；允许 retries/on_failure 覆盖机器默认（不写 provider/model）。 */
export function PwfStepInspector({
  current,
  settings,
  availableRouteValues,
  onPatch,
  onOpenMachine,
  onClearPin,
}: {
  current: ConceptualStep;
  settings: WorkflowSettings;
  availableRouteValues?: ReadonlySet<string> | readonly string[] | null;
  onPatch: (patch: ConceptualStepPatch) => void;
  onOpenMachine: () => void;
  onClearPin?: (stepId: string) => void;
}) {
  const t = useTranslation();
  const res = describePhysicalStep(current, settings, "standard", availableRouteValues);
  const overridden = stepHasPhysicalOverrides(current);
  const isLlmLike = current.type === "llm" || current.type === "task";
  const summary =
    current.type === "script"
      ? current.run ?? ""
      : current.type === "approval"
        ? current.question ?? ""
        : current.type === "sub_workflow"
          ? current.ref ?? ""
          : current.type === "use"
            ? [current.resource, current.with?.operation || (current.with?.prompt ? "prompt" : "")]
                .filter(Boolean)
                .join(" · ")
            : current.type === "knowledge"
              ? current.query ?? ""
              : current.prompt ?? "";

  return (
    <div className="wf-inspector" data-testid="wf-pwf-inspector">
      <div className="wf-inspector-head">
        <strong>{current.id}</strong>
        {overridden && (
          <span className="wf-pwf-override-badge" title={t("本步已手工覆盖机器默认策略")}>
            {t("已覆盖")}
          </span>
        )}
      </div>
      <div className="wf-inspector-row">
        <span>{t("类型")}</span>
        <code className="wf-pwf-readonly">{current.type}</code>
      </div>
      {isLlmLike ? (
        <>
          <div className="wf-inspector-row">
            <span>{t("能力")}</span>
            <code className="wf-pwf-readonly">
              {res.effectiveCapability}
              {res.capabilityInherited ? t("（继承默认）") : ""}
            </code>
          </div>
          <div className="wf-inspector-row">
            <span>{t("路由")}</span>
            <code className="wf-pwf-readonly" data-testid="wf-pwf-route">
              {res.route ?? t("未绑定")}
            </code>
          </div>
          {current.modelPin ? (
            <div className="wf-inspector-row" data-testid="wf-pwf-step-pin">
              <span>{t("本机固定")}</span>
              <code className="wf-pwf-readonly">{current.modelPin}</code>
              {onClearPin ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  data-testid="wf-pwf-step-pin-clear"
                  title={t("移除本机固定；不改 YAML")}
                  onClick={() => onClearPin(current.id)}
                >
                  {t("移除")}
                </button>
              ) : null}
            </div>
          ) : null}
          {typeof res.route === "string" && /^(?:group|rg):/i.test(res.route) ? (
            <p className="muted wf-pwf-group-hint" data-testid="wf-pwf-group-hint">
              {t("路由组：运行时按组策略 failover；请在「模型与套餐 → 模型路由组」编辑成员与策略。")}
            </p>
          ) : null}
          <div className="wf-inspector-row">
            <span>{t("来源")}</span>
            <span className="wf-pwf-source">
              {t(physicalRouteSourceLabel(res.source))}
              {" · "}
              {t(difficultyTierLabel(res.effectiveDifficulty))}
            </span>
          </div>
          {res.stepRole && (
            <div className="wf-inspector-row">
              <span>{t("角色")}</span>
              <code className="wf-pwf-readonly">{res.stepRole}</code>
            </div>
          )}
          {res.roleUnbound && res.stepRole && (
            <p className="wf-designer-msg" data-testid="wf-pwf-role-unbound">
              {t("步骤 role「{0}」未绑定模型，当前回落到能力「{1}」→ {2}")
                .replace("{0}", res.stepRole)
                .replace("{1}", res.effectiveCapability)
                .replace("{2}", res.route ?? t("未绑定"))}
            </p>
          )}
          {stepHasPhysicalModelPin(current) && res.source !== "pinned-model" && (
            <p className="wf-designer-msg" data-testid="wf-pwf-yaml-pin-ignored">
              {t("YAML 仍写有 model「{0}」，当前已按「{1}」解析；保存时可剥离。")
                .replace("{0}", current.model ?? "")
                .replace("{1}", t(physicalRouteSourceLabel(res.source)))}
            </p>
          )}
        </>
      ) : null}
      <div className="wf-inspector-row">
        <span>{t("依赖")}</span>
        <code className="wf-pwf-readonly">{current.deps.length ? current.deps.join(", ") : "—"}</code>
      </div>
      {summary ? (
        <div className="wf-inspector-row wf-inspector-stack">
          <span>{t("摘要")}</span>
          <p className="wf-pwf-summary">{summary.slice(0, 160)}</p>
        </div>
      ) : null}

      <div className="wf-pwf-section-label">
        {t("执行策略")}
        <span className="wf-pwf-section-hint">{t("可覆盖机器默认；模型路由请改节点配置")}</span>
      </div>
      <label className="wf-inspector-row">
        <span>retries</span>
        <input
          className="input"
          type="number"
          min={0}
          max={20}
          data-testid="wf-pwf-retries"
          value={res.effectiveRetries}
          title={res.retriesOverridden ? t("已手工覆盖") : t("继承机器默认 {0}").replace("{0}", String(settings.defaultRetries))}
          onChange={(e) =>
            onPatch({
              id: current.id,
              retries: Math.max(0, Math.min(20, Number(e.target.value) || 0)),
            })
          }
        />
        {res.retriesOverridden ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="wf-pwf-retries-reset"
            title={t("恢复机器默认")}
            onClick={() => onPatch({ id: current.id, retries: null })}
          >
            {t("默认")}
          </button>
        ) : (
          <span className="wf-pwf-inherit-tag">{t("继承")}</span>
        )}
      </label>
      <label className="wf-inspector-row">
        <span>{t("失败")}</span>
        <select
          className="select"
          data-testid="wf-pwf-on-failure"
          value={res.effectiveOnFailure}
          title={res.onFailureOverridden ? t("已手工覆盖") : t("继承机器默认 {0}").replace("{0}", String(settings.defaultOnFailure))}
          onChange={(e) =>
            onPatch({
              id: current.id,
              onFailure: e.target.value as ConceptualStep["onFailure"],
            })
          }
        >
          {ON_FAILURE_POLICIES.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
        {res.onFailureOverridden ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="wf-pwf-on-failure-reset"
            title={t("恢复机器默认")}
            onClick={() => onPatch({ id: current.id, onFailure: null })}
          >
            {t("默认")}
          </button>
        ) : (
          <span className="wf-pwf-inherit-tag">{t("继承")}</span>
        )}
      </label>

      <button
        type="button"
        className="btn btn-ghost btn-sm"
        data-testid="wf-pwf-open-machine"
        onClick={onOpenMachine}
      >
        {t("打开节点配置（改模型绑定）")}
      </button>
    </div>
  );
}
