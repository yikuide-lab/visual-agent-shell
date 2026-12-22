import { useEffect, useMemo, useState } from "react";
import { useStore } from "../store";
import { requestConfirm } from "./ui/ConfirmHost";
import {
  applyDomainBindProposalMerged,
  occupiedKeysInProposal,
  proposeDomainBindings,
  proposeDomainBindingsWithOptionalL1,
  type DomainBindApplyMode,
  type DomainBindProposal,
} from "../../shared/domain-bind-suggest";
import {
  availableModelRoutes,
  buildDomainBindL1Context,
  parseDomainBindL1Payload,
} from "../../shared/domain-bind-l1";
import {
  buildOfflineDomainCatalog,
  findDomain,
  type DomainCatalogCache,
} from "../../shared/domain-catalog";
import {
  capabilityBindingKey,
  type WorkflowCapabilityBinding,
  type WorkflowRouteBinding,
} from "../../shared/workflow-settings";
import type { ProviderEntry } from "../../shared/providers";
import type { UsageLedgerEntry } from "../../shared/ipc";
import { extractBindProposalJson } from "../../shared/vas-agent-parse";
import { useTranslation } from "../i18n";
import { renderReasonParts } from "../../shared/route-suggest";

const EMPTY_PROVIDERS: Record<string, ProviderEntry> = {};
const EMPTY_LEDGER: UsageLedgerEntry[] = [];

export interface DomainBindApplyResult {
  capabilityBindings: WorkflowCapabilityBinding[];
  routeBindings: WorkflowRouteBinding[];
}

export interface DomainBindWizardModalProps {
  open: boolean;
  catalog: DomainCatalogCache | null;
  existing: WorkflowCapabilityBinding[] | undefined;
  /** 现有 routeBindings；缺省时仅按提案 domain merge 增量 */
  existingRouteBindings?: WorkflowRouteBinding[];
  initialDomainId?: string;
  onClose: () => void;
  /** 确认后写回：capability 全表 + routeBindings merge 增量 */
  onApply: (next: DomainBindApplyResult) => void;
}

/**
 * 领域级绑定向导（建议态）：选领域 → 生成 cap@tier 建议 → 确认写回。
 * 默认仅填空槽；覆盖需二次确认。取消零写入。
 */
