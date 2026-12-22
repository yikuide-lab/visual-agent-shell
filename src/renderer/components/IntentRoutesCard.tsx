import { useEffect, useMemo, useState } from "react";
import { Compass, Trash2 } from "lucide-react";
import { useStore } from "../store";
import {
  defaultIntentRouteProfiles,
  sanitizeIntentRouteProfile,
  sanitizeIntentRouteSettings,
  type IntentRouteProfile,
} from "../../shared/intent-routes";
import { DIFFICULTY_TIERS, type WorkflowModelRoute } from "../../shared/workflow-settings";
import { CollapsibleCard } from "./CollapsibleCard";
import { useTranslation } from "../i18n";

/**
 * 设置页：意图档案 → domain×difficulty×role（接 routeBindings）。
 */
export function IntentRoutesCard() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const bridge = useStore((s) => s.bridge);
  const updateSettings = useStore((s) => s.updateSettings);
  const intent = settings?.intentRoutes ?? sanitizeIntentRouteSettings(undefined);
  const profiles = intent.profiles?.length ? intent.profiles : defaultIntentRouteProfiles();
  const classifier = intent.classifier;

  const [draftId, setDraftId] = useState("");
  const [draftLabel, setDraftLabel] = useState("");
  const [draftDomain, setDraftDomain] = useState("general");
  const [draftDifficulty, setDraftDifficulty] = useState("standard");
  const [draftRole, setDraftRole] = useState("coding");
  const [draftKeywords, setDraftKeywords] = useState("");
  const [error, setError] = useState("");
  const [openaiRoutes, setOpenaiRoutes] = useState<WorkflowModelRoute[]>([]);

  useEffect(() => {
    if (!bridge?.workflowModelRoutes) return;
    let cancelled = false;
    void bridge.workflowModelRoutes().then((r) => {
      if (cancelled) return;
      setOpenaiRoutes((r.routes ?? []).filter((x) => x.kind === "openai-compatible"));
    });
    return () => {
      cancelled = true;
    };
  }, [bridge, settings?.providers]);

  const summary = useMemo(() => {
    const active = intent.activeIntentId
      ? t(profiles.find((p) => p.id === intent.activeIntentId)?.label ?? intent.activeIntentId)
      : t("未固定");
    const jev = classifier?.enabled
      ? ` · ${t("JEV 分类开")}`
      : "";
    return t("{0} 档 · 默认 {1}{2}")
      .replace("{0}", String(profiles.filter((p) => p.enabled !== false).length))
      .replace("{1}", String(active))
      .replace("{2}", `${intent.autoDetect ? ` · ${t("关键词探测开")}` : ""}${jev}`);
  }, [classifier?.enabled, intent.activeIntentId, intent.autoDetect, profiles, t]);

  const save = (next: typeof intent): void => {
    void updateSettings({ intentRoutes: sanitizeIntentRouteSettings(next) });
  };

  const addProfile = (): void => {
    const keywords = draftKeywords
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const p = sanitizeIntentRouteProfile({
      id: draftId.trim().toLowerCase(),
      label: draftLabel.trim() || undefined,
      domain: draftDomain.trim() || "general",
      difficulty: draftDifficulty,
      role: draftRole.trim() || "coding",
      keywords,
    });
    if (!p) {
      setError(t("意图 id 须小写字母开头，并填写领域/角色"));
      return;
    }
    if (profiles.some((x) => x.id === p.id)) {
      setError(t("意图 id 已存在"));
      return;
    }
    setError("");
    save({ ...intent, profiles: [...profiles, p] });
    setDraftId("");
    setDraftLabel("");
    setDraftKeywords("");
  };

  return (
    <div data-testid="intent-routes-card">
    <CollapsibleCard
      icon={Compass}
      title={t("意图与难度分流")}
      defaultOpen={false}
      desc={t("为每个意图指定领域、难度与角色，再经路由绑定选择模型。可在输入栏手动点选意图，也可开启关键词自动探测。")}
      summary={summary}
    >
      <div className="intent-routes-panel" data-testid="intent-routes-panel">
        <label className="provider-enabled" data-testid="intent-auto-detect">
          <input
            type="checkbox"
            className="switch"
            checked={intent.autoDetect === true}
            onChange={(e) => save({ ...intent, profiles, autoDetect: e.target.checked || undefined })}
          />
          {t("发送前按关键词猜测意图（手动点选优先）")}
        </label>

        <div className="intent-jev-block" data-testid="intent-jev-classifier">
          <label className="provider-enabled">
            <input
              type="checkbox"
              className="switch"
              checked={classifier?.enabled === true}
              onChange={(e) => {
                const enabled = e.target.checked;
                save({
                  ...intent,
                  profiles,
                  classifier: {
                    enabled,
                    model: classifier?.model || openaiRoutes[0]?.value || "",
                    ...(classifier?.fallbackKeywords === false
                      ? { fallbackKeywords: false }
                      : {}),
                  },
                });
              }}
            />
            {t("启用 JEV 难度分类（OpenAI 兼容，含本地）")}
          </label>
          <p className="muted" style={{ margin: "4px 0 8px", fontSize: 12 }}>
            {t("发送前用小模型将问题分为 easy/standard/hard，再经路由绑定选择模型；失败可回落关键词。")}
          </p>
          <select
            className="select"
            data-testid="intent-jev-model"
            disabled={classifier?.enabled !== true}
            value={classifier?.model || ""}
            aria-label={t("JEV 分类模型")}
            onChange={(e) => {
              save({
                ...intent,
                profiles,
                classifier: {
                  enabled: classifier?.enabled === true,
                  model: e.target.value,
                  ...(classifier?.fallbackKeywords === false
                    ? { fallbackKeywords: false }
                    : {}),
                },
              });
            }}
          >
            <option value="">{t("选择 OpenAI 兼容模型…")}</option>
            {openaiRoutes.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
          <label className="provider-enabled" style={{ marginTop: 8 }}>
            <input
              type="checkbox"
              className="switch"
              checked={classifier?.fallbackKeywords !== false}
              disabled={classifier?.enabled !== true}
              onChange={(e) => {
                save({
                  ...intent,
                  profiles,
                  classifier: {
                    enabled: classifier?.enabled === true,
                    model: classifier?.model || "",
                    ...(e.target.checked ? {} : { fallbackKeywords: false }),
                  },
                });
              }}
            />
            {t("JEV 失败时回落关键词探测")}
          </label>
        </div>

        <ul className="intent-routes-list">
          {profiles.map((p) => (
            <IntentProfileRow
              key={p.id}
              profile={p}
              active={intent.activeIntentId === p.id}
              onActivate={() =>
                save({
                  ...intent,
                  profiles,
                  activeIntentId: intent.activeIntentId === p.id ? undefined : p.id,
                })
              }
              onChange={(next) => {
                save({
                  ...intent,
                  profiles: profiles.map((x) => (x.id === p.id ? next : x)),
                });
              }}
              onRemove={() => {
                const nextProfiles = profiles.filter((x) => x.id !== p.id);
                const next = { ...intent, profiles: nextProfiles };
                if (next.activeIntentId === p.id) delete next.activeIntentId;
                save(next);
              }}
            />
          ))}
        </ul>

        <div className="intent-route-add">
          <div className="intent-route-add-row">
            <input
              className="input input-mono"
              placeholder={t("意图 id（如 triage）")}
              value={draftId}
              data-testid="intent-draft-id"
              onChange={(e) => setDraftId(e.target.value)}
            />
            <input
              className="input"
              placeholder={t("显示名（可选）")}
              value={draftLabel}
              onChange={(e) => setDraftLabel(e.target.value)}
            />
          </div>
          <div className="intent-route-add-row">
            <input
              className="input input-mono"
              placeholder={t("领域")}
              value={draftDomain}
              onChange={(e) => setDraftDomain(e.target.value)}
            />
            <select
              className="select"
              value={draftDifficulty}
              aria-label={t("难度")}
              onChange={(e) => setDraftDifficulty(e.target.value)}
            >
              {DIFFICULTY_TIERS.map((tier) => (
                <option key={tier} value={tier}>
                  {tier === "easy" ? t("简单") : tier === "hard" ? t("困难") : t("标准")}
                </option>
              ))}
            </select>
            <input
              className="input input-mono"
              placeholder={t("角色")}
              value={draftRole}
              onChange={(e) => setDraftRole(e.target.value)}
            />
          </div>
          <input
            className="input"
            placeholder={t("关键词（逗号分隔，可选）")}
            value={draftKeywords}
            onChange={(e) => setDraftKeywords(e.target.value)}
          />
          <button type="button" className="btn btn-ghost" data-testid="intent-add" onClick={addProfile}>
            {t("+ 添加意图档案")}
          </button>
          {error ? (
            <p className="error" data-testid="intent-error">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </CollapsibleCard>
    </div>
  );
}

function IntentProfileRow({
  profile,
  active,
  onActivate,
  onChange,
  onRemove,
}: {
  profile: IntentRouteProfile;
  active: boolean;
  onActivate: () => void;
  onChange: (next: IntentRouteProfile) => void;
  onRemove: () => void;
}) {
  const t = useTranslation();
  const enabled = profile.enabled !== false;
  return (
    <li
      className={`intent-route-row${active ? " active" : ""}${enabled ? "" : " disabled"}`}
      data-testid={`intent-profile-${profile.id}`}
    >
      <button
        type="button"
        className={`btn btn-ghost btn-sm intent-route-active${active ? " on" : ""}`}
        title={active ? t("取消默认意图") : t("设为默认意图")}
        onClick={onActivate}
      >
        {t(profile.label ?? profile.id)}
      </button>
      <code className="setting-code">
        {profile.domain}@{profile.difficulty}@{profile.role}
      </code>
      <span className="muted intent-route-kw">
        {(profile.keywords ?? []).slice(0, 4).join(", ") || t("无关键词")}
      </span>
      <label className="provider-enabled" title={enabled ? t("启用中（点击禁用）") : t("禁用中（点击启用）")}>
        <input
          type="checkbox"
          className="switch"
          checked={enabled}
          onChange={(e) => {
            const next = { ...profile };
            if (e.target.checked) delete next.enabled;
            else next.enabled = false;
            onChange(next);
          }}
        />
      </label>
      <button type="button" className="btn btn-ghost btn-icon" title={t("删除意图档案")} onClick={onRemove}>
        <Trash2 size={12} />
      </button>
    </li>
  );
}
