import { useMemo, useState } from "react";
import { Gift, Search } from "lucide-react";
import { useTranslation } from "../i18n";
import type { Settings } from "../../shared/settings";
import {
  applyFreeMarks,
  clearFreeMark,
  listFreeModels,
  scanFreeModels,
  setModelUsagePriority,
  type FreeModelCandidate,
  type FreeModelSeekReason,
} from "../../shared/free-model-seeker";

function reasonLabel(t: (s: string) => string, r: FreeModelSeekReason): string {
  if (r === "marked") return t("已标记");
  if (r === "id-heuristic") return t("ID 启发式");
  return t("套餐备注");
}

/**
 * 免费模型搜索面板（settings.ui.freeModelSeeker 开启时挂于「模型与套餐」底部）。
 * 扫描不写盘；须用户勾选后点「标记为免费」。
 */
export function FreeModelSeekerPanel({
  settings,
  updateSettings,
}: {
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
}) {
  const t = useTranslation();
  const providers = useMemo(() => settings.providers ?? {}, [settings.providers]);
  const [candidates, setCandidates] = useState<FreeModelCandidate[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const marked = useMemo(() => listFreeModels(providers), [providers]);

  const keyOf = (providerId: string, modelId: string): string => `${providerId}\0${modelId}`;

  const saveProviders = (next: typeof providers): void => {
    void updateSettings({ providers: next });
  };

  const onScan = (): void => {
    const found = scanFreeModels(providers);
    setCandidates(found);
    // 默认勾选尚未标记的启发式命中
    const next = new Set<string>();
    for (const c of found) {
      if (!c.alreadyMarked) next.add(keyOf(c.providerId, c.modelId));
    }
    setSelected(next);
  };

  const toggle = (c: FreeModelCandidate): void => {
    const k = keyOf(c.providerId, c.modelId);
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  };

  const onApply = (): void => {
    if (!candidates || selected.size === 0) return;
    const marks = candidates
      .filter((c) => selected.has(keyOf(c.providerId, c.modelId)) && !c.alreadyMarked)
      .map((c) => ({ providerId: c.providerId, modelId: c.modelId }));
    if (marks.length === 0) return;
    const next = applyFreeMarks(providers, marks);
    saveProviders(next);
    setCandidates(scanFreeModels(next));
    setSelected(new Set());
  };

  const onClear = (providerId: string, modelId: string): void => {
    const next = clearFreeMark(providers, providerId, modelId);
    saveProviders(next);
    if (candidates) setCandidates(scanFreeModels(next));
  };

  const onPriority = (providerId: string, modelId: string, raw: string): void => {
    const priority = raw ? Number(raw) : undefined;
    saveProviders(setModelUsagePriority(providers, providerId, modelId, priority));
  };

  const emptyHint =
    Object.keys(providers).length === 0
      ? t("请先在上方添加套餐并配置模型，再扫描免费候选。")
      : t("暂无已标记的免费模型。可先扫描候选，勾选后点「标记为免费」。");

  return (
    <div className="free-model-seeker" data-testid="free-model-seeker">
      <h3 className="settings-group-title">
        <Gift size={14} />
        {t("免费模型搜索")}
      </h3>
      <p className="settings-hint">
        {t("扫描本机已配置套餐中的免费候选；须点「标记为免费」才会写入 priceTier。优先级复用模型 P1–P5。")}{" "}
        {t("P5 最优先，P1 最低（空为中性）")}
      </p>

      <div className="free-model-seeker-toolbar">
        <button type="button" className="btn btn-primary" onClick={onScan} data-testid="free-model-seeker-scan">
          <Search size={14} />
          {t("扫描免费候选")}
        </button>
        {candidates && candidates.length > 0 && (
          <button
            type="button"
            className="btn btn-ghost"
            disabled={selected.size === 0}
            onClick={onApply}
            data-testid="free-model-seeker-apply"
          >
            {t("标记为免费")}
            {selected.size > 0 ? ` (${selected.size})` : ""}
          </button>
        )}
      </div>

      {candidates && (
        <div className="free-model-seeker-scan" data-testid="free-model-seeker-candidates">
          {candidates.length === 0 ? (
            <p className="muted">{t("未发现免费候选。可检查模型 ID 是否含 free/trial，或在套餐备注写明免费档。")}</p>
          ) : (
            <table className="free-model-seeker-table">
              <thead>
                <tr>
                  <th />
                  <th>{t("套餐")}</th>
                  <th>{t("模型")}</th>
                  <th>{t("原因")}</th>
                  <th>{t("额度说明")}</th>
                  <th>{t("文档")}</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c) => {
                  const k = keyOf(c.providerId, c.modelId);
                  return (
                    <tr key={k} className={c.alreadyMarked ? "is-marked" : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          checked={c.alreadyMarked || selected.has(k)}
                          disabled={c.alreadyMarked}
                          onChange={() => toggle(c)}
                          aria-label={`${c.providerName} ${c.modelId}`}
                        />
                      </td>
                      <td>{c.providerName}</td>
                      <td>
                        <code>{c.modelId}</code>
                      </td>
                      <td className="free-model-seeker-reasons">
                        {c.reasons.map((r) => reasonLabel(t, r)).join(" · ")}
                      </td>
                      <td className="free-model-seeker-quota">
                        {c.quotaSummary || c.quotaNote ? (
                          <>
                            {c.quotaSummary && <div>{c.quotaSummary}</div>}
                            {c.quotaNote && <div className="muted">{c.quotaNote}</div>}
                          </>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        {c.docUrl ? (
                          <a href={c.docUrl} target="_blank" rel="noreferrer">
                            {t("文档 ↗")}
                          </a>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      <h4 className="free-model-seeker-subtitle">{t("已标记免费模型")}</h4>
      {marked.length === 0 ? (
        <p className="muted">{emptyHint}</p>
      ) : (
        <table className="free-model-seeker-table" data-testid="free-model-seeker-marked">
          <thead>
            <tr>
              <th>{t("套餐")}</th>
              <th>{t("模型")}</th>
              <th>{t("额度说明")}</th>
              <th>{t("优先级")}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {marked.map((m) => (
              <tr key={`${m.providerId}\0${m.modelId}`}>
                <td>{m.providerName}</td>
                <td>
                  <code>{m.modelId}</code>
                </td>
                <td className="free-model-seeker-quota">
                  {m.quotaSummary || m.quotaNote ? (
                    <>
                      {m.quotaSummary && <div>{m.quotaSummary}</div>}
                      {m.quotaNote && <div className="muted">{m.quotaNote}</div>}
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td>
                  <select
                    className="select provider-model-priority"
                    aria-label={t("模型优先级")}
                    title={t("1–5，越大越优先；空为中性")}
                    value={m.usagePriority ?? ""}
                    onChange={(ev) => onPriority(m.providerId, m.modelId, ev.target.value)}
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
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => onClear(m.providerId, m.modelId)}
                  >
                    {t("取消免费标记")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
