import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Globe,
  RefreshCw,
  Sparkles,
  Star,
  Waypoints,
} from "lucide-react";
import { useStore } from "../store";
import {
  physicalBindingFingerprint,
  routeBindingKey,
  type WorkflowModelRoute,
  type WorkflowRouteBinding,
  type WorkflowSettings,
} from "../../shared/workflow-settings";
import {
  rolesForDomain,
  type CatalogRole,
  type WorkflowCatalogSnapshot,
} from "../../shared/workflow-catalog";
import { BindingModelsEditor } from "./BindingModelsEditor";
import { CollapsibleCard } from "./CollapsibleCard";
import { DomainBindWizardModal } from "./DomainBindWizardModal";
import { DomainBootstrapAiModal } from "./DomainBootstrapAiModal";
import { useTranslation } from "../i18n";
import { migrateCapabilityBindingsToRouteBindings } from "../../shared/workflow-settings";

/**
 * 设置页：目录刷新 + 领域×难度×角色 → 模型绑定（矩阵展示）。
 */
export function WorkflowRouteBindingsCard({
  draft,
  setDraft,
  routes,
  onRefreshPhysical,
}: {
  draft: WorkflowSettings;
  setDraft: (next: WorkflowSettings) => void;
  routes: WorkflowModelRoute[];
  onRefreshPhysical: () => void | Promise<void>;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const notify = useStore((s) => s.notify);
  const modelProfiles = useStore((s) => s.settings?.modelProfiles);
  const activeSchemeId = modelProfiles?.activeId;
  const activeSchemeLabel = activeSchemeId
    ? modelProfiles?.profiles?.find((p) => p.id === activeSchemeId)?.label || activeSchemeId
    : undefined;

  const [catalog, setCatalog] = useState<WorkflowCatalogSnapshot | null>(null);
  const [catalogMeta, setCatalogMeta] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [bootstrapOpen, setBootstrapOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState("");
  const [domainOpen, setDomainOpen] = useState<Record<string, boolean>>({});
  /** 展开编辑的格：domain@difficulty@role */
  const [editingKey, setEditingKey] = useState<string | null>(null);

  const [bindDomain, setBindDomain] = useState("general");
  const [bindDifficulty, setBindDifficulty] = useState("standard");
  const [bindRole, setBindRole] = useState("coding");
  const [bindModel, setBindModel] = useState("");

  const isDomainOpen = (domainId: string) => domainOpen[domainId] !== false;
  const toggleDomain = (domainId: string) => {
    setDomainOpen((prev) => ({ ...prev, [domainId]: prev[domainId] === false }));
  };

  const loadCatalog = useCallback(async () => {
    if (!bridge?.workflowCatalogGet) return;
    const res = await bridge.workflowCatalogGet();
    setCatalog(res.catalog);
    setCatalogMeta(
      t("目录来源 {0} · {1} 领域 · {2} 难度 · {3} 角色")
        .replace("{0}", String(res.source))
        .replace("{1}", String(res.catalog.domains.length))
        .replace("{2}", String(res.catalog.difficulties.length))
        .replace("{3}", String(res.catalog.roles.length)),
    );
  }, [bridge, t]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if ((draft.routeBindings?.length ?? 0) > 0) return;
    if ((draft.capabilityBindings?.length ?? 0) === 0) return;
    setDraft({
      ...draft,
      routeBindings: migrateCapabilityBindingsToRouteBindings(draft.capabilityBindings ?? []),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅在首次空 routeBindings 时迁
  }, []);

  const bindings = useMemo(() => draft.routeBindings ?? [], [draft.routeBindings]);
  const difficulties = catalog?.difficulties ?? [
    { id: "easy", title: "简单", rank: 10 },
    { id: "standard", title: "标准", rank: 20 },
    { id: "hard", title: "困难", rank: 30 },
  ];
  const domains = useMemo(() => catalog?.domains ?? [], [catalog]);

  const bindingMap = useMemo(() => {
    const map = new Map<string, { index: number; binding: WorkflowRouteBinding }>();
    bindings.forEach((binding, index) => {
      map.set(routeBindingKey(binding.domain, binding.difficulty, binding.role), {
        index,
        binding,
      });
    });
    return map;
  }, [bindings]);

  /** 有绑定或目录里有角色的领域 */
  const matrixDomains = useMemo(() => {
    const ids = new Set<string>();
    for (const d of domains) ids.add(d.id);
    for (const b of bindings) ids.add(b.domain || "general");
    const list = [...ids];
    list.sort((a, b) => a.localeCompare(b));
    return list;
  }, [domains, bindings]);

  const rolesFor = useCallback(
    (domainId: string): CatalogRole[] => {
      if (catalog) return rolesForDomain(catalog, domainId);
      const fromBindings = [
        ...new Set(
          bindings.filter((b) => (b.domain || "general") === domainId).map((b) => b.role),
        ),
      ];
      return fromBindings.map((id) => ({ id, title: id }));
    },
    [catalog, bindings],
  );

  const roleOptsAdvanced = useMemo(() => {
    if (!catalog) return [{ id: "coding", title: "编码" }];
    return rolesForDomain(catalog, bindDomain || "general");
  }, [catalog, bindDomain]);

  const refreshFromAwf = async () => {
    if (!bridge?.workflowCatalogRefresh) return;
    setRefreshing(true);
    try {
      const res = await bridge.workflowCatalogRefresh();
      setCatalog(res.catalog);
      setCatalogMeta(
        (res.ok ? t("已从 AWF 刷新") : t("刷新失败，已回落本地")) +
          ` · ${res.source}` +
          (res.error ? ` · ${res.error}` : ""),
      );
      if (!res.ok) notify("warning", res.error ?? t("AWF 目录刷新失败"));
      else notify("info", t("已从 AWF 拉取公共目录"));
    } finally {
      setRefreshing(false);
    }
  };

  const upsertCell = (
    domain: string,
    difficulty: string,
    role: string,
    models: string[],
  ) => {
    const key = routeBindingKey(domain, difficulty, role);
    const existing = bindingMap.get(key);
    if (existing) {
      if (models.length === 0) {
        const next = bindings.filter((_, i) => i !== existing.index);
        setDraft({ ...draft, routeBindings: next });
        return;
      }
      const next = [...bindings];
      next[existing.index] = { ...existing.binding, models };
      setDraft({ ...draft, routeBindings: next });
      return;
    }
    if (models.length === 0) return;
    setDraft({
      ...draft,
      routeBindings: [...bindings, { domain, difficulty, role, models }],
      defaultDomain: draft.defaultDomain || domain,
      defaultRole: draft.defaultRole || role,
    });
  };

  const addBinding = () => {
    const domain = bindDomain.trim() || "general";
    const difficulty = bindDifficulty.trim() || "standard";
    const role = bindRole.trim();
    const model = bindModel.trim();
    if (!role || !model.includes("/")) {
      setError(t("请选择领域、难度、角色与模型"));
      return;
    }
    const key = routeBindingKey(domain, difficulty, role);
    if (bindings.some((b) => routeBindingKey(b.domain, b.difficulty, b.role) === key)) {
      setError(t("该 领域×难度×角色 已存在绑定"));
      return;
    }
    setError("");
    setDraft({
      ...draft,
      routeBindings: [...bindings, { domain, difficulty, role, models: [model] }],
      defaultDomain: draft.defaultDomain || domain,
      defaultRole: draft.defaultRole || role,
    });
    setDomainOpen((prev) => ({ ...prev, [domain]: true }));
  };

  const defaultRole = draft.defaultRole || draft.defaultCapability || "coding";
  const defaultDomain = draft.defaultDomain || "general";
  const defaultRoleOpts = useMemo(() => {
    if (!catalog) return [{ id: "coding", title: "编码" }];
    return rolesForDomain(catalog, defaultDomain);
  }, [catalog, defaultDomain]);

  return (
    <>
      <CollapsibleCard
        icon={Waypoints}
        title={t("领域 × 难度 × 角色 → 模型")}
        desc={t(
          "行是角色，列是难度；格内为该主键绑定的有序模型。改动写入草稿，需点「保存工作流设置」才会生效。",
        )}
        summary={t("{0} 条绑定 · 默认 {1}/{2}")
          .replace("{0}", String(bindings.length))
          .replace("{1}", String(defaultDomain))
          .replace("{2}", String(defaultRole))}
        aside={
          <>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="wf-domain-bootstrap"
              onClick={() => setBootstrapOpen(true)}
            >
              <Sparkles size={13} /> {t("AI 建立领域")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="wf-domain-bind-wizard"
              onClick={() => setWizardOpen(true)}
            >
              <Sparkles size={13} /> {t("为已有领域补绑定")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="wf-refresh-catalog-awf"
              disabled={refreshing}
              onClick={() => void refreshFromAwf()}
            >
              <RefreshCw size={13} /> {refreshing ? t("刷新中…") : t("从 AWF 刷新目录")}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="wf-refresh-physical-pwf"
              onClick={() => void onRefreshPhysical()}
            >
              <RefreshCw size={13} /> {t("刷新运行视图")}
            </button>
          </>
        }
      >
        {catalogMeta && (
          <p className="setting-desc" style={{ padding: "0 12px 4px" }} data-testid="wf-catalog-meta">
            {catalogMeta}
          </p>
        )}
        <p
          className="setting-desc"
          style={{ padding: "0 12px 8px" }}
          data-testid="wf-route-bindings-scheme-hint"
        >
          {t("绑定随模型方案一起保存与切换")}
          {activeSchemeLabel
            ? ` · ${t("当前模型方案：{0}").replace("{0}", activeSchemeLabel)}`
            : ` · ${t("无活动模型方案")}`}
        </p>

        <div className="setting-row wide">
          <div className="setting-label">
            <div className="setting-name">
              <span className="setting-icon">
                <Globe size={14} />
              </span>
              {t("默认领域")}
            </div>
            <div className="setting-desc">{t("步骤未写 domain 时使用。")}</div>
          </div>
          <div className="setting-control">
            <select
              className="input"
              data-testid="wf-default-domain"
              value={defaultDomain}
              onChange={(e) => setDraft({ ...draft, defaultDomain: e.target.value })}
            >
              {(domains.length ? domains : [{ id: "general", title: "通用" }]).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title} ({d.id})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="setting-row wide">
          <div className="setting-label">
            <div className="setting-name">
              <span className="setting-icon">
                <Star size={14} />
              </span>
              {t("默认角色")}
            </div>
            <div className="setting-desc">{t("步骤未写 role 时使用（旧 capability 读入视作 role）。")}</div>
          </div>
          <div className="setting-control">
            <select
              className="input"
              data-testid="wf-default-role"
              value={defaultRole}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  defaultRole: e.target.value,
                  defaultCapability: e.target.value,
                  defaultBias: e.target.value,
                })
              }
            >
              {defaultRoleOpts.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title} ({r.id})
                </option>
              ))}
            </select>
          </div>
        </div>

        {matrixDomains.length === 0 ||
        (bindings.length === 0 && matrixDomains.every((id) => rolesFor(id).length === 0)) ? (
          <div className="wf-route-empty" data-testid="wf-route-bind-empty">
            <p className="setting-desc">
              {t("尚无路由绑定。可用「AI 建立领域」一句话生成领域、角色与建议绑定。")}
            </p>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setBootstrapOpen(true)}
            >
              <Sparkles size={13} /> {t("AI 建立领域")}
            </button>
          </div>
        ) : (
          <div className="wf-settings-tier-groups" data-testid="wf-route-bind-groups">
            {matrixDomains.map((domainId) => {
              const open = isDomainOpen(domainId);
              const domainTitle =
                domains.find((d) => d.id === domainId)?.title ?? domainId;
              const roles = [...rolesFor(domainId)];
              // 绑定里有、目录里没有的角色也要显示
              const roleIds = new Set(roles.map((r) => r.id));
              for (const b of bindings) {
                if ((b.domain || "general") === domainId && !roleIds.has(b.role)) {
                  roles.push({ id: b.role, title: b.role });
                  roleIds.add(b.role);
                }
              }
              const boundCount = bindings.filter(
                (b) => (b.domain || "general") === domainId && b.models.length > 0,
              ).length;

              return (
                <section
                  key={domainId}
                  className={`wf-settings-tier-group${open ? "" : " is-collapsed"}`}
                  data-testid={`wf-bind-domain-${domainId}`}
                >
                  <button
                    type="button"
                    className="wf-settings-tier-head"
                    data-testid={`wf-bind-domain-toggle-${domainId}`}
                    aria-expanded={open}
                    title={open ? t("卷起面板") : t("展开面板")}
                    onClick={() => toggleDomain(domainId)}
                  >
                    <span className="wf-settings-tier-chev" aria-hidden>
                      {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </span>
                    <span className="wf-settings-tier-title">
                      {t("领域")} {domainTitle}{" "}
                      <code className="wf-settings-tier-code">{domainId}</code>
                    </span>
                    <span className="wf-settings-tier-count">
                      {t("{0} 条").replace("{0}", String(boundCount))}
                    </span>
                  </button>
                  {open ? (
                    roles.length === 0 ? (
                      <p className="setting-desc wf-settings-tier-empty">
                        {t("该领域暂无角色；可用「AI 建立领域」补充。")}
                      </p>
                    ) : (
                      <div className="wf-route-matrix-wrap" data-testid={`wf-route-matrix-${domainId}`}>
                        <table className="wf-route-matrix">
                          <thead>
                            <tr>
                              <th>{t("角色")}</th>
                              {difficulties.map((d) => (
                                <th key={d.id}>
                                  {d.title}
                                  <code className="wf-settings-tier-code">{d.id}</code>
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {roles.map((role) => (
                              <tr key={role.id}>
                                <th scope="row">
                                  <span className="wf-route-matrix-role-title">{role.title}</span>
                                  <code className="wf-settings-tier-code">{role.id}</code>
                                </th>
                                {difficulties.map((diff) => {
                                  const key = routeBindingKey(domainId, diff.id, role.id);
                                  const hit = bindingMap.get(key);
                                  const models = hit?.binding.models ?? [];
                                  const isEditing = editingKey === key;
                                  return (
                                    <td
                                      key={diff.id}
                                      className={models.length ? "has-bind" : "is-empty"}
                                      data-testid={`wf-bind-cell-${key}`}
                                    >
                                      {isEditing ? (
                                        <div className="wf-route-matrix-editor">
                                          <BindingModelsEditor
                                            models={models}
                                            routes={routes}
                                            ariaPrefix={`${role.id}@${diff.id}`}
                                            onChange={(next) =>
                                              upsertCell(domainId, diff.id, role.id, next)
                                            }
                                          />
                                          <button
                                            type="button"
                                            className="btn btn-ghost btn-sm"
                                            onClick={() => setEditingKey(null)}
                                          >
                                            {t("收起")}
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          className="wf-route-matrix-cell-btn"
                                          onClick={() => setEditingKey(key)}
                                          title={t("编辑模型绑定")}
                                        >
                                          {models.length > 0 ? (
                                            <span className="wf-route-matrix-models">
                                              {models.map((m) => {
                                                const known =
                                                  m.startsWith("group:") ||
                                                  routes.some((r) => r.value === m);
                                                return (
                                                  <code
                                                    key={m}
                                                    className={
                                                      known ? undefined : "wf-route-matrix-unknown"
                                                    }
                                                    title={
                                                      known
                                                        ? m
                                                        : t("{0}（未知路由）").replace("{0}", m)
                                                    }
                                                  >
                                                    {known
                                                      ? m
                                                      : `${m}${t("（未知路由）")}`}
                                                  </code>
                                                );
                                              })}
                                            </span>
                                          ) : (
                                            <span className="muted">{t("未绑定")}</span>
                                          )}
                                        </button>
                                      )}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )
                  ) : null}
                </section>
              );
            })}
          </div>
        )}

        <details
          className="wf-route-advanced"
          open={advancedOpen}
          onToggle={(e) => setAdvancedOpen((e.target as HTMLDetailsElement).open)}
          data-testid="wf-route-advanced"
        >
          <summary>{t("高级：添加空白绑定")}</summary>
          <div className="wf-settings-bind-add" style={{ padding: "8px 12px 12px" }}>
            <select
              className="input"
              data-testid="wf-bind-domain"
              value={bindDomain}
              onChange={(e) => setBindDomain(e.target.value)}
            >
              {(domains.length ? domains : [{ id: "general", title: "通用" }]).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
            <select
              className="input"
              data-testid="wf-bind-difficulty"
              value={bindDifficulty}
              onChange={(e) => setBindDifficulty(e.target.value)}
            >
              {difficulties.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
            <select
              className="input"
              data-testid="wf-bind-role"
              value={bindRole}
              onChange={(e) => setBindRole(e.target.value)}
            >
              {roleOptsAdvanced.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title} ({r.id})
                </option>
              ))}
            </select>
            <select
              className="input"
              data-testid="wf-bind-model"
              value={bindModel}
              onChange={(e) => setBindModel(e.target.value)}
            >
              <option value="">{t("选择模型…")}</option>
              {routes.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="wf-bind-add"
              onClick={addBinding}
            >
              {t("添加绑定")}
            </button>
          </div>
          {error && (
            <p className="setting-desc error" style={{ padding: "0 12px 8px" }}>
              {error}
            </p>
          )}
        </details>

        <p className="setting-desc muted" style={{ padding: "0 12px 8px" }}>
          {t("指纹")} {physicalBindingFingerprint(draft).slice(0, 48)}…
        </p>
      </CollapsibleCard>

      {wizardOpen && (
        <DomainBindWizardModal
          open={wizardOpen}
          onClose={() => setWizardOpen(false)}
          catalog={
            catalog
              ? {
                  fetchedAt: catalog.fetchedAt,
                  source: catalog.source === "merged" ? "awf" : catalog.source,
                  domains: catalog.domains,
                }
              : null
          }
          existing={bindings.map((b) => ({
            capability: b.role,
            difficulty: (b.difficulty === "easy" || b.difficulty === "hard"
              ? b.difficulty
              : "standard") as "easy" | "standard" | "hard",
            models: b.models,
          }))}
          existingRouteBindings={draft.routeBindings}
          onApply={(next) => {
            setDraft({
              ...draft,
              routeBindings: next.routeBindings,
              capabilityBindings: next.capabilityBindings,
            });
            setWizardOpen(false);
            notify("info", t("已将领域建议写入草稿绑定；请保存工作流设置以持久化。"));
          }}
        />
      )}

      {bootstrapOpen && (
        <DomainBootstrapAiModal
          open={bootstrapOpen}
          routes={routes}
          draft={draft}
          setDraft={setDraft}
          onClose={() => setBootstrapOpen(false)}
          onCatalogChanged={() => void loadCatalog()}
        />
      )}
    </>
  );
}
