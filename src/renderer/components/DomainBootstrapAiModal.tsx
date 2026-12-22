import { useMemo, useState } from "react";
import { RefreshCw, Sparkles, Trash2, Plus } from "lucide-react";
import { useStore } from "../store";
import {
  draftToCatalogRoles,
  draftToWorkflowDomain,
  mergeDomainIntoCatalogLocal,
  mergeRouteBindingsFillEmpty,
  proposeDomainBootstrapL0,
  validateDomainBootstrapDraft,
  type DomainBootstrapDraft,
  type DomainBootstrapRoleDraft,
} from "../../shared/domain-bootstrap";
import {
  domainBootstrapPromptBatch,
  nextDomainBootstrapPromptOffset,
} from "../../shared/domain-bootstrap-prompts";
import { isValidDomainId } from "../../shared/domain-catalog";
import { isValidCatalogId } from "../../shared/workflow-catalog";
import {
  DIFFICULTY_TIERS,
  type WorkflowModelRoute,
  type WorkflowRouteBinding,
  type WorkflowSettings,
} from "../../shared/workflow-settings";
import type { ProviderEntry } from "../../shared/providers";
import type { UsageLedgerEntry } from "../../shared/ipc";
import { useTranslation } from "../i18n";
import { ModelRouteSelect } from "./ModelRouteSelect";

const EMPTY_PROVIDERS: Record<string, ProviderEntry> = {};
const EMPTY_LEDGER: UsageLedgerEntry[] = [];

export interface DomainBootstrapAiModalProps {
  open: boolean;
  routes: WorkflowModelRoute[];
  draft: WorkflowSettings;
  setDraft: (next: WorkflowSettings) => void;
  onClose: () => void;
  /** 应用成功后刷新合并目录 */
  onCatalogChanged: () => void;
}

/**
 * 一句话建立领域 + 角色（+ 可选模型绑定）：预览可改 → 写 catalog-local + 草稿 routeBindings。
 */
