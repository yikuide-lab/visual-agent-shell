import { useCallback, useMemo, useState } from "react";
import { Sparkles, Tags } from "lucide-react";
import { useStore } from "../store";
import { CAPABILITY_PRESETS } from "../../shared/workflow-settings";
import {
  applyCapabilitySuggestions,
  assertNoForbiddenKeys,
  buildModelCapabilityAssistPayload,
  listModelCapabilityRows,
  suggestAllModelCapabilities,
  type ModelCapabilityRow,
} from "../../shared/model-capability-suggest";
import { CollapsibleCard } from "./CollapsibleCard";
import { useTranslation } from "../i18n";

/**
 * 模型能力标签表：人工编辑 + AI/规则批量建议（不进路由主键）。
 */
export function ModelCapabilityTagsPanel() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const notify = useStore((s) => s.notify);

  const providers = settings?.providers ?? {};
  const [draftRows, setDraftRows] = useState<ModelCapabilityRow[] | null>(null);
  const rows = draftRows ?? listModelCapabilityRows(providers);

  const dirty = draftRows !== null;

  const syncFromSettings = useCallback(() => {
    setDraftRows(null);
  }, []);

  const onSuggest = () => {
    const suggested = suggestAllModelCapabilities(providers);
    const payload = buildModelCapabilityAssistPayload(suggested);
    const forbidden = assertNoForbiddenKeys(payload);
    if (forbidden.length) {
      notify("error", t("能力打标载荷含禁传字段，已中止"));
      return;
    }
    setDraftRows(suggested);
    notify("info", t("已生成能力标签建议（规则/AI）；确认后写入设置"));
  };

  const onSave = async () => {
    if (!draftRows) return;
    const nextProviders = applyCapabilitySuggestions(providers, draftRows, "user");
    await updateSettings({ providers: nextProviders });
    setDraftRows(null);
    notify("info", t("模型能力标签已保存"));
  };

  const tagOptions = useMemo(() => [...CAPABILITY_PRESETS], []);

  const toggleTag = (route: string, tag: string) => {
    setDraftRows((prev) => {
      const base = prev ?? listModelCapabilityRows(providers);
      return base.map((r) => {
        if (r.route !== route) return r;
        const has = r.capabilities.includes(tag);
        const capabilities = has
          ? r.capabilities.filter((c) => c !== tag)
          : [...r.capabilities, tag];
        return { ...r, capabilities, capabilitiesSource: "user" as const };
      });
    });
  };

  return (
    <CollapsibleCard
      icon={Tags}
      title={t("模型能力标签")}
      desc={t("能力是模型属性（多标签），用于过滤与建议；路由主键为领域×难度×角色。")}
      summary={t("{0} 个模型").replace("{0}", String(rows.length))}
      aside={
        <>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="model-cap-suggest"
            onClick={onSuggest}
          >
            <Sparkles size={13} /> {t("AI/规则打标")}
          </button>
          {dirty && (
            <>
              <button type="button" className="btn btn-ghost btn-sm" onClick={syncFromSettings}>
                {t("放弃")}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="model-cap-save"
                onClick={() => void onSave()}
              >
                {t("保存标签")}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="model-cap-table-wrap" data-testid="model-cap-table">
        <table className="model-cap-table">
          <thead>
            <tr>
              <th>{t("Provider")}</th>
              <th>{t("模型")}</th>
              <th>{t("延迟档")}</th>
              <th>{t("能力标签")}</th>
              <th>{t("来源")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="muted">
                  {t("无启用模型")}
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.route}>
                  <td>{r.providerName}</td>
                  <td>
                    <code>{r.modelId}</code>
                  </td>
                  <td>{r.cls}</td>
                  <td>
                    <div className="model-cap-tags">
                      {tagOptions.map((tag) => {
                        const on = r.capabilities.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            className={`model-cap-tag${on ? " is-on" : ""}`}
                            data-testid={`model-cap-tag-${r.route}-${tag}`}
                            onClick={() => toggleTag(r.route, tag)}
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>
                  </td>
                  <td className="muted">{r.capabilitiesSource ?? "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </CollapsibleCard>
  );
}
