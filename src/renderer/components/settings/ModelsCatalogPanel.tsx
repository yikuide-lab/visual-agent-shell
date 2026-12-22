import { useMemo, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import { useTranslation } from "../../i18n";
import {
  CATALOG_PRICE_TIERS,
  filterCatalogModels,
  listCatalogModels,
  patchCatalogModelEntry,
  type CatalogModelRow,
} from "../../../shared/provider-models-catalog";
import {
  knownModelContextWindow,
  type PriceTier,
  type ProviderEntry,
  type ProviderModelInfo,
} from "../../../shared/providers";

export function ModelsCatalogPanel({
  providers,
  onSaveEntry,
  onOpenProviderDetail,
}: {
  providers: Record<string, ProviderEntry>;
  onSaveEntry: (entry: ProviderEntry) => void;
  /** 跳到套餐注册表并展开该套餐（可选高亮模型行） */
  onOpenProviderDetail: (providerId: string, modelId?: string) => void;
}) {
  const t = useTranslation();
  const [query, setQuery] = useState("");
  const [providerFilter, setProviderFilter] = useState("");
  const [availableOnly, setAvailableOnly] = useState(true);

  const allRows = useMemo(() => listCatalogModels(providers), [providers]);
  const providerOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of allRows) map.set(r.providerId, r.providerName);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [allRows]);

  const rows = useMemo(
    () =>
      filterCatalogModels(allRows, {
        query,
        providerId: providerFilter || undefined,
        availableOnly,
      }),
    [allRows, query, providerFilter, availableOnly],
  );

  const patch = (row: CatalogModelRow, mutate: (info: ProviderModelInfo) => ProviderModelInfo) => {
    const entry = providers[row.providerId];
    if (!entry) return;
    const next = patchCatalogModelEntry(entry, row.modelId, mutate);
    onSaveEntry(
      next.source === "builtin" ? { ...next, builtinModified: true } : next,
    );
  };

  return (
    <div className="models-catalog" data-testid="models-catalog">
      <h3 className="settings-group-title">{t("全部可用模型")}</h3>
      <p className="settings-hint">
        {t("跨套餐汇总；行内可改启用、优先级、价格档与上下文。Key / 价表 / 额度等请点「详配」跳到套餐。")}
      </p>

      <div className="models-catalog-toolbar">
        <label className="models-catalog-search">
          <Search size={14} aria-hidden />
          <input
            className="input"
            data-testid="models-catalog-search"
            placeholder={t("搜索模型 / 套餐…")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          className="select"
          data-testid="models-catalog-provider-filter"
          aria-label={t("按套餐筛选")}
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
        >
          <option value="">{t("全部套餐")}</option>
          {providerOptions.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <label className="provider-enabled" data-testid="models-catalog-available-only">
          <input
            type="checkbox"
            className="switch"
            checked={availableOnly}
            onChange={(e) => setAvailableOnly(e.target.checked)}
          />
          {t("仅可用")}
        </label>
        <span className="muted models-catalog-count" data-testid="models-catalog-count">
          {t("{n} 个模型").replace("{n}", String(rows.length))}
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="provider-empty" data-testid="models-catalog-empty">
          {allRows.length === 0
            ? t("暂无模型；请先在「接入与模型」添加套餐并获取模型。")
            : t("无匹配模型")}
        </div>
      ) : (
        <div className="models-catalog-table-wrap setting-card">
          <table className="models-catalog-table">
            <thead>
              <tr>
                <th>{t("启用")}</th>
                <th>{t("模型")}</th>
                <th>{t("套餐")}</th>
                <th>{t("价格档")}</th>
                <th>{t("优先级")}</th>
                <th>{t("上下文")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const info = row.info;
                const modelOn = row.modelEnabled;
                const disabledRow = !row.providerEnabled || !modelOn;
                return (
                  <tr
                    key={row.route}
                    className={disabledRow ? "is-dim" : undefined}
                    data-testid={`models-catalog-row-${row.providerId}-${row.modelId}`}
                  >
                    <td>
                      <label
                        className="provider-model-enabled"
                        title={
                          !row.providerEnabled
                            ? t("套餐已禁用")
                            : modelOn
                              ? t("启用中（点击禁用）")
                              : t("禁用中（点击启用）")
                        }
                      >
                        <input
                          type="checkbox"
                          className="switch"
                          data-testid={`models-catalog-enabled-${row.providerId}-${row.modelId}`}
                          checked={modelOn}
                          disabled={!row.providerEnabled}
                          onChange={(ev) => {
                            patch(row, (prev) => {
                              const next = { ...prev };
                              if (ev.target.checked) delete next.enabled;
                              else next.enabled = false;
                              return next;
                            });
                          }}
                        />
                      </label>
                    </td>
                    <td>
                      <code className="models-catalog-model-id" title={row.route}>
                        {row.modelId}
                      </code>
                      {row.isDefault ? (
                        <span className="models-catalog-badge muted">{t("默认")}</span>
                      ) : null}
                      {row.priceBrief ? (
                        <div className="muted models-catalog-price">{row.priceBrief}</div>
                      ) : null}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm models-catalog-provider-link"
                        data-testid={`models-catalog-provider-${row.providerId}-${row.modelId}`}
                        title={t("打开套餐详配")}
                        onClick={() => onOpenProviderDetail(row.providerId, row.modelId)}
                      >
                        {row.providerName}
                        {!row.providerEnabled ? ` · ${t("禁用中")}` : ""}
                      </button>
                    </td>
                    <td>
                      <select
                        className="select models-catalog-tier"
                        data-testid={`models-catalog-tier-${row.providerId}-${row.modelId}`}
                        aria-label={t("价格档")}
                        value={info.priceTier ?? ""}
                        onChange={(ev) => {
                          const raw = ev.target.value;
                          patch(row, (prev) => {
                            const next = { ...prev };
                            if (!raw) delete next.priceTier;
                            else next.priceTier = raw as PriceTier;
                            return next;
                          });
                        }}
                      >
                        <option value="">{t("价格档")}</option>
                        {CATALOG_PRICE_TIERS.map((tier) => (
                          <option key={tier} value={tier}>
                            {tier}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        className="select provider-model-priority"
                        data-testid={`models-catalog-priority-${row.providerId}-${row.modelId}`}
                        aria-label={t("模型优先级")}
                        value={info.usagePriority ?? ""}
                        onChange={(ev) => {
                          const raw = ev.target.value;
                          patch(row, (prev) => {
                            const next = { ...prev };
                            if (!raw) delete next.usagePriority;
                            else next.usagePriority = Number(raw);
                            return next;
                          });
                        }}
                      >
                        <option value="">{t("优先级")}</option>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <option key={n} value={n}>
                            P{n}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        type="number"
                        className="input provider-model-context-input"
                        data-testid={`models-catalog-context-${row.providerId}-${row.modelId}`}
                        min={1}
                        step={1000}
                        placeholder={String(
                          knownModelContextWindow(row.modelId) ?? "tokens",
                        )}
                        title={t("模型上下文窗口")}
                        value={info.limit?.context ?? ""}
                        onChange={(ev) => {
                          const raw = ev.target.value.trim();
                          patch(row, (prev) => {
                            const limit = { ...(prev.limit ?? {}) };
                            if (!raw) delete limit.context;
                            else {
                              const n = Math.round(Number(raw));
                              if (!Number.isFinite(n) || n <= 0) return prev;
                              limit.context = n;
                            }
                            const next = { ...prev };
                            if (Object.keys(limit).length > 0) next.limit = limit;
                            else delete next.limit;
                            return next;
                          });
                        }}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        data-testid={`models-catalog-detail-${row.providerId}-${row.modelId}`}
                        title={t("在套餐中详配（Key、价表、额度等）")}
                        onClick={() => onOpenProviderDetail(row.providerId, row.modelId)}
                      >
                        <ExternalLink size={12} /> {t("详配")}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