export function DomainBootstrapAiModal({
  open,
  routes,
  draft,
  setDraft,
  onClose,
  onCatalogChanged,
}: DomainBootstrapAiModalProps) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const notify = useStore((s) => s.notify);
  const providers = useStore((s) => s.settings?.providers) ?? EMPTY_PROVIDERS;
  const ledger = useStore((s) => s.usageLedger) ?? EMPTY_LEDGER;

  const [description, setDescription] = useState("");
  const [suggestBindings, setSuggestBindings] = useState(true);
  const [busy, setBusy] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<DomainBootstrapDraft | null>(null);
  const [promptOffset, setPromptOffset] = useState(0);

  const difficulties = useMemo(() => [...DIFFICULTY_TIERS], []);
  const promptBatch = useMemo(
    () => domainBootstrapPromptBatch(promptOffset),
    [promptOffset],
  );

  if (!open) return null;

  const generate = () => {
    setError("");
    setBusy(true);
    try {
      const next = proposeDomainBootstrapL0({
        description,
        suggestBindings,
        providers,
        ledger,
      });
      setPreview(next);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const updateRole = (index: number, patch: Partial<DomainBootstrapRoleDraft>) => {
    if (!preview) return;
    const roles = [...preview.roles];
    const cur = roles[index];
    if (!cur) return;
    roles[index] = { ...cur, ...patch };
    // 角色 id 变更时同步 bindings.role
    const oldId = cur.id;
    const newId = roles[index]!.id;
    let bindings = preview.bindings;
    if (oldId !== newId) {
      bindings = bindings.map((b) =>
        b.role === oldId ? { ...b, role: newId } : b,
      );
    }
    setPreview({ ...preview, roles, bindings });
  };

  const removeRole = (index: number) => {
    if (!preview) return;
    const removed = preview.roles[index];
    const roles = preview.roles.filter((_, i) => i !== index);
    const bindings = removed
      ? preview.bindings.filter((b) => b.role !== removed.id)
      : preview.bindings;
    setPreview({ ...preview, roles, bindings });
  };

  const addRole = () => {
    if (!preview) return;
    const base = `role-${preview.roles.length + 1}`;
    const id = `${preview.domainId}.${base}`.slice(0, 64);
    setPreview({
      ...preview,
      roles: [...preview.roles, { id, title: t("新角色") }],
    });
  };

  const setCellModels = (roleId: string, difficulty: string, model: string) => {
    if (!preview) return;
    const keyRole = roleId;
    const next = [...preview.bindings];
    const idx = next.findIndex(
      (b) =>
        b.role === keyRole &&
        b.difficulty === difficulty &&
        (b.domain || "").toLowerCase() === preview.domainId.toLowerCase(),
    );
    const models = model.trim() ? [model.trim()] : [];
    if (idx >= 0) {
      next[idx] = { ...next[idx]!, models };
    } else if (models.length) {
      next.push({
        domain: preview.domainId,
        difficulty,
        role: keyRole,
        models,
      });
    }
    setPreview({ ...preview, bindings: next });
  };

  const cellModel = (roleId: string, difficulty: string): string => {
    const b = preview?.bindings.find(
      (x) =>
        x.role === roleId &&
        x.difficulty === difficulty &&
        (x.domain || "").toLowerCase() === (preview?.domainId ?? "").toLowerCase(),
    );
    return b?.models?.[0] ?? "";
  };

  const apply = async () => {
    if (!preview || !bridge?.workflowCatalogLocalGet || !bridge.workflowCatalogLocalSet) {
      setError(t("目录不可用"));
      return;
    }
    const normalized: DomainBootstrapDraft = {
      ...preview,
      domainId: preview.domainId.trim().toLowerCase(),
      domainTitle: preview.domainTitle.trim(),
      roles: preview.roles.map((r) => ({
        id: r.id.trim().toLowerCase(),
        title: r.title.trim(),
      })),
    };
    const invalid = validateDomainBootstrapDraft(normalized);
    if (invalid) {
      setError(t(invalid));
      setPreview(normalized);
      return;
    }
    // 双保险：目录写入前再滤一遍，避免非法条目被 normalize 静默丢弃后仍报成功
    if (!isValidDomainId(normalized.domainId)) {
      setError(t("领域 id 格式无效（小写字母开头，仅字母数字与 _-）"));
      return;
    }
    if (normalized.roles.some((r) => !isValidCatalogId(r.id))) {
      setError(t("角色 id 格式无效"));
      return;
    }
    setApplying(true);
    setError("");
    try {
      const domain = draftToWorkflowDomain(normalized);
      const roles = draftToCatalogRoles(normalized);
      const localRes = await bridge.workflowCatalogLocalGet();
      const merged = mergeDomainIntoCatalogLocal(localRes.local ?? {}, domain, roles);
      const saved = await bridge.workflowCatalogLocalSet(merged);
      if (!saved?.ok) {
        setError(saved?.error ? String(saved.error) : t("写入本机目录失败"));
        return;
      }

      const incoming: WorkflowRouteBinding[] = normalized.bindings
        .map((b) => ({
          ...b,
          domain: normalized.domainId,
          role: b.role.trim().toLowerCase(),
        }))
        .filter((b) => b.models.length > 0 && isValidCatalogId(b.role));
      const routeBindings = mergeRouteBindingsFillEmpty(draft.routeBindings, incoming);
      setDraft({
        ...draft,
        routeBindings,
        defaultDomain: draft.defaultDomain || normalized.domainId,
        defaultRole: draft.defaultRole || normalized.roles[0]?.id,
      });
      onCatalogChanged();
      notify(
        "info",
        t("已写入本机目录与草稿绑定；请保存工作流设置。本机目录不会因丢弃草稿而回滚。"),
      );
      onClose();
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="modal-mask" role="presentation" onClick={onClose}>
      <div
        className="modal wf-bind-modal wf-domain-bootstrap-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wf-domain-bootstrap-title"
        data-testid="wf-domain-bootstrap-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id="wf-domain-bootstrap-title">
          <Sparkles size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
          {t("AI 建立领域")}
        </h3>
        <p className="setting-desc">
          {t("用一句话描述场景；先由规则生成领域、角色与可选模型建议（可改）。确认后写入本机目录与草稿，仍可继续改矩阵再保存。")}
        </p>

        <div className="wf-bootstrap-compose" data-testid="wf-bootstrap-compose">
          <div className="wf-bootstrap-prompts-head">
            <span className="setting-name">{t("常用场景模板")}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="wf-bootstrap-prompts-next"
              disabled={busy || applying}
              title={t("换一批提示词")}
              onClick={() => setPromptOffset((o) => nextDomainBootstrapPromptOffset(o))}
            >
              <RefreshCw size={13} /> {t("换一批")}
            </button>
          </div>
          <div className="wf-bootstrap-prompts" role="list" data-testid="wf-bootstrap-prompts">
            {promptBatch.map((prompt) => {
              const active = description.trim() === prompt;
              return (
                <button
                  key={prompt}
                  type="button"
                  role="listitem"
                  className={`wf-bootstrap-prompt-chip${active ? " is-active" : ""}`}
                  data-testid={`wf-bootstrap-prompt-${prompt}`}
                  disabled={busy || applying}
                  onClick={() => setDescription(prompt)}
                >
                  {t(prompt)}
                </button>
              );
            })}
          </div>

          <label className="setting-name" htmlFor="wf-bootstrap-desc">
            {t("描述你的工作场景（一句话即可）")}
          </label>
          <textarea
            id="wf-bootstrap-desc"
            className="input wf-bootstrap-desc"
            rows={8}
            data-testid="wf-bootstrap-desc"
            placeholder={t("例如：法律合同审查与条款比对")}
            value={description}
            disabled={busy || applying}
            onChange={(e) => setDescription(e.target.value)}
          />
          <label className="setting-desc" style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={suggestBindings}
              disabled={busy || applying}
              onChange={(e) => setSuggestBindings(e.target.checked)}
              data-testid="wf-bootstrap-suggest-models"
            />
            {t("同时建议模型绑定")}
          </label>
          <div className="modal-actions" style={{ justifyContent: "flex-start" }}>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="wf-bootstrap-generate"
              disabled={busy || applying || !description.trim()}
              onClick={generate}
            >
              {busy ? "…" : t("生成预览")}
            </button>
          </div>
        </div>

        {preview ? (
          <div className="wf-bootstrap-preview" data-testid="wf-bootstrap-preview">
            <div className="wf-bootstrap-fields">
              <label className="setting-desc">
                {t("领域 id")}
                <input
                  className="input"
                  data-testid="wf-bootstrap-domain-id"
                  value={preview.domainId}
                  onChange={(e) => {
                    const domainId = e.target.value.trim().toLowerCase();
                    setPreview({
                      ...preview,
                      domainId,
                      bindings: preview.bindings.map((b) => ({ ...b, domain: domainId })),
                    });
                  }}
                />
              </label>
              <label className="setting-desc">
                {t("领域名称")}
                <input
                  className="input"
                  data-testid="wf-bootstrap-domain-title"
                  value={preview.domainTitle}
                  onChange={(e) => setPreview({ ...preview, domainTitle: e.target.value })}
                />
              </label>
            </div>

            <div className="wf-bootstrap-roles-head">
              <span className="setting-name">{t("角色（可编辑）")}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={addRole}>
                <Plus size={13} /> {t("添加角色")}
              </button>
            </div>
            <ul className="wf-bootstrap-roles">
              {preview.roles.map((role, i) => (
                <li key={`${role.id}-${i}`}>
                  <input
                    className="input"
                    aria-label={t("角色 id")}
                    value={role.id}
                    onChange={(e) => updateRole(i, { id: e.target.value.trim().toLowerCase() })}
                  />
                  <input
                    className="input"
                    aria-label={t("角色名称")}
                    value={role.title}
                    onChange={(e) => updateRole(i, { title: e.target.value })}
                  />
                  <button
                    type="button"
                    className="btn ghost"
                    aria-label={t("删除")}
                    onClick={() => removeRole(i)}
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>

            {suggestBindings ? (
              <div className="wf-route-matrix-wrap" data-testid="wf-bootstrap-bind-matrix">
                <table className="wf-route-matrix">
                  <thead>
                    <tr>
                      <th>{t("角色")}</th>
                      {difficulties.map((d) => (
                        <th key={d}>{t(d === "easy" ? "简单" : d === "hard" ? "困难" : "标准")}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.roles.map((role) => (
                      <tr key={role.id}>
                        <th scope="row">
                          {role.title}{" "}
                          <code className="wf-settings-tier-code">{role.id}</code>
                        </th>
                        {difficulties.map((diff) => (
                          <td key={diff}>
                            <ModelRouteSelect
                              value={cellModel(role.id, diff)}
                              routes={routes}
                              ariaLabel={`${role.id}@${diff}`}
                              onChange={(v) => setCellModels(role.id, diff, v)}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {preview.notice ? <p className="setting-desc muted">{t(preview.notice)}</p> : null}
          </div>
        ) : null}

        {error ? <p className="setting-desc error">{error}</p> : null}

        <div className="modal-actions">
          <button type="button" className="btn ghost" disabled={applying} onClick={onClose}>
            {t("取消")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="wf-bootstrap-apply"
            disabled={!preview || applying}
            onClick={() => void apply()}
          >
            {applying ? "…" : t("应用进草稿")}
          </button>
        </div>
      </div>
    </div>
  );
}
