import { useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, CircleCheck, CircleDot } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import {
  buildOfflineDomainCatalog,
  type DomainCatalogCache,
} from "../../shared/domain-catalog";
import { capabilityBindingKey } from "../../shared/workflow-settings";
import type { FreeFlowCheckStatus } from "../../shared/workflow-free-flow-preflight";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap";

/**
 * 自由流会话启动前置：套餐 / 领域 / 推荐角色能力 / JEV 五项确认。
 * 深度绑定/意图配置以工作流「节点配置」为权威面；本弹窗仅确认摘要。
 */
export function FreeFlowLaunchModal() {
  const t = useTranslation();
  const prompt = useStore((s) => s.freeFlowLaunchPrompt);
  const resolve = useStore((s) => s.resolveFreeFlowLaunch);
  const refreshPrompt = useStore((s) => s.refreshFreeFlowLaunchPrompt);
  const openMachine = useStore((s) => s.openWorkflowMachineSettings);
  const bridge = useStore((s) => s.bridge);
  const intentRoutes = useStore((s) => s.settings?.intentRoutes);

  const [domainId, setDomainId] = useState("");
  const [defaultRole, setDefaultRole] = useState("coding");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [jevEnabled, setJevEnabled] = useState(false);
  const [jevModel, setJevModel] = useState("");
  const [jevFallback, setJevFallback] = useState(true);
  const [catalog, setCatalog] = useState<DomainCatalogCache | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(modalRef, Boolean(prompt));

  useEffect(() => {
    if (!prompt) return;
    const r = prompt.report;
    setDomainId(r.domainId || "general");
    setDefaultRole(r.defaultRole || "coding");
    const initSel: Record<string, boolean> = {};
    for (const b of r.proposal?.bindings ?? []) {
      const key = capabilityBindingKey(b.capability, b.difficulty);
      initSel[key] = true;
    }
    setSelected(initSel);
    const clf = intentRoutes?.classifier;
    setJevEnabled(clf?.enabled === true);
    setJevModel(clf?.model || prompt.openaiRoutes[0]?.value || "");
    setJevFallback(clf?.fallbackKeywords !== false);
  }, [prompt, intentRoutes?.classifier]);

  useEffect(() => {
    if (!prompt) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = bridge?.domainCatalogGet ? await bridge.domainCatalogGet() : null;
        if (!cancelled) setCatalog(res?.cache ?? buildOfflineDomainCatalog());
      } catch {
        if (!cancelled) setCatalog(buildOfflineDomainCatalog());
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prompt, bridge]);

  const domains = useMemo(
    () => (catalog ?? buildOfflineDomainCatalog()).domains,
    [catalog],
  );

  const onDomainOrRoleChange = async (nextDomain: string, nextRole: string) => {
    setDomainId(nextDomain);
    setDefaultRole(nextRole);
    setRefreshing(true);
    try {
      await refreshPrompt({ domainId: nextDomain, defaultRole: nextRole });
    } finally {
      setRefreshing(false);
    }
  };

  if (!prompt) return null;
  const { report, openaiRoutes } = prompt;
  const jevReady = !jevEnabled || jevModel.includes("/");
  const canConfirm = report.ok && jevReady && !refreshing;

  const statusIcon = (status: FreeFlowCheckStatus) => {
    if (status === "ok") return <CircleCheck size={14} className="ff-ok" />;
    if (status === "error") return <CircleAlert size={14} className="ff-err" />;
    return <CircleDot size={14} className="ff-warn" />;
  };

  const confirm = (): void => {
    if (!canConfirm) return;
    const keys = Object.entries(selected)
      .filter(([, on]) => on)
      .map(([k]) => k);
    resolve({
      kind: "confirmed",
      domainId: domainId.trim() || "general",
      defaultRole: defaultRole.trim() || "coding",
      selectedCapKeys: keys,
      classifier: {
        enabled: jevEnabled,
        model: jevModel,
        ...(jevFallback ? {} : { fallbackKeywords: false }),
      },
    });
  };

  return (
    <div
      className="modal-mask"
      role="presentation"
      data-testid="free-flow-launch-modal"
      onClick={() => resolve({ kind: "cancelled" })}
    >
      <div
        ref={modalRef}
        className="modal free-flow-launch-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="free-flow-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="free-flow-title">{t("自由流会话启动前置")}</h3>
        <p className="setting-desc">
          {t("使用 VAS 工作流引擎开会话前，请确认套餐、领域、推荐角色能力与 JEV 难度分类。")}
        </p>
        <p className="setting-desc muted">
          {t("深度路由与意图档案请在节点配置中编辑；此处仅确认启动摘要。")}
          {" "}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="ff-open-machine"
            onClick={() => openMachine()}
          >
            {t("打开节点配置")}
          </button>
        </p>

        <ul className="ff-checklist">
          {report.items.map((item) => (
            <li key={item.id} className={`ff-check ff-${item.status}`} data-testid={`ff-check-${item.id}`}>
              {statusIcon(item.status)}
              <div>
                <div>{t(item.message)}</div>
                {item.detail ? <div className="muted ff-check-detail">{item.detail}</div> : null}
              </div>
            </li>
          ))}
        </ul>

        <div className="ff-form">
          <label className="setting-label">
            {t("领域确认")}
            <select
              className="select"
              data-testid="ff-domain"
              value={domainId}
              disabled={refreshing}
              onChange={(e) => void onDomainOrRoleChange(e.target.value, defaultRole)}
            >
              {domains.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title || d.id}
                </option>
              ))}
            </select>
          </label>
          <label className="setting-label">
            {t("默认角色")}
            <input
              className="input input-mono"
              data-testid="ff-role"
              value={defaultRole}
              disabled={refreshing}
              onChange={(e) => setDefaultRole(e.target.value)}
              onBlur={() => void onDomainOrRoleChange(domainId, defaultRole)}
            />
          </label>
        </div>

        {(report.proposal?.bindings.length ?? 0) > 0 ? (
          <div className="ff-caps" data-testid="ff-role-caps">
            <div className="setting-label">{t("领域下默认推荐角色能力")}</div>
            <ul className="ff-cap-list">
              {report.proposal!.bindings.map((b) => {
                const key = capabilityBindingKey(b.capability, b.difficulty);
                const model = b.models?.[0] ?? "";
                return (
                  <li key={key}>
                    <label className="provider-enabled">
                      <input
                        type="checkbox"
                        checked={selected[key] !== false}
                        onChange={(e) =>
                          setSelected((s) => ({ ...s, [key]: e.target.checked }))
                        }
                      />
                      <code>
                        {b.capability}@{b.difficulty ?? "standard"}
                      </code>
                      <span className="muted">{model}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        <div className="ff-jev" data-testid="ff-jev">
          <label className="provider-enabled">
            <input
              type="checkbox"
              className="switch"
              checked={jevEnabled}
              onChange={(e) => setJevEnabled(e.target.checked)}
            />
            {t("启用 JEV 难度分类（OpenAI 兼容，含本地）")}
          </label>
          <select
            className="select"
            data-testid="ff-jev-model"
            disabled={!jevEnabled}
            value={jevModel}
            onChange={(e) => setJevModel(e.target.value)}
          >
            <option value="">{t("选择 OpenAI 兼容模型…")}</option>
            {openaiRoutes.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
          <label className="provider-enabled">
            <input
              type="checkbox"
              className="switch"
              checked={jevFallback}
              disabled={!jevEnabled}
              onChange={(e) => setJevFallback(e.target.checked)}
            />
            {t("JEV 失败时回落关键词探测")}
          </label>
          <p className="setting-desc muted">
            {t("亦可在节点配置 → 意图与难度中持久编辑 JEV。")}
          </p>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="ff-cancel"
            onClick={() => resolve({ kind: "cancelled" })}
          >
            {t("取消")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="ff-confirm"
            disabled={!canConfirm}
            onClick={confirm}
          >
            {t("确认并启动会话")}
          </button>
        </div>
      </div>
    </div>
  );
}