export function DomainBindWizardModal({
  open,
  catalog,
  existing,
  existingRouteBindings,
  initialDomainId = "",
  onClose,
  onApply,
}: DomainBindWizardModalProps) {
  const t = useTranslation();
  // 稳定空引用：避免 `?? {}` / `?? []` 每次新对象触发 zustand 无限重渲染
  const providers = useStore((s) => s.settings?.providers) ?? EMPTY_PROVIDERS;
  const ledger = useStore((s) => s.usageLedger) ?? EMPTY_LEDGER;
  const bridge = useStore((s) => s.bridge);
  const vasDefaultModel = useStore((s) => s.settings?.vasAgent?.defaultModel?.trim() ?? "");

  const [domainId, setDomainId] = useState(initialDomainId);
  const [commonOnly, setCommonOnly] = useState(true);
  /** L1：本机 Host LLM（VAS Agent 默认或自选）在 L0 候选上重排/补理由；失败自动回落 L0 */
  const [l1Enabled, setL1Enabled] = useState(false);
  const [l1Model, setL1Model] = useState("");
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<DomainBindProposal | null>(null);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [applyMode, setApplyMode] = useState<DomainBindApplyMode>("fillEmpty");
  const [error, setError] = useState("");

  /** 无缓存时回落内置离线目录（不依赖 live AWF）。 */
  const effectiveCatalog = useMemo(
    () => catalog ?? buildOfflineDomainCatalog(),
    [catalog],
  );
  const domains = effectiveCatalog.domains;
  const activeDomainId = domainId || domains[0]?.id || "";
  const hostModelOptions = useMemo(
    () => availableModelRoutes(providers, ledger),
    [providers, ledger],
  );

  useEffect(() => {
    if (!open) return;
    setDomainId(initialDomainId);
    setProposal(null);
    setSelected({});
    setApplyMode("fillEmpty");
    setError("");
    setBusy(false);
    setL1Model(vasDefaultModel);
  }, [open, initialDomainId, vasDefaultModel]);

  const selectedKeys = useMemo(() => {
    if (!proposal) return [] as string[];
    return proposal.bindings
      .map((b) => capabilityBindingKey(b.capability, b.difficulty))
      .filter((k) => selected[k] !== false);
  }, [proposal, selected]);

  /** 提示文案：优先用可本地化片段（L1 回落提示），否则回落原文（兼容）。 */
  const noticeText = proposal?.noticeParts?.length
    ? renderReasonParts(proposal.noticeParts, t)
    : (proposal?.notice ?? "");

  if (!open) return null;

  const generate = async (): Promise<void> => {
    setError("");
    const domain = findDomain(effectiveCatalog, activeDomainId);
    if (!domain) {
      setError(t("请先选择领域（需本地领域目录或内置预设）"));
      return;
    }
    const now = new Date();
    const base = { domain, providers, ledger, now, commonOnly, existing };
    const l0 = proposeDomainBindings(base);
    let next: DomainBindProposal = l0;
    if (l1Enabled) {
      if (bridge?.vasAgentChat) {
        // L1：本机 Host LLM（VAS Agent）；上下文不含凭证；返回模型须落在白名单
        const available = availableModelRoutes(providers, ledger, now);
        const context = buildDomainBindL1Context({ ...base, l0 });
        setBusy(true);
        try {
          next = await proposeDomainBindingsWithOptionalL1({
            ...base,
            l1Assist: async () => {
              const res = await bridge.vasAgentChat!({
                mode: "bind",
                reset: true,
                model: l1Model.trim() || undefined,
                text: t(
                  "请根据上下文在 L0 候选上重排或补全 capability@difficulty → 模型，并在末尾输出 JSON（含 bindings 与 rationale）。只使用 availableModels 中的路由。",
                ),
                context: JSON.stringify(context, null, 2),
              });
              if (!res || !("ok" in res) || !res.ok) {
                throw new Error(
                  (res && "error" in res && res.error) || t("Host LLM 调用失败"),
                );
              }
              const extracted = extractBindProposalJson(res.reply);
              const parsed = parseDomainBindL1Payload(extracted ?? { bindings: [] }, available);
              if (!parsed) throw new Error(t("模型返回无法解析为绑定建议"));
              return {
                domainId: domain.id,
                bindings: parsed.bindings,
                rationale: parsed.rationale,
                suggestionMode: true,
                layer: "L1",
              };
            },
          });
        } finally {
          setBusy(false);
        }
      } else if (bridge?.awfProxy) {
        // L1：AWF 平台协作通道；上下文只含模型 id / 类别 / 意愿文本，不含凭证；返回须落在本机白名单内
        const available = availableModelRoutes(providers, ledger, now);
        const context = buildDomainBindL1Context({ ...base, l0 });
        setBusy(true);
        try {
          next = await proposeDomainBindingsWithOptionalL1({
            ...base,
            l1Assist: async () => {
              const res = await bridge.awfProxy!({
                path: "/api/ai-assist/generate",
                method: "POST",
                body: {
                  kind: "domain_capability_bind",
                  context: JSON.stringify(context),
                  extra: commonOnly ? "common-only" : "",
                },
              });
              if (!res?.ok) {
                throw new Error(res?.error ?? `HTTP ${res?.status ?? "?"}`);
              }
              const parsed = parseDomainBindL1Payload(res.json, available);
              if (!parsed) throw new Error(t("平台返回无法解析为绑定建议"));
              return {
                domainId: domain.id,
                bindings: parsed.bindings,
                rationale: parsed.rationale,
                suggestionMode: true,
                layer: "L1",
              };
            },
          });
        } finally {
          setBusy(false);
        }
      } else {
        setError(t("本机 Host LLM 不可用；已仅使用规则建议"));
      }
    }
    setProposal(next);
    const occupied = new Set(
      (existing ?? []).map((b) => capabilityBindingKey(b.capability, b.difficulty)),
    );
    const init: Record<string, boolean> = {};
    for (const b of next.bindings) {
      const key = capabilityBindingKey(b.capability, b.difficulty);
      // 空槽默认勾选；已占用默认不勾（避免误覆盖）
      init[key] = !occupied.has(key);
    }
    setSelected(init);
    if (next.bindings.length === 0) {
      setError(t("无可用模型或该领域无可建议能力；请先在「模型与套餐」启用提供方。"));
    }
  };

  const confirmApply = async (): Promise<void> => {
    if (!proposal) return;
    if (selectedKeys.length === 0) {
      setError(t("请至少勾选一条建议绑定"));
      return;
    }
    if (applyMode === "overwrite") {
      const occupied = occupiedKeysInProposal(existing, proposal, selectedKeys);
      if (occupied.length > 0) {
        const ok = await requestConfirm({
          message: t("将覆盖 {0} 条已有绑定（建议态，非强制）。确认继续？").replace(
            "{0}",
            String(occupied.length),
          ),
          danger: true,
        });
        if (!ok) return;
      }
    }
    const next = applyDomainBindProposalMerged(
      { capabilityBindings: existing, routeBindings: existingRouteBindings },
      proposal,
      { mode: applyMode, selectedKeys },
    );
    onApply(next);
    setProposal(null);
    onClose();
  };

  const cancel = (): void => {
    setProposal(null);
    setError("");
    onClose();
  };

  return (
    <div className="modal-mask" role="presentation" onClick={cancel}>
      <div
        className="modal wf-bind-modal domain-bind-wizard"
        role="dialog"
        aria-modal="true"
        aria-labelledby="domain-bind-wizard-title"
        data-testid="domain-bind-wizard"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="domain-bind-wizard-title">{t("领域绑定向导（建议态）")}</h3>
        <p className="setting-desc">
          {t(
            "从领域目录生成 capability@difficulty → 模型建议；确认后写入工作流绑定。默认仅填充空槽，不会静默覆盖已有绑定。",
          )}
        </p>

        <div className="setting-row wide">
          <div className="setting-label">
            <div className="setting-name">{t("领域")}</div>
          </div>
          <div className="setting-control">
            <select
              className="input"
              data-testid="domain-bind-wizard-domain"
              value={activeDomainId}
              onChange={(e) => {
                setDomainId(e.target.value);
                setProposal(null);
              }}
            >
              {domains.length === 0 && <option value="">{t("无领域目录")}</option>}
              {domains.map((d) => (
                <option key={d.id} value={d.id}>
                  {t(d.title)} ({d.id})
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="setting-desc" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={commonOnly}
            data-testid="domain-bind-wizard-common-only"
            onChange={(e) => {
              setCommonOnly(e.target.checked);
              setProposal(null);
            }}
          />
          {t("仅常见能力（common）")}
        </label>

        <label
          className="setting-desc"
          style={{ display: "flex", gap: 8, alignItems: "center" }}
          title={t("用本机 Host LLM（VAS Agent 默认或下方所选模型）在规则候选上重排/补理由；失败自动回落规则建议")}
        >
          <input
            type="checkbox"
            checked={l1Enabled}
            data-testid="domain-bind-wizard-l1"
            onChange={(e) => {
              setL1Enabled(e.target.checked);
              setProposal(null);
            }}
          />
          {t("AI 协助（本机 Host LLM）")}
        </label>

        {l1Enabled ? (
          <div className="setting-row wide" data-testid="domain-bind-wizard-l1-model-row">
            <div className="setting-label">
              <div className="setting-name">{t("协助模型")}</div>
              <div className="setting-desc">{t("默认使用 VAS Agent 模型；可改选本机已启用路由。")}</div>
            </div>
            <div className="setting-control">
              <select
                className="input"
                data-testid="domain-bind-wizard-l1-model"
                value={l1Model}
                onChange={(e) => {
                  setL1Model(e.target.value);
                  setProposal(null);
                }}
              >
                <option value="">{t("VAS Agent 默认")}</option>
                {hostModelOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}

        <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="domain-bind-wizard-generate"
            disabled={busy}
            onClick={() => void generate()}
          >
            {busy ? t("生成中…") : t("生成建议")}
          </button>
        </div>

        {proposal && (
          <>
            <p className="setting-desc" data-testid="domain-bind-wizard-layer">
              {t("建议态")} · {proposal.layer}
              {noticeText ? ` · ${noticeText}` : ""}
              {" · "}
              {t("{0} 条").replace("{0}", String(proposal.bindings.length))}
            </p>

            <div className="setting-row wide">
              <div className="setting-label">
                <div className="setting-name">{t("写回策略")}</div>
                <div className="setting-desc">{t("默认仅填空槽；覆盖需二次确认。")}</div>
              </div>
              <div className="setting-control">
                <select
                  className="input"
                  data-testid="domain-bind-wizard-mode"
                  value={applyMode}
                  onChange={(e) => setApplyMode(e.target.value as DomainBindApplyMode)}
                >
                  <option value="fillEmpty">{t("仅填充空槽")}</option>
                  <option value="overwrite">{t("覆盖已选（需确认）")}</option>
                </select>
              </div>
            </div>

            {proposal.bindings.length === 0 ? (
              <p className="setting-desc">{t("没有生成任何建议。")}</p>
            ) : (
              <ul className="wf-settings-bind-list" data-testid="domain-bind-wizard-list">
                {proposal.bindings.map((b) => {
                  const key = capabilityBindingKey(b.capability, b.difficulty);
                  const parts = proposal.rationaleParts?.[key];
                  // L0 有结构化片段（可本地化）；L1 来自平台 LLM，只有原文
                  const reason = parts?.length
                    ? renderReasonParts(parts, t)
                    : (proposal.rationale[key] ?? "");
                  return (
                    <li key={key} className="wf-settings-bind-row">
                      <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                        <input
                          type="checkbox"
                          checked={selected[key] !== false}
                          data-testid={`domain-bind-wizard-item-${key}`}
                          onChange={(e) =>
                            setSelected((s) => ({ ...s, [key]: e.target.checked }))
                          }
                        />
                        <span>
                          <span className="wf-library-row-id">{key}</span>
                          <br />
                          <span className="setting-desc">{b.models?.[0] ?? ""}</span>
                          {reason && (
                            <span className="wf-bind-suggest">
                              <span className="wf-bind-suggest-tag">
                                {t("建议")} {reason}
                              </span>
                            </span>
                          )}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}

        {error && <div className="setting-desc error">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" data-testid="domain-bind-wizard-cancel" onClick={cancel}>
            {t("取消")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="domain-bind-wizard-apply"
            disabled={!proposal || selectedKeys.length === 0}
            onClick={confirmApply}
          >
            {t("确认写入")}
          </button>
        </div>
      </div>
    </div>
  );
}
