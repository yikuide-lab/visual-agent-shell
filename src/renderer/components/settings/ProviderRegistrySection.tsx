import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  Link2,
  Plus,
  Radar,
  RefreshCw,
  Timer,
  Trash2,
  X,
} from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import type { Settings } from "../../../shared/settings";
import {
  PROVIDER_TEMPLATES,
  entryFromTemplate,
  findProviderTemplate,
  isMagpieProviderTemplateId,
  knownModelContextWindow,
  newProviderApiKeyId,
  normalizeProviderApiKeys,
  withProviderApiKeys,
  type PlanUsageIntent,
  type ProviderApiKeySlot,
  type ProviderEntry,
  type ProviderKind,
  type ProviderPlan,
} from "../../../shared/providers";
import { MAGPIE_HOME_URL } from "../../../shared/magpie-gateway";
import {
  formatModelPricingBrief,
  resolvePricingCatalog,
} from "../../../shared/model-pricing";
import {
  applyModelProfile,
  captureModelProfile,
  isModelProfileEnabled,
  sanitizeModelProfilesSettings,
  setModelProfileEnabled,
  slugifyProfileId,
  upsertModelProfile,
  type ModelSchemeProfile,
} from "../../../shared/model-profiles";
import {
  FIRST_TOKEN_TIMEOUT_PRESETS_MS,
  ROUTE_GROUP_STRATEGIES,
  sanitizeRouteGroup,
  sanitizeRouteGroups,
  type ContextPolicy,
  type OnRateLimitPolicy,
  type RouteGroup,
  type RouteGroupIntentCondition,
  type RouteGroupStrategy,
  type SessionStickiness,
} from "../../../shared/route-groups";
import { normalizeWorkflowSettings } from "../../../shared/workflow-settings";
import { FreeModelSeekerPanel } from "../FreeModelSeekerPanel";
import { kernelVisual } from "../KernelChips";
import { ModelsCatalogPanel } from "./ModelsCatalogPanel";
import {
  DraftArea,
  DraftFlushCtx,
  DraftInput,
  SettingRow,
  dateInputToMs,
  maskApiKey,
  msToDateInput,
  parseTagList,
  type DraftFlushApi,
  type DraftInputHandle,
  type ProvidersLeaveGate,
} from "./shared";

const PROVIDER_BINDINGS: {
  kernel: "claude" | "codex" | "gemini" | "qwen" | "pi";
  kind: ProviderKind | "*";
}[] = [
  { kernel: "claude", kind: "anthropic" },
  { kernel: "codex", kind: "openai-compatible" },
  { kernel: "qwen", kind: "openai-compatible" },
  { kernel: "gemini", kind: "openai-compatible" },
  { kernel: "pi", kind: "*" },
];

export function ProviderRegistry({
  settings,
  updateSettings,
  leaveGateRef,
}: {
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  /** 设置弹窗切页/关闭时读取：有未失焦草稿则提示保存 */
  leaveGateRef?: MutableRefObject<ProvidersLeaveGate | null>;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const providers = useMemo(() => settings.providers ?? {}, [settings.providers]);
  const entries = Object.values(providers);
  const [adding, setAdding] = useState(false);
  const [templateId, setTemplateId] = useState(PROVIDER_TEMPLATES[0].templateId);
  /** 主从：当前选中的套餐 id */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 详情分段：Keys / Models / Pricing / Plan */
  const [detailTab, setDetailTab] = useState<"keys" | "models" | "pricing" | "plan">("keys");
  /** 三层：接入与模型 / 路由 / 方案 */
  const [providersView, setProvidersView] = useState<"access" | "routing" | "profiles">("access");
  /** 接入层二级：套餐主从 | 全部模型 */
  const [accessMode, setAccessMode] = useState<"providers" | "catalog">("providers");
  /** 子页切换离开闸门 */
  const [viewLeavePending, setViewLeavePending] = useState<"access" | "routing" | "profiles" | null>(
    null,
  );
  /** 从汇总「详配」跳入时高亮模型行 */
  const [highlightModel, setHighlightModel] = useState<{
    providerId: string;
    modelId: string;
  } | null>(null);
  const draftApisRef = useRef(new Set<DraftFlushApi>());
  const [, setDraftDirtyTick] = useState(0);
  const draftFlush = useMemo<import("./shared").DraftFlushRegistry>(
    () => ({
      register: (api) => {
        draftApisRef.current.add(api);
        setDraftDirtyTick((n) => n + 1);
        return () => {
          draftApisRef.current.delete(api);
          setDraftDirtyTick((n) => n + 1);
        };
      },
      notify: () => setDraftDirtyTick((n) => n + 1),
    }),
    [],
  );
  /** 正在探测的条目 id */
  const [discoverBusy, setDiscoverBusy] = useState<string | null>(null);
  const [discoverError, setDiscoverError] = useState<Record<string, string>>({});
  /** entryId → 候选模型（勾选态） */
  const [discoverPick, setDiscoverPick] = useState<
    Record<string, { models: { id: string; name: string; contextWindow?: number; maxTokens?: number }[]; selected: Set<string> }>
  >({});
  /** `${entryId}:${keyId}` → 可用性检测中 / 结果 */
  const [keyProbeBusy, setKeyProbeBusy] = useState<string | null>(null);
  const [keyProbeResult, setKeyProbeResult] = useState<Record<string, { ok: boolean; text: string }>>({});
  /** 尚未写入 settings 的空 Key 草稿行（normalize 会丢掉空 key） */
  const [keyDrafts, setKeyDrafts] = useState<Record<string, ProviderApiKeySlot[]>>({});
  /** slotId → 已写入闪示 token（与 timeout 对账，避免过期清错行） */
  const [keySavedFlash, setKeySavedFlash] = useState<Record<string, number>>({});
  /** slotId → 是否明文显示 API Key（默认隐藏） */
  const [keyRevealed, setKeyRevealed] = useState<Record<string, boolean>>({});
  const [emptyKeyRevealed, setEmptyKeyRevealed] = useState(false);
  const keySecretRefs = useRef<Record<string, DraftInputHandle | null>>({});
  const emptyKeySecretRef = useRef<DraftInputHandle | null>(null);
  const [magpieProbeBusy, setMagpieProbeBusy] = useState(false);
  const [magpieProbeNote, setMagpieProbeNote] = useState<string | null>(null);
  const [pricingSyncBusy, setPricingSyncBusy] = useState<string | null>(null);
  const [pricingSyncNote, setPricingSyncNote] = useState<Record<string, string>>({});
  const [pricingAutoSyncNote, setPricingAutoSyncNote] = useState<string>("");

  const hostModelRoutes = useMemo(() => {
    const routes: string[] = [];
    for (const p of Object.values(providers)) {
      if (!p?.enabled) continue;
      for (const mid of Object.keys(p.models ?? {})) {
        if (p.models[mid]?.enabled === false) continue;
        routes.push(`${p.id}/${mid}`);
      }
    }
    return routes.slice(0, 80);
  }, [providers]);

  const save = (entry: ProviderEntry): void => {
    void updateSettings({ providers: { ...providers, [entry.id]: entry } });
  };
  const touch = (e: ProviderEntry): ProviderEntry => ({
    ...e,
    ...(e.source === "builtin" ? { builtinModified: true } : {}),
  });

  const runPricingSync = useCallback(
    async (
      e: ProviderEntry,
      opts: { forceLlmAssist?: boolean; quiet?: boolean } = {},
    ): Promise<void> => {
      if (!bridge?.providersSyncPricing) return;
      const catalog = resolvePricingCatalog(e);
      const effectiveUrl = e.options.pricingCatalogUrl?.trim() || catalog?.url || "";
      if (!effectiveUrl) return;
      setPricingSyncBusy(e.id);
      if (!opts.quiet) {
        setPricingSyncNote((prev) => {
          const next = { ...prev };
          delete next[e.id];
          return next;
        });
      }
      const assist = e.pricingAssist;
      const useLlm = assist?.enabled === true || opts.forceLlmAssist === true;
      try {
        const r = await bridge.providersSyncPricing({
          providerId: e.id,
          catalogUrl: effectiveUrl,
          useLlmAssist: useLlm,
          forceLlmAssist: opts.forceLlmAssist === true || assist?.forceLlm === true,
          ...(useLlm && assist?.model ? { assistModel: assist.model } : {}),
        });
        if (!r.ok) {
          if (!opts.quiet) {
            setPricingSyncNote((prev) => ({
              ...prev,
              [e.id]: r.error || t("同步失败"),
            }));
          }
          return;
        }
        save(touch({ ...e, models: r.models }));
        if (!opts.quiet) {
          const msg = t("已同步 {n} 个模型价格").replace("{n}", String(r.updated.length));
          setPricingSyncNote((prev) => ({
            ...prev,
            [e.id]: r.note ? `${msg}（${r.note}）` : msg,
          }));
        }
      } catch (err) {
        if (!opts.quiet) {
          setPricingSyncNote((prev) => ({
            ...prev,
            [e.id]: String((err as Error)?.message ?? err),
          }));
        }
      } finally {
        setPricingSyncBusy(null);
      }
    },
    // save/touch 随 providers 变；此处有意用最新闭包
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bridge, providers, t, updateSettings],
  );

  // 打开本页时节流自动同步价表（默认开）
  useEffect(() => {
    if (!bridge?.providersSyncPricing) return;
    let cancelled = false;
    void (async () => {
      const { listProvidersNeedingPricingAutoSync } = await import(
        "../../../shared/pricing-auto-sync"
      );
      const need = listProvidersNeedingPricingAutoSync(providers, {
        autoSyncEnabled: settings.ui.pricingAutoSync !== false,
      });
      if (cancelled || need.length === 0) return;
      setPricingAutoSyncNote(
        t("正在自动同步 {n} 个套餐价表…").replace("{n}", String(need.length)),
      );
      for (const e of need) {
        if (cancelled) break;
        await runPricingSync(e, { quiet: true });
      }
      if (!cancelled) {
        setPricingAutoSyncNote(
          t("已自动同步 {n} 个套餐价表").replace("{n}", String(need.length)),
        );
        window.setTimeout(() => setPricingAutoSyncNote(""), 4000);
      }
    })();
    return () => {
      cancelled = true;
    };
    // 仅挂载时跑一轮；providers 引用变化不反复拉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const remove = (id: string): void => {
    const next = { ...providers };
    delete next[id];
    void updateSettings({ providers: next });
  };
  const entryApiKeys = (e: ProviderEntry): ProviderApiKeySlot[] =>
    normalizeProviderApiKeys(e.options).apiKeys ?? [];

  const visibleApiKeys = (e: ProviderEntry): ProviderApiKeySlot[] => [
    ...entryApiKeys(e),
    ...(keyDrafts[e.id] ?? []),
  ];

  const flashKeySaved = (slotId: string): void => {
    const token = Date.now();
    setKeySavedFlash((prev) => ({ ...prev, [slotId]: token }));
    window.setTimeout(() => {
      setKeySavedFlash((prev) => {
        if (prev[slotId] !== token) return prev;
        const next = { ...prev };
        delete next[slotId];
        return next;
      });
    }, 2000);
  };

  const saveApiKeys = (
    e: ProviderEntry,
    apiKeys: ProviderApiKeySlot[],
    activeApiKeyId?: string,
    flashSlotId?: string,
  ): void => {
    const persisted = apiKeys.filter((s) => s.key.trim());
    const drafts = apiKeys.filter((s) => !s.key.trim());
    setKeyDrafts((prev) => {
      const next = { ...prev };
      if (drafts.length) next[e.id] = drafts;
      else delete next[e.id];
      return next;
    });
    save(touch(withProviderApiKeys(e, persisted, activeApiKeyId)));
    if (flashSlotId) flashKeySaved(flashSlotId);
  };

  /** 强制提交 secret DraftInput；有草稿时经 onCommit 落盘。返回 trim 后明文，空则 null。 */
  const commitSecretInput = (slot: ProviderApiKeySlot): string | null => {
    const handle = keySecretRefs.current[slot.id];
    const raw = (handle?.commit() ?? handle?.getValue() ?? slot.key).trim();
    return raw || null;
  };

  const probeApiKey = async (
    e: ProviderEntry,
    slot: ProviderApiKeySlot,
    apiKeyOverride?: string,
  ): Promise<void> => {
    const probeId = `${e.id}:${slot.id}`;
    const apiKey = (apiKeyOverride ?? slot.key).trim();
    if (!apiKey) {
      setKeyProbeResult((prev) => ({
        ...prev,
        [probeId]: { ok: false, text: t("请先填写 API Key") },
      }));
      return;
    }
    if (!bridge?.providersDiscoverModels) {
      setKeyProbeResult((prev) => ({
        ...prev,
        [probeId]: { ok: false, text: t("当前版本不支持模型探活") },
      }));
      return;
    }
    if (!e.options.baseURL?.trim()) {
      setKeyProbeResult((prev) => ({
        ...prev,
        [probeId]: { ok: false, text: t("请先填写 Base URL") },
      }));
      return;
    }
    setKeyProbeBusy(probeId);
    try {
      const result = await bridge.providersDiscoverModels({
        kind: e.kind,
        baseURL: e.options.baseURL,
        apiKey,
        useProxy: e.useProxy === true,
      });
      if (result.ok) {
        setKeyProbeResult((prev) => ({
          ...prev,
          [probeId]: {
            ok: true,
            text: t("可用（列出 {0} 个模型）").replace("{0}", String(result.models.length)),
          },
        }));
      } else {
        setKeyProbeResult((prev) => ({
          ...prev,
          [probeId]: { ok: false, text: result.error || t("检测失败") },
        }));
      }
    } catch (err) {
      setKeyProbeResult((prev) => ({
        ...prev,
        [probeId]: { ok: false, text: String((err as Error)?.message ?? err) },
      }));
    } finally {
      setKeyProbeBusy(null);
    }
  };

  const fetchModels = async (e: ProviderEntry): Promise<void> => {
    if (!bridge?.providersDiscoverModels) {
      setDiscoverError((prev) => ({ ...prev, [e.id]: t("当前版本不支持模型探活") }));
      return;
    }
    setDiscoverBusy(e.id);
    setDiscoverError((prev) => {
      const next = { ...prev };
      delete next[e.id];
      return next;
    });
    try {
      const result = await bridge.providersDiscoverModels({
        kind: e.kind,
        baseURL: e.options.baseURL,
        apiKey: normalizeProviderApiKeys(e.options).apiKey,
        useProxy: e.useProxy === true,
      });
      if (!result.ok) {
        setDiscoverError((prev) => ({ ...prev, [e.id]: result.error }));
        setDiscoverPick((prev) => {
          const next = { ...prev };
          delete next[e.id];
          return next;
        });
        return;
      }
      const existing = new Set(Object.keys(e.models));
      const selected = new Set(
        result.models.filter((m) => !existing.has(m.id)).map((m) => m.id),
      );
      // 若全部已存在，默认全选以便用户可重新确认
      if (selected.size === 0) {
        for (const m of result.models) selected.add(m.id);
      }
      setDiscoverPick((prev) => ({
        ...prev,
        [e.id]: { models: result.models, selected },
      }));
    } catch (err) {
      setDiscoverError((prev) => ({ ...prev, [e.id]: String((err as Error)?.message ?? err) }));
    } finally {
      setDiscoverBusy(null);
    }
  };
  const adoptModels = (e: ProviderEntry): void => {
    const pick = discoverPick[e.id];
    if (!pick || pick.selected.size === 0) return;
    const models = { ...e.models };
    for (const m of pick.models) {
      if (!pick.selected.has(m.id)) continue;
      const prev = models[m.id] ?? {};
      // 上下文窗口：API 返回值优先覆盖；API 未给时仅在未手填的情况下回落到常见型号兜底表
      const context = m.contextWindow ?? prev.limit?.context ?? knownModelContextWindow(m.id);
      models[m.id] = {
        ...prev,
        ...(context || m.maxTokens
          ? {
              limit: {
                ...(prev.limit ?? {}),
                ...(context ? { context } : {}),
                ...(m.maxTokens ? { output: m.maxTokens } : {}),
              },
            }
          : {}),
      };
    }
    const ids = Object.keys(models);
    save(touch({ ...e, models, defaultModelId: e.defaultModelId && models[e.defaultModelId] ? e.defaultModelId : ids[0] }));
    setDiscoverPick((prev) => {
      const next = { ...prev };
      delete next[e.id];
      return next;
    });
  };
  const addFromTemplate = async (): Promise<void> => {
    const tp = findProviderTemplate(templateId);
    if (!tp) return;
    let overrides: { baseURL?: string; apiKey?: string } | undefined;
    if (isMagpieProviderTemplateId(tp.templateId) && bridge?.providersMagpieProbe) {
      setMagpieProbeBusy(true);
      setMagpieProbeNote(null);
      try {
        const probed = await bridge.providersMagpieProbe();
        const baseURL =
          tp.kind === "anthropic" ? probed.anthropicBaseURL : probed.openaiBaseURL;
        overrides = {
          baseURL,
          apiKey: probed.suggestedApiKey || tp.defaultApiKey,
        };
        if (probed.ok) {
          setMagpieProbeNote(
            t("已检测到 Magpie{version}").replace(
              "{version}",
              probed.version ? ` ${probed.version}` : "",
            ),
          );
        } else {
          setMagpieProbeNote(
            `${t("未检测到运行中的 Magpie")}：${probed.error}。${t("已按默认地址添加，请先启动 Magpie 再拉取模型。")}`,
          );
        }
      } catch (err) {
        setMagpieProbeNote(String((err as Error)?.message ?? err));
      } finally {
        setMagpieProbeBusy(false);
      }
    }
    save(entryFromTemplate(tp, overrides));
    setSelectedId(`builtin:${tp.templateId}`);
    setAdding(false);
  };

  const probeMagpieNow = async (): Promise<void> => {
    if (!bridge?.providersMagpieProbe) {
      setMagpieProbeNote(t("当前环境不支持 Magpie 探测"));
      return;
    }
    setMagpieProbeBusy(true);
    setMagpieProbeNote(null);
    try {
      const probed = await bridge.providersMagpieProbe();
      if (probed.ok) {
        setMagpieProbeNote(
          `${t("已检测到 Magpie{version}").replace(
            "{version}",
            probed.version ? ` ${probed.version}` : "",
          )} · ${probed.openaiBaseURL}`,
        );
      } else {
        setMagpieProbeNote(`${t("未检测到运行中的 Magpie")}：${probed.error}`);
      }
    } catch (err) {
      setMagpieProbeNote(String((err as Error)?.message ?? err));
    } finally {
      setMagpieProbeBusy(false);
    }
  };
  const addCustom = (): void => {
    const id = `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const entry: ProviderEntry = {
      id,
      name: t("自定义 Provider"),
      kind: "openai-compatible",
      enabled: true,
      source: "custom",
      options: { baseURL: "" },
      models: {},
    };
    save(entry);
    setSelectedId(id);
    setAdding(false);
  };
  /** 套餐（时间大师）：undefined 表示清除整个 plan */
  const savePlan = (e: ProviderEntry, plan: ProviderPlan | undefined): void => {
    save(touch({ ...e, plan }));
  };

  const selectedTemplate = findProviderTemplate(templateId);

  const hasDiscoverPending = Object.values(discoverPick).some((p) => p.selected.size > 0);
  const hasKeyDraftPending = Object.values(keyDrafts).some((slots) =>
    slots.some((s) => Boolean(s.key.trim()) || Boolean(keySecretRefs.current[s.id]?.isDirty?.())),
  );

  const isLeaveDirty = useCallback((): boolean => {
    for (const api of draftApisRef.current) {
      if (api.isDirty()) return true;
    }
    if (hasDiscoverPending) return true;
    if (hasKeyDraftPending) return true;
    return false;
  }, [hasDiscoverPending, hasKeyDraftPending]);

  const saveLeaveDrafts = useCallback((): boolean => {
    for (const api of [...draftApisRef.current]) {
      if (!api.commit()) return false;
    }
    // 空 Key 草稿行：有明文则经 commit 已落盘；清掉空壳
    setKeyDrafts({});
    return true;
  }, []);

  const discardLeaveDrafts = useCallback((): void => {
    for (const api of [...draftApisRef.current]) api.discard();
    setKeyDrafts({});
    setDiscoverPick({});
  }, []);

  useEffect(() => {
    if (!leaveGateRef) return;
    leaveGateRef.current = {
      isDirty: isLeaveDirty,
      save: saveLeaveDrafts,
      discard: discardLeaveDrafts,
    };
    return () => {
      leaveGateRef.current = null;
    };
  }, [leaveGateRef, isLeaveDirty, saveLeaveDrafts, discardLeaveDrafts]);

  useEffect(() => {
    if (!highlightModel || providersView !== "access" || accessMode !== "providers") return;
    const { providerId, modelId } = highlightModel;
    const testId = `provider-model-row-${providerId}-${modelId}`;
    const row = document.querySelector(`[data-testid=${JSON.stringify(testId)}]`);
    const entryEl = document.getElementById(`provider-entry-${providerId}`);
    (row ?? entryEl)?.scrollIntoView({ behavior: "smooth", block: "center" });
    const timer = window.setTimeout(() => setHighlightModel(null), 2400);
    return () => window.clearTimeout(timer);
  }, [highlightModel, providersView, accessMode, selectedId]);

  // 列表变化时保持选中；无选中则选第一条
  useEffect(() => {
    if (entries.length === 0) {
      if (selectedId) setSelectedId(null);
      return;
    }
    if (!selectedId || !providers[selectedId]) {
      setSelectedId(entries[0]!.id);
    }
  }, [entries, providers, selectedId]);

  const requestProvidersView = (next: "access" | "routing" | "profiles"): void => {
    if (next === providersView) return;
    if (isLeaveDirty()) {
      setViewLeavePending(next);
      return;
    }
    setProvidersView(next);
  };

  const resolveViewLeave = (action: "save" | "discard" | "cancel"): void => {
    if (!viewLeavePending) return;
    if (action === "cancel") {
      setViewLeavePending(null);
      return;
    }
    if (action === "discard") discardLeaveDrafts();
    else if (saveLeaveDrafts() === false) return;
    const next = viewLeavePending;
    setViewLeavePending(null);
    setProvidersView(next);
  };

  const openProviderDetail = (providerId: string, modelId?: string): void => {
    setProvidersView("access");
    setAccessMode("providers");
    setSelectedId(providerId);
    setDetailTab(modelId ? "models" : "keys");
    if (modelId) setHighlightModel({ providerId, modelId });
    else setHighlightModel(null);
  };

  return (
    <DraftFlushCtx.Provider value={draftFlush}>

      <div className="providers-subtabs" data-testid="providers-subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          className={`providers-subtab${providersView === "access" ? " active" : ""}`}
          aria-selected={providersView === "access"}
          data-testid="providers-subtab-registry"
          onClick={() => requestProvidersView("access")}
        >
          {t("接入与模型")}
        </button>
        <button
          type="button"
          role="tab"
          className={`providers-subtab${providersView === "routing" ? " active" : ""}`}
          aria-selected={providersView === "routing"}
          data-testid="providers-subtab-routing"
          onClick={() => requestProvidersView("routing")}
        >
          {t("路由")}
        </button>
        <button
          type="button"
          role="tab"
          className={`providers-subtab${providersView === "profiles" ? " active" : ""}`}
          aria-selected={providersView === "profiles"}
          data-testid="providers-subtab-profiles"
          onClick={() => requestProvidersView("profiles")}
        >
          {t("场景方案")}
        </button>
      </div>

      {viewLeavePending ? (
        <div className="providers-view-leave" data-testid="providers-view-leave" role="dialog">
          <p>{t("有未保存的改动")}</p>
          <div className="providers-view-leave-actions">
            <button type="button" className="btn" data-testid="providers-view-leave-save" onClick={() => resolveViewLeave("save")}>
              {t("保存")}
            </button>
            <button type="button" className="btn btn-ghost" data-testid="providers-view-leave-discard" onClick={() => resolveViewLeave("discard")}>
              {t("放弃")}
            </button>
            <button type="button" className="btn btn-ghost" data-testid="providers-view-leave-cancel" onClick={() => resolveViewLeave("cancel")}>
              {t("取消")}
            </button>
          </div>
        </div>
      ) : null}

      {providersView === "access" ? (
      <>
      <div className="providers-access-toolbar" data-testid="providers-access-toolbar">
        <div className="providers-access-modes" role="tablist" aria-label={t("接入与模型")}>
          <button
            type="button"
            role="tab"
            className={`providers-access-mode${accessMode === "providers" ? " active" : ""}`}
            aria-selected={accessMode === "providers"}
            data-testid="providers-subtab-access-providers"
            onClick={() => setAccessMode("providers")}
          >
            {t("套餐")}
          </button>
          <button
            type="button"
            role="tab"
            className={`providers-access-mode${accessMode === "catalog" ? " active" : ""}`}
            aria-selected={accessMode === "catalog"}
            data-testid="providers-subtab-catalog"
            onClick={() => setAccessMode("catalog")}
          >
            {t("全部模型")}
          </button>
        </div>
        <label
          className="provider-enabled"
          data-testid="providers-pricing-auto-sync"
          title={t("打开本页时自动同步超过 12 小时未更新的公开价表")}
        >
          <input
            type="checkbox"
            className="switch"
            checked={settings.ui.pricingAutoSync !== false}
            onChange={(ev) =>
              void updateSettings({
                ui: { ...settings.ui, pricingAutoSync: ev.target.checked },
              })
            }
          />
          {t("自动同步价表")}
        </label>
        {pricingAutoSyncNote ? (
          <span className="muted" data-testid="providers-pricing-auto-sync-note">
            {pricingAutoSyncNote}
          </span>
        ) : null}
      </div>

      {accessMode === "catalog" ? (
        <ModelsCatalogPanel
          providers={providers}
          onSaveEntry={save}
          onOpenProviderDetail={openProviderDetail}
        />
      ) : null}

      {accessMode === "providers" ? (
      <>
      <p className="settings-hint">
        {t("左侧选择套餐，右侧分段编辑密钥、模型、价表与额度。流量规则请到「路由」。")}
      </p>
      <div className="providers-master" data-testid="providers-master">
        <div className="providers-list-pane">
          <div className="providers-list-label muted">
            {t("套餐（{n}）").replace("{n}", String(entries.length))}
          </div>
          <div className="setting-card providers-list-card">

        {entries.length === 0 && (
          <div className="provider-empty">{t("暂无套餐；从下方模板添加或自定义。")}</div>
        )}
        {entries.map((e) => (
          <div
            key={e.id}
            id={`provider-entry-${e.id}`}
            className={`provider-entry provider-list-row${
              selectedId === e.id ? " is-selected" : ""
            }${highlightModel?.providerId === e.id ? " is-catalog-focus" : ""}`}
            data-testid={`provider-entry-${e.id}`}
            role="button"
            tabIndex={0}
            onClick={() => {
              setSelectedId(e.id);
            }}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                setSelectedId(e.id);
              }
            }}
          >
            <div className="provider-head">
              <span className={`provider-kind k-${e.kind === "anthropic" ? "plan" : "api"}`}>
                {e.kind === "anthropic" ? "Anthropic" : t("OpenAI 兼容")}
              </span>
              <span className="provider-list-name" title={e.id}>
                {t(e.name)}
              </span>
              {e.builtinModified && (
                <span className="provider-modified" title={t("内置条目已被编辑（模板保留，可删除后重新添加）")}>
                  {t("已修改")}
                </span>
              )}
              <label
                className="provider-enabled"
                data-testid={`provider-enabled-${e.id}`}
                title={e.enabled ? t("启用中（点击禁用）") : t("禁用中（点击启用）")}
                aria-label={e.enabled ? t("启用中（点击禁用）") : t("禁用中（点击启用）")}
                onClick={(ev) => ev.stopPropagation()}
              >
                <input
                  type="checkbox"
                  className="switch"
                  checked={e.enabled}
                  onChange={(ev) => save({ ...e, enabled: ev.target.checked })}
                />
                {e.enabled ? t("启用中") : t("禁用中")}
              </label>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title={t("删除")}
                onClick={(ev) => {
                  ev.stopPropagation();
                  const next = { ...providers };
                  delete next[e.id];
                  void updateSettings({ providers: next });
                  if (selectedId === e.id) setSelectedId(null);
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
            <div className="provider-sub">
              <code title={e.options.baseURL}>{e.options.baseURL || t("未填 Base URL")}</code>
              <span className="muted">
                {Object.keys(e.models).length
                  ? t("{n} 个模型").replace("{n}", String(Object.keys(e.models).length))
                  : t("无模型")}
                {" · "}
                {(normalizeProviderApiKeys(e.options).apiKeys?.length ?? 0) > 0
                  ? t("已配置 Key")
                  : t("未配置 Key")}
              </span>
            </div>
            {(() => {
              const catalog = resolvePricingCatalog(e);
              if (!catalog?.planFeeNote) return null;
              return (
                <div className="provider-fee-note muted" data-testid={`provider-fee-note-${e.id}`}>
                  {catalog.planFeeNote}
                  {" · "}
                  <a href={catalog.url} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()}>
                    {t("公开价表")}
                  </a>
                </div>
              );
            })()}
          </div>
        ))}

          </div>
      <div className="provider-add">
        {!adding ? (
          <>
            <button className="btn btn-ghost" onClick={() => setAdding(true)}>
              {t("+ 从模板添加")}
            </button>
            <button className="btn btn-ghost" onClick={addCustom}>
              {t("+ 自定义")}
            </button>
          </>
        ) : (
          <div className="provider-add-form">
            <select className="select" value={templateId} onChange={(ev) => setTemplateId(ev.target.value)}>
              {PROVIDER_TEMPLATES.map((tp) => (
                <option key={tp.templateId} value={tp.templateId}>
                  {t(tp.name)}（{tp.kind === "anthropic" ? "Anthropic" : t("OpenAI 兼容")}）
                </option>
              ))}
            </select>
            {selectedTemplate && (
              <p className="provider-note">
                {selectedTemplate.baseURL}
                {selectedTemplate.builtinModelIds.length > 0
                  ? ` · ${t("模型：")}${selectedTemplate.builtinModelIds.join(" / ")}`
                  : isMagpieProviderTemplateId(selectedTemplate.templateId)
                    ? ` · ${t("模型列表请添加后「拉取远程模型」")}`
                    : ""}
                {selectedTemplate.keyHint ? ` · ${t(selectedTemplate.keyHint)}` : ""}
                {selectedTemplate.apiKeyManagementUrl && (
                  <>
                    {" · "}
                    <a href={selectedTemplate.apiKeyManagementUrl} target="_blank" rel="noreferrer">
                      {t("获取 Key ↗")}
                    </a>
                  </>
                )}
              </p>
            )}
            {isMagpieProviderTemplateId(selectedTemplate?.templateId) ? (
              <div className="provider-magpie-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={magpieProbeBusy}
                  onClick={() => void probeMagpieNow()}
                >
                  {magpieProbeBusy ? t("探测中…") : t("探测本机 Magpie")}
                </button>
                <a href={MAGPIE_HOME_URL} target="_blank" rel="noreferrer" className="muted small">
                  usemagpie.ai ↗
                </a>
              </div>
            ) : null}
            {magpieProbeNote ? <p className="muted small">{magpieProbeNote}</p> : null}
            <button
              className="btn btn-primary"
              disabled={magpieProbeBusy}
              onClick={() => void addFromTemplate()}
            >
              {t("添加")}
            </button>
            <button className="btn btn-ghost" onClick={() => setAdding(false)}>
              {t("取消")}
            </button>
          </div>
        )}
      </div>


        </div>
        <div className="providers-detail-pane">

        {(() => {
          const e = selectedId ? providers[selectedId] : undefined;
          if (!e) {
            return (
              <div className="providers-detail-empty muted" data-testid="providers-detail-empty">
                {t("选择左侧套餐以编辑 Key、模型、价表与额度")}
              </div>
            );
          }
          return (
            <div className="providers-detail" data-testid={`provider-detail-${e.id}`}>
              <div className="providers-detail-head">
                <DraftInput
                  className="input provider-name-input"
                  value={t(e.name)}
                  title={e.id}
                  onCommit={(v) => save(touch({ ...e, name: v }))}
                />
                <span className={`provider-kind k-${e.kind === "anthropic" ? "plan" : "api"}`}>
                  {e.kind === "anthropic" ? "Anthropic" : t("OpenAI 兼容")}
                </span>
              </div>
              <div className="providers-detail-tabs" role="tablist" data-testid="providers-detail-tabs">
                {(
                  [
                    ["keys", t("密钥")],
                    ["models", t("模型")],
                    ["pricing", t("价表")],
                    ["plan", t("额度")],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    className={`providers-detail-tab${detailTab === id ? " active" : ""}`}
                    aria-selected={detailTab === id}
                    data-testid={`providers-detail-tab-${id}`}
                    onClick={() => setDetailTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="provider-edit">
                {detailTab === "keys" ? (
                  <>

                <div className="provider-key-pool" data-testid={`provider-key-pool-${e.id}`}>
                  <div className="provider-key-pool-head">
                    <span className="provider-model-limits-title muted">
                      {t("API Key 套餐池（同一供应商可多 Key；勾选当前启用；Host LLM 遇 401/429 等自动换备用 Key）")}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      data-testid={`provider-key-add-${e.id}`}
                      onClick={() => {
                        const id = newProviderApiKeyId();
                        setKeyDrafts((prev) => ({
                          ...prev,
                          [e.id]: [...(prev[e.id] ?? []), { id, key: "", label: t("备用") }],
                        }));
                      }}
                    >
                      <Plus size={12} /> {t("添加 Key")}
                    </button>
                  </div>
                  <div className="setting-desc muted" data-testid={`provider-key-save-hint-${e.id}`}>
                    {t("修改后失焦或回车即保存到本机；也可点「保存」。无单独总保存按钮。点眼睛可查看明文；「检测有效性」会先保存再请求模型列表。")}
                  </div>
                  {visibleApiKeys(e).length === 0 ? (
                    <div className="provider-key-row">
                      <DraftInput
                        ref={emptyKeySecretRef}
                        className="input input-mono provider-key-secret"
                        type={emptyKeyRevealed ? "text" : "password"}
                        placeholder={t("API Key（明文存本机 settings.json）")}
                        value=""
                        onCommit={(v) => {
                          if (!v.trim()) return;
                          const id = newProviderApiKeyId();
                          saveApiKeys(e, [{ id, key: v.trim(), label: t("默认") }], id, id);
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        data-testid={`provider-key-reveal-empty-${e.id}`}
                        title={emptyKeyRevealed ? t("隐藏 API Key") : t("显示 API Key")}
                        aria-label={emptyKeyRevealed ? t("隐藏 API Key") : t("显示 API Key")}
                        aria-pressed={emptyKeyRevealed}
                        onClick={() => setEmptyKeyRevealed((v) => !v)}
                      >
                        {emptyKeyRevealed ? <EyeOff size={12} /> : <Eye size={12} />}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        data-testid={`provider-key-write-empty-${e.id}`}
                        title={t("将当前输入保存到本机")}
                        onClick={() => {
                          emptyKeySecretRef.current?.commit();
                        }}
                      >
                        {t("保存")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        data-testid={`provider-key-probe-empty-${e.id}`}
                        title={t("检测此 Key 是否可用（请求模型列表）")}
                        disabled={keyProbeBusy === `${e.id}:__empty__`}
                        onClick={() => {
                          const raw = (emptyKeySecretRef.current?.commit() ??
                            emptyKeySecretRef.current?.getValue() ??
                            "").trim();
                          if (!raw) {
                            setKeyProbeResult((prev) => ({
                              ...prev,
                              [`${e.id}:__empty__`]: { ok: false, text: t("请先填写 API Key") },
                            }));
                            return;
                          }
                          const id = newProviderApiKeyId();
                          saveApiKeys(e, [{ id, key: raw, label: t("默认") }], id, id);
                          void probeApiKey(e, { id, key: raw, label: t("默认") }, raw);
                        }}
                      >
                        {keyProbeBusy === `${e.id}:__empty__` ? (
                          t("检测中…")
                        ) : (
                          <>
                            <Radar size={12} /> {t("检测有效性")}
                          </>
                        )}
                      </button>
                      {keyProbeResult[`${e.id}:__empty__`] ? (
                        <span
                          className={`provider-key-probe ${keyProbeResult[`${e.id}:__empty__`]!.ok ? "ok" : "bad"}`}
                          data-testid={`provider-key-probe-result-empty-${e.id}`}
                        >
                          {keyProbeResult[`${e.id}:__empty__`]!.text}
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    visibleApiKeys(e).map((slot) => {
                      const probeId = `${e.id}:${slot.id}`;
                      const probe = keyProbeResult[probeId];
                      const persisted = entryApiKeys(e);
                      const active =
                        (normalizeProviderApiKeys(e.options).activeApiKeyId ?? persisted[0]?.id) ===
                        slot.id;
                      const savedFlash = keySavedFlash[slot.id] != null;
                      const revealed = keyRevealed[slot.id] === true;
                      return (
                        <div key={slot.id} className="provider-key-row" data-testid={`provider-key-${slot.id}`}>
                          <label className="provider-key-active" title={t("设为当前启用")}>
                            <input
                              type="radio"
                              name={`provider-active-key-${e.id}`}
                              checked={active && !!slot.key.trim()}
                              disabled={!slot.key.trim()}
                              onChange={() => saveApiKeys(e, visibleApiKeys(e), slot.id)}
                            />
                          </label>
                          <DraftInput
                            className="input provider-key-label"
                            placeholder={t("Key 备注")}
                            value={slot.label ?? ""}
                            onCommit={(v) => {
                              const slots = visibleApiKeys(e).map((s) =>
                                s.id === slot.id
                                  ? { ...s, label: v.trim() || undefined }
                                  : s,
                              );
                              saveApiKeys(e, slots, normalizeProviderApiKeys(e.options).activeApiKeyId);
                            }}
                          />
                          <DraftInput
                            ref={(h) => {
                              keySecretRefs.current[slot.id] = h;
                            }}
                            className="input input-mono provider-key-secret"
                            type={revealed ? "text" : "password"}
                            placeholder={slot.key ? maskApiKey(slot.key) : t("API Key")}
                            value={slot.key}
                            onCommit={(v) => {
                              const next = v.trim();
                              if (!next) return;
                              const slots = visibleApiKeys(e).map((s) =>
                                s.id === slot.id ? { ...s, key: next } : s,
                              );
                              const activeId =
                                normalizeProviderApiKeys(e.options).activeApiKeyId ?? slot.id;
                              saveApiKeys(e, slots, activeId, slot.id);
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            data-testid={`provider-key-reveal-${slot.id}`}
                            title={revealed ? t("隐藏 API Key") : t("显示 API Key")}
                            aria-label={revealed ? t("隐藏 API Key") : t("显示 API Key")}
                            aria-pressed={revealed}
                            onClick={() =>
                              setKeyRevealed((prev) => ({ ...prev, [slot.id]: !prev[slot.id] }))
                            }
                          >
                            {revealed ? <EyeOff size={12} /> : <Eye size={12} />}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title={t("将当前输入保存到本机")}
                            data-testid={`provider-key-write-${slot.id}`}
                            onClick={() => {
                              const raw = commitSecretInput(slot);
                              if (!raw) return;
                              // 无待提交草稿时 commit 不会走 onCommit，补闪示确认
                              if (raw === slot.key.trim()) flashKeySaved(slot.id);
                            }}
                          >
                            {t("保存")}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title={t("检测此 Key 是否可用（请求模型列表）")}
                            data-testid={`provider-key-probe-${slot.id}`}
                            disabled={keyProbeBusy === probeId}
                            onClick={() => {
                              const raw = commitSecretInput(slot);
                              void probeApiKey(e, slot, raw ?? undefined);
                            }}
                          >
                            {keyProbeBusy === probeId ? (
                              t("检测中…")
                            ) : (
                              <>
                                <Radar size={12} /> {t("检测有效性")}
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            title={t("删除此 Key")}
                            onClick={() => {
                              const slots = visibleApiKeys(e).filter((s) => s.id !== slot.id);
                              const activeId = normalizeProviderApiKeys(e.options).activeApiKeyId;
                              saveApiKeys(
                                e,
                                slots,
                                activeId === slot.id ? slots.find((s) => s.key.trim())?.id : activeId,
                              );
                              setKeyRevealed((prev) => {
                                if (!(slot.id in prev)) return prev;
                                const next = { ...prev };
                                delete next[slot.id];
                                return next;
                              });
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                          {savedFlash ? (
                            <span
                              className="provider-key-saved muted"
                              data-testid={`provider-key-saved-${slot.id}`}
                            >
                              {t("已保存")}
                            </span>
                          ) : null}
                          {probe && (
                            <span
                              className={`provider-key-probe ${probe.ok ? "ok" : "bad"}`}
                              data-testid={`provider-key-probe-result-${slot.id}`}
                            >
                              {probe.text}
                            </span>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
                <DraftInput
                  className="input input-mono"
                  placeholder={t("Base URL（https://…）")}
                  value={e.options.baseURL}
                  validate={(v) => !v.trim() || /^https?:\/\/.+/i.test(v.trim())}
                  errorText={t("Base URL 需以 http:// 或 https:// 开头（失焦/回车时保存）")}
                  onCommit={(v) => save(touch({ ...e, options: { ...e.options, baseURL: v.trim() } }))}
                />
                <label
                  className="provider-enabled"
                  title={t("仅该套餐的探活与 Host LLM 请求经「安全与数据」中的网络代理；默认直连")}
                  data-testid={`provider-use-proxy-${e.id}`}
                >
                  <input
                    type="checkbox"
                    className="switch"
                    checked={e.useProxy === true}
                    onChange={(ev) => {
                      const next = touch({ ...e });
                      if (ev.target.checked) next.useProxy = true;
                      else delete next.useProxy;
                      save(next);
                    }}
                  />
                  {t("经网络代理访问")}
                </label>
                {e.source === "custom" && (
                  <select
                    className="select"
                    value={e.kind}
                    onChange={(ev) => save({ ...e, kind: ev.target.value as ProviderKind })}
                  >
                    <option value="anthropic">{t("anthropic（→ Claude Code）")}</option>
                    <option value="openai-compatible">{t("openai-compatible（→ Codex / Qwen / Gemini）")}</option>
                  </select>
                )}
                  </>
                ) : null}
                {detailTab === "models" ? (
                  <>
<DraftArea
                  className="input input-mono provider-models"
                  rows={3}
                  placeholder={t("模型 ID（每行一个；第一个为默认）")}
                  value={Object.keys(e.models).join("\n")}
                  onCommit={(v) => {
                    const ids = v.split("\n").map((s) => s.trim()).filter(Boolean);
                    const models = Object.fromEntries(ids.map((m) => [m, e.models[m] ?? {}]));
                    save(touch({ ...e, models, defaultModelId: ids[0] }));
                  }}
                />
                {Object.keys(e.models).length > 0 && (
                  <div className="provider-model-limits">
                    <span className="provider-model-limits-title muted">{t("模型上下文窗口")}</span>
                    <span className="muted" data-testid="usage-priority-hint">
                      {t("P5 最优先，P1 最低（空为中性）")}
                    </span>
                    {Object.entries(e.models).map(([mid, info]) => {
                      const modelOn = info.enabled !== false;
                      return (
                      <div
                        key={mid}
                        className={`provider-model-limit-row ${modelOn ? "" : "disabled"}${
                          highlightModel?.providerId === e.id && highlightModel.modelId === mid
                            ? " is-catalog-highlight"
                            : ""
                        }`}
                        data-testid={`provider-model-row-${e.id}-${mid}`}
                      >
                        <label
                          className="provider-model-enabled"
                          title={modelOn ? t("启用中（点击禁用）") : t("禁用中（点击启用）")}
                          aria-label={modelOn ? t("启用中（点击禁用）") : t("禁用中（点击启用）")}
                        >
                          <input
                            type="checkbox"
                            className="switch"
                            data-testid={`provider-model-enabled-${e.id}-${mid}`}
                            checked={modelOn}
                            onChange={(ev) => {
                              const nextInfo = { ...info };
                              if (ev.target.checked) delete nextInfo.enabled;
                              else nextInfo.enabled = false;
                              const models = { ...e.models, [mid]: nextInfo };
                              let defaultModelId = e.defaultModelId;
                              // 禁用当前默认时，回落到第一个仍启用的模型
                              if (
                                !ev.target.checked &&
                                defaultModelId === mid
                              ) {
                                defaultModelId =
                                  Object.keys(models).find(
                                    (id) => id !== mid && models[id]?.enabled !== false,
                                  ) ?? defaultModelId;
                              }
                              save(touch({ ...e, models, defaultModelId }));
                            }}
                          />
                          {modelOn ? t("启用中") : t("禁用中")}
                        </label>
                        <code className="provider-model-limit-id" title={mid}>{mid}</code>
                        {formatModelPricingBrief(info.pricing) ? (
                          <span
                            className="provider-model-price muted"
                            data-testid={`provider-model-price-${e.id}-${mid}`}
                            title={t("公开标价（本地缓存，不作计费依据）")}
                          >
                            {formatModelPricingBrief(info.pricing)}
                            {info.priceTier ? ` · ${info.priceTier}` : ""}
                          </span>
                        ) : info.priceTier ? (
                          <span className="provider-model-price muted" title={t("价格档")}>
                            tier={info.priceTier}
                          </span>
                        ) : null}
                        <input
                          type="number"
                          className="input provider-model-context-input"
                          min={1}
                          step={1000}
                          placeholder={String(knownModelContextWindow(mid) ?? "tokens")}
                          title={t("模型上下文窗口")}
                          value={info.limit?.context ?? ""}
                          onChange={(ev) => {
                            const raw = ev.target.value.trim();
                            const limit = { ...(info.limit ?? {}) };
                            if (!raw) {
                              delete limit.context;
                            } else {
                              const n = Math.round(Number(raw));
                              if (!Number.isFinite(n) || n <= 0) return;
                              limit.context = n;
                            }
                            const nextInfo = { ...info };
                            if (Object.keys(limit).length > 0) nextInfo.limit = limit;
                            else delete nextInfo.limit;
                            save(touch({ ...e, models: { ...e.models, [mid]: nextInfo } }));
                          }}
                        />
                        <span className="muted">tokens</span>
                        <select
                          className="select provider-model-priority"
                          data-testid={`provider-model-priority-${e.id}-${mid}`}
                          aria-label={t("模型优先级")}
                          title={t("1–5，越大越优先；空为中性")}
                          value={info.usagePriority ?? ""}
                          onChange={(ev) => {
                            const raw = ev.target.value;
                            const nextInfo = { ...info };
                            if (!raw) delete nextInfo.usagePriority;
                            else nextInfo.usagePriority = Number(raw);
                            save(touch({ ...e, models: { ...e.models, [mid]: nextInfo } }));
                          }}
                        >
                          <option value="">{t("优先级")}</option>
                          {[1, 2, 3, 4, 5].map((n) => (
                            <option key={n} value={n}>
                              P{n}
                            </option>
                          ))}
                        </select>
                      </div>
                      );
                    })}
                  </div>
                )}
                <div className="provider-discover-bar">
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={discoverBusy === e.id || !e.options.baseURL?.trim()}
                    title={t("按 Base URL 探测 GET /models（API Key 可选）；勾选后写入上方列表")}
                    onClick={() => void fetchModels(e)}
                  >
                    {discoverBusy === e.id ? t("获取中…") : t("获取模型")}
                  </button>
                  <span className="muted">
                    {e.kind === "anthropic" ? "Anthropic /v1/models" : t("OpenAI 兼容 /models")}
                  </span>
                </div>
                  </>
                ) : null}
                {detailTab === "pricing" ? (
                  <>
{(() => {
                  const catalog = resolvePricingCatalog(e);
                  const effectiveUrl =
                    e.options.pricingCatalogUrl?.trim() || catalog?.url || "";
                  const canSync = !!effectiveUrl && !!bridge?.providersSyncPricing;
                  return (
                    <div
                      className="provider-pricing-sync"
                      data-testid={`provider-pricing-sync-${e.id}`}
                    >
                      <div className="provider-model-limits-title muted">{t("价表同步")}</div>
                      <div data-testid={`provider-pricing-url-${e.id}`}>
                        <DraftInput
                          className="input input-mono"
                          placeholder={
                            catalog?.url
                              ? catalog.url
                              : t("价表页面 URL（https://…）")
                          }
                          value={e.options.pricingCatalogUrl ?? ""}
                          validate={(v) => !v.trim() || /^https?:\/\/.+/i.test(v.trim())}
                          errorText={t("价表 URL 需以 http:// 或 https:// 开头")}
                          onCommit={(v) => {
                            const next = touch({ ...e, options: { ...e.options } });
                            const trimmed = v.trim();
                            if (trimmed) next.options.pricingCatalogUrl = trimmed.slice(0, 500);
                            else delete next.options.pricingCatalogUrl;
                            save(next);
                          }}
                        />
                      </div>
                      <div className="setting-desc muted">
                        {t(
                          "填写公开价表页；若为登录后可见的私有页，请先在浏览器登录，或改填可匿名访问的镜像后再同步。直解析失败时可开启 AI 辅助。",
                        )}
                      </div>
                      <div className="provider-discover-bar">
                        <label
                          className="provider-enabled"
                          data-testid={`provider-pricing-llm-${e.id}`}
                          title={t("规则解析不到单价时，用 Host LLM 从页面文本抽价（偏好会保存）")}
                        >
                          <input
                            type="checkbox"
                            className="switch"
                            checked={e.pricingAssist?.enabled === true}
                            onChange={(ev) => {
                              const next = touch({ ...e });
                              const assist = { ...(next.pricingAssist ?? {}) };
                              if (ev.target.checked) assist.enabled = true;
                              else delete assist.enabled;
                              if (Object.keys(assist).length) next.pricingAssist = assist;
                              else delete next.pricingAssist;
                              save(next);
                            }}
                          />
                          {t("AI 辅助解析")}
                        </label>
                        {e.pricingAssist?.enabled ? (
                          <>
                            <select
                              className="select"
                              data-testid={`provider-pricing-assist-model-${e.id}`}
                              aria-label={t("辅助解析模型")}
                              value={e.pricingAssist?.model ?? ""}
                              onChange={(ev) => {
                                const next = touch({ ...e });
                                const assist = {
                                  ...(next.pricingAssist ?? {}),
                                  enabled: true as const,
                                };
                                const v = ev.target.value.trim();
                                if (v) assist.model = v;
                                else delete assist.model;
                                next.pricingAssist = assist;
                                save(next);
                              }}
                            >
                              <option value="">{t("默认（analysis 路由）")}</option>
                              {hostModelRoutes.map((route) => (
                                <option key={route} value={route}>
                                  {route}
                                </option>
                              ))}
                            </select>
                            <label
                              className="provider-enabled"
                              data-testid={`provider-pricing-force-llm-${e.id}`}
                              title={t("即使规则已抽出单价也强制用 AI 重抽")}
                            >
                              <input
                                type="checkbox"
                                className="switch"
                                checked={e.pricingAssist?.forceLlm === true}
                                onChange={(ev) => {
                                  const next = touch({ ...e });
                                  const assist = {
                                    ...(next.pricingAssist ?? {}),
                                    enabled: true as const,
                                  };
                                  if (ev.target.checked) assist.forceLlm = true;
                                  else delete assist.forceLlm;
                                  next.pricingAssist = assist;
                                  save(next);
                                }}
                              />
                              {t("强制 AI 重抽")}
                            </label>
                          </>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-ghost"
                          data-testid={`provider-sync-pricing-${e.id}`}
                          disabled={!canSync || pricingSyncBusy === e.id}
                          title={t("从公开价表同步模型单价（本地缓存，不作计费依据）")}
                          onClick={() => void runPricingSync(e)}
                        >
                          {pricingSyncBusy === e.id ? (
                            t("同步中…")
                          ) : (
                            <>
                              <RefreshCw size={12} /> {t("同步价格")}
                            </>
                          )}
                        </button>
                      </div>
                      {pricingSyncNote[e.id] ? (
                        <div
                          className="setting-desc muted"
                          data-testid={`provider-sync-pricing-note-${e.id}`}
                        >
                          {pricingSyncNote[e.id]}
                        </div>
                      ) : null}
                    </div>
                  );
                })()}
                {discoverError[e.id] && (
                  <div className="setting-desc error">{discoverError[e.id]}</div>
                )}
                {discoverPick[e.id] && (
                  <div className="provider-discover-pick">
                    <div className="provider-discover-pick-head">
                      <span>
                        {t("候选 {n} 个 · 已选 {m}")
                          .replace("{n}", String(discoverPick[e.id].models.length))
                          .replace("{m}", String(discoverPick[e.id].selected.size))}
                      </span>
                      <div className="provider-discover-pick-actions">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() =>
                            setDiscoverPick((prev) => ({
                              ...prev,
                              [e.id]: {
                                ...prev[e.id],
                                selected: new Set(prev[e.id].models.map((m) => m.id)),
                              },
                            }))
                          }
                        >
                          {t("全选")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() =>
                            setDiscoverPick((prev) => ({
                              ...prev,
                              [e.id]: { ...prev[e.id], selected: new Set() },
                            }))
                          }
                        >
                          {t("清空")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={discoverPick[e.id].selected.size === 0}
                          onClick={() => adoptModels(e)}
                        >
                          {t("采用所选")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() =>
                            setDiscoverPick((prev) => {
                              const next = { ...prev };
                              delete next[e.id];
                              return next;
                            })
                          }
                        >
                          {t("取消")}
                        </button>
                      </div>
                    </div>
                    <ul className="provider-discover-list">
                      {discoverPick[e.id].models.map((m) => {
                        const checked = discoverPick[e.id].selected.has(m.id);
                        const known = Boolean(e.models[m.id]);
                        return (
                          <li key={m.id}>
                            <label className="provider-discover-item">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => {
                                  setDiscoverPick((prev) => {
                                    const cur = prev[e.id];
                                    if (!cur) return prev;
                                    const selected = new Set(cur.selected);
                                    if (selected.has(m.id)) selected.delete(m.id);
                                    else selected.add(m.id);
                                    return { ...prev, [e.id]: { ...cur, selected } };
                                  });
                                }}
                              />
                              <code>{m.id}</code>
                              {m.name !== m.id && <span className="muted">{m.name}</span>}
                              {(() => {
                                const ctx = m.contextWindow ?? knownModelContextWindow(m.id);
                                return ctx ? <span className="muted">{`· ${Math.round(ctx / 1000)}k ctx`}</span> : null;
                              })()}
                              {known && <span className="provider-discover-known">{t("已有")}</span>}
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
                  </>
                ) : null}
                {detailTab === "plan" ? (
                  <>
<div className="provider-plan">
                  <div className="provider-plan-head">
                    <Timer size={13} />
                    {t("套餐与额度")}
                    {!e.plan && <span className="muted">{t("未配置")}</span>}
                  </div>
                  {e.plan ? (
                    <>
                      <div className="provider-plan-dates">
                        <label>
                          {t("订阅开始")}
                          <input
                            type="date"
                            className="input"
                            value={msToDateInput(e.plan.startedAt)}
                            onChange={(ev) =>
                              savePlan(e, { ...e.plan!, startedAt: dateInputToMs(ev.target.value) })
                            }
                          />
                        </label>
                        <label>
                          {t("订阅结束")}
                          <input
                            type="date"
                            className="input"
                            value={msToDateInput(e.plan.expiresAt)}
                            onChange={(ev) =>
                              savePlan(e, { ...e.plan!, expiresAt: dateInputToMs(ev.target.value) })
                            }
                          />
                        </label>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          title={t("清除套餐配置")}
                          onClick={() => savePlan(e, undefined)}
                        >
                          <X size={13} />
                        </button>
                      </div>
                      {(e.plan.quota ?? []).map((q, qi) => (
                        <div className="provider-quota-row" key={qi}>
                          <select
                            className="select"
                            value={q.kind}
                            onChange={(ev) => {
                              const quota = e.plan!.quota.slice();
                              quota[qi] = { ...q, kind: ev.target.value as typeof q.kind };
                              savePlan(e, { ...e.plan!, quota });
                            }}
                          >
                            <option value="weekly">{t("自然周")}</option>
                            <option value="monthly">{t("自然月")}</option>
                            <option value="rolling5h">{t("滚动 5 小时")}</option>
                            <option value="lifetime">{t("长期 / 充值")}</option>
                          </select>
                          <input
                            type="number"
                            className="input provider-quota-limit"
                            min={1}
                            step={1000}
                            title={
                              q.kind === "lifetime"
                                ? t("累计 token 上限（自订阅开始；本地账本估算口径）")
                                : t("窗口内 token 上限（本地账本估算口径）")
                            }
                            value={q.limitTokens}
                            onChange={(ev) => {
                              const limit = Math.max(1, Math.round(Number(ev.target.value) || 0));
                              const quota = e.plan!.quota.slice();
                              quota[qi] = { ...q, limitTokens: limit };
                              savePlan(e, { ...e.plan!, quota });
                            }}
                          />
                          <span className="muted">tokens</span>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            title={t("删除该规则")}
                            onClick={() => {
                              const quota = e.plan!.quota.filter((_, i) => i !== qi);
                              savePlan(e, { ...e.plan!, quota });
                            }}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() =>
                          savePlan(e, {
                            ...e.plan!,
                            quota: [...(e.plan!.quota ?? []), { kind: "weekly", limitTokens: 1_000_000 }],
                          })
                        }
                      >
                        {t("+ 添加额度规则")}
                      </button>
                      <div className="provider-usage-intent">
                        <div className="provider-plan-head">{t("使用意愿（绑定建议）")}</div>
                        <label>
                          {t("套餐优先级（绑定建议）")}
                          <span className="muted"> · {t("P5 最优先，P1 最低（空为中性）")}</span>
                          <select
                            className="select"
                            data-testid={`provider-plan-priority-${e.id}`}
                            title={t("1–5，越大越优先；空为中性")}
                            value={e.plan.usagePriority ?? ""}
                            onChange={(ev) => {
                              const raw = ev.target.value;
                              const next = { ...e.plan! };
                              if (!raw) delete next.usagePriority;
                              else next.usagePriority = Number(raw);
                              savePlan(e, next);
                            }}
                          >
                            <option value="">{t("中性（默认）")}</option>
                            {[1, 2, 3, 4, 5].map((n) => (
                              <option key={n} value={n}>
                                {n}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          {t("备注")}
                          <textarea
                            className="input"
                            rows={2}
                            maxLength={500}
                            placeholder={t("例如：优先 coding，避免深度 hard 任务")}
                            value={e.plan.usageIntent?.note ?? ""}
                            onChange={(ev) => {
                              const note = ev.target.value;
                              const prev = e.plan!.usageIntent ?? {};
                              const next: PlanUsageIntent = {
                                ...prev,
                                ...(note.trim() ? { note } : { note: undefined }),
                              };
                              if (!note.trim()) delete next.note;
                              const empty =
                                !next.note &&
                                !(next.preferFor?.length) &&
                                !(next.avoidFor?.length) &&
                                !(next.preferTiers?.length);
                              savePlan(e, {
                                ...e.plan!,
                                usageIntent: empty ? undefined : next,
                              });
                            }}
                          />
                        </label>
                        <label>
                          {t("优先用于（能力/领域，逗号分隔）")}
                          <input
                            type="text"
                            className="input"
                            placeholder="coding, software-dev"
                            value={(e.plan.usageIntent?.preferFor ?? []).join(", ")}
                            onChange={(ev) => {
                              const preferFor = parseTagList(ev.target.value);
                              const prev = e.plan!.usageIntent ?? {};
                              const next: PlanUsageIntent = { ...prev, preferFor };
                              if (preferFor.length === 0) delete next.preferFor;
                              const empty =
                                !next.note &&
                                !(next.preferFor?.length) &&
                                !(next.avoidFor?.length) &&
                                !(next.preferTiers?.length);
                              savePlan(e, {
                                ...e.plan!,
                                usageIntent: empty ? undefined : next,
                              });
                            }}
                          />
                        </label>
                        <label>
                          {t("避免用于（能力/领域，逗号分隔）")}
                          <input
                            type="text"
                            className="input"
                            placeholder="review, hard"
                            value={(e.plan.usageIntent?.avoidFor ?? []).join(", ")}
                            onChange={(ev) => {
                              const avoidFor = parseTagList(ev.target.value);
                              const prev = e.plan!.usageIntent ?? {};
                              const next: PlanUsageIntent = { ...prev, avoidFor };
                              if (avoidFor.length === 0) delete next.avoidFor;
                              const empty =
                                !next.note &&
                                !(next.preferFor?.length) &&
                                !(next.avoidFor?.length) &&
                                !(next.preferTiers?.length);
                              savePlan(e, {
                                ...e.plan!,
                                usageIntent: empty ? undefined : next,
                              });
                            }}
                          />
                        </label>
                        <div className="provider-tier-prefs" role="group" aria-label={t("倾向难度档")}>
                          <span className="muted">{t("倾向难度档")}</span>
                          {(["easy", "standard", "hard"] as const).map((tier) => {
                            const selected = e.plan?.usageIntent?.preferTiers?.includes(tier) ?? false;
                            const label =
                              tier === "easy" ? t("简单") : tier === "hard" ? t("困难") : t("标准");
                            return (
                              <label key={tier} className="provider-tier-pref">
                                <input
                                  type="checkbox"
                                  checked={selected}
                                  onChange={() => {
                                    const prev = e.plan!.usageIntent?.preferTiers ?? [];
                                    const preferTiers = selected
                                      ? prev.filter((x) => x !== tier)
                                      : [...prev, tier];
                                    const base = e.plan!.usageIntent ?? {};
                                    const next: PlanUsageIntent = { ...base, preferTiers };
                                    if (preferTiers.length === 0) delete next.preferTiers;
                                    const empty =
                                      !next.note &&
                                      !(next.preferFor?.length) &&
                                      !(next.avoidFor?.length) &&
                                      !(next.preferTiers?.length);
                                    savePlan(e, {
                                      ...e.plan!,
                                      usageIntent: empty ? undefined : next,
                                    });
                                  }}
                                />
                                {label}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => savePlan(e, { quota: [] })}
                    >
                      {t("+ 配置套餐（有效期 / 额度规则）")}
                    </button>
                  )}
                  <p className="provider-plan-hint muted">
                    {t("额度按本机用量账本估算（context.usage 累计口径），仅作预警，不作计费依据。")}
                  </p>
                </div>
                  </>
                ) : null}
              </div>
            </div>
          );
        })()}

        </div>
      </div>
      </>
      ) : null}
      </>
      ) : null}

      {providersView === "routing" ? (
      <>
      <div className="providers-global-prefs" data-testid="providers-global-prefs">
        <div className="providers-cost-bias" data-testid="providers-cost-bias">
          <span className="providers-cost-bias-label">{t("成本偏向")}</span>
          <div className="providers-cost-bias-opts" role="group" aria-label={t("成本偏向")}>
            {(
              [
                ["cheap", t("便宜")],
                ["balanced", t("中等")],
                ["ignore", t("无需考虑成本")],
              ] as const
            ).map(([value, label]) => {
              const active = (settings.ui.modelCostBias ?? "balanced") === value;
              return (
                <button
                  key={value}
                  type="button"
                  className={`providers-cost-bias-opt${active ? " active" : ""}`}
                  data-testid={`providers-cost-bias-${value}`}
                  aria-pressed={active}
                  onClick={() =>
                    void updateSettings({
                      ui: { ...settings.ui, modelCostBias: value },
                    })
                  }
                >
                  {label}
                </button>
              );
            })}
          </div>
          <span className="muted providers-cost-bias-hint">
            {t("路由组默认继承此偏向；组内策略可覆盖。价表档位只作排序输入。")}
          </span>
        </div>
      </div>

      <h3 className="settings-group-title"><Link2 size={14} />{t("内核绑定")}</h3>
      <p className="settings-hint">
        {t("每个内核只显示 kind 兼容且已启用、已配置 Key 与 Base URL 的条目；绑定后注入对应 env（用户显式 env 优先级更高）， 未显式配置模型时使用条目默认模型。")}
      </p>
      <div className="setting-card">
        {PROVIDER_BINDINGS.map(({ kernel, kind }) => {
          const compatible = entries.filter(
            (e) =>
              (kind === "*" || e.kind === kind) &&
              e.enabled &&
              e.options.apiKey &&
              e.options.baseURL,
          );
          const bound = settings.kernels[kernel]?.provider;
          const boundEntry = bound ? providers[bound] : undefined;
          const boundMissing = boundEntry && !compatible.some((e) => e.id === bound);
          const kindHint =
            kind === "*"
              ? t("任意已启用套餐（可选收窄模型列表）")
              : t("仅显示 {kind} 条目").replace(
                  "{kind}",
                  kind === "anthropic" ? "anthropic" : "openai-compatible",
                );
          return (
            <SettingRow
              key={kernel}
              wide
              icon={kernelVisual(kernel).icon}
              name={<code className="setting-code">{kernel}</code>}
              desc={
                boundEntry
                  ? `${t(boundEntry.name)} · ${boundEntry.options.baseURL}${boundMissing ? t("（kind 不匹配或未启用/无 Key，当前不注入）") : ""}`
                  : kindHint
              }
              control={
                <select
                  className="select"
                  value={bound ?? ""}
                  onChange={(ev) => {
                    const v = ev.target.value;
                    void updateSettings({
                      kernels: {
                        ...settings.kernels,
                        [kernel]: { ...(settings.kernels[kernel] ?? {}), provider: v || undefined },
                      },
                    });
                  }}
                >
                  <option value="">{t("不绑定")}</option>
                  {compatible.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                  {boundMissing && bound && (
                    <option value={bound}>{t(boundEntry!.name)}{t("（当前不生效）")}</option>
                  )}
                </select>
              }
            />
          );
        })}
      </div>

      <RouteGroupsEditor settings={settings} updateSettings={updateSettings} />

      {settings.ui.freeModelSeeker ? (
        <FreeModelSeekerPanel settings={settings} updateSettings={updateSettings} />
      ) : null}

      <p className="settings-hint" data-testid="providers-domain-route-hint">
        {t("领域×难度×角色绑定在工作流 · 节点配置的「路由绑定」。")}
      </p>

      </>
      ) : null}

      {providersView === "profiles" ? (
        <ModelProfilesEditor settings={settings} updateSettings={updateSettings} />
      ) : null}
    </DraftFlushCtx.Provider>
  );
}

/** Magpie 风格路由组：有序候选 + 策略 / 限流 / 超时 / 意图规则。 */

const STRATEGY_LABELS: Record<RouteGroupStrategy, string> = {
  inherit: "继承成本偏向",
  order: "按顺序",
  rotate: "轮流",
  least_used: "最少使用",
  free_first: "免费优先",
  speed_first: "速度优先",
  value_first: "最优宜优先",
  weight: "按权重",
  smart: "智能",
};

const INTENT_WHEN_OPTIONS: Array<{ value: RouteGroupIntentCondition; label: string }> = [
  { value: "intent:compress", label: "压缩上下文" },
  { value: "intent:hard", label: "难题（设计/调试/规划）" },
  { value: "intent:easy", label: "简单题（快问/小改）" },
];

function patchGroup(groups: RouteGroup[], id: string, patch: Partial<RouteGroup>): RouteGroup[] {
  return sanitizeRouteGroups(
    groups.map((g) => (g.id === id ? { ...g, ...patch, id: g.id, candidates: patch.candidates ?? g.candidates } : g)),
  );
}

export function RouteGroupsEditor({
  settings,
  updateSettings,
}: {
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
}) {
  const t = useTranslation();
  const groups = settings.routeGroups ?? [];
  const [draftId, setDraftId] = useState("");
  const [draftLabel, setDraftLabel] = useState("");
  const [draftCandidates, setDraftCandidates] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const saveGroups = (next: RouteGroup[]): void => {
    void updateSettings({ routeGroups: sanitizeRouteGroups(next) });
  };

  const addGroup = (): void => {
    const candidates = draftCandidates
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const g = sanitizeRouteGroup({
      id: draftId.trim().toLowerCase(),
      label: draftLabel.trim() || undefined,
      strategy: "inherit",
      candidates,
    });
    if (!g) {
      setError(t("路由组需合法 id（小写字母开头）且至少一行 providerId/modelId"));
      return;
    }
    if (groups.some((x) => x.id === g.id)) {
      setError(t("路由组 id 已存在"));
      return;
    }
    setError("");
    saveGroups([...groups, g]);
    setDraftId("");
    setDraftLabel("");
    setDraftCandidates("");
    setExpandedId(g.id);
  };

  const update = (id: string, patch: Partial<RouteGroup>): void => {
    saveGroups(patchGroup(groups, id, patch));
  };

  return (
    <div className="setting-card route-groups-editor" data-testid="route-groups-editor">
      <h3 className="settings-subsection-title">{t("模型路由组")}</h3>
      <p className="muted" style={{ marginBottom: 8 }}>
        {t("有序候选 providerId/modelId；Host LLM / VAS 可用 group:id 作为模型。支持顺序/轮流/智能等策略，失败与限流时按组策略切换。")}
      </p>
      {groups.length === 0 ? (
        <p className="muted" data-testid="route-groups-empty">
          {t("尚未配置路由组")}
        </p>
      ) : (
        <ul className="route-groups-list">
          {groups.map((g) => {
            const open = expandedId === g.id;
            return (
              <li key={g.id} className="route-group-row" data-testid={`route-group-${g.id}`}>
                <div className="route-group-meta">
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    title={open ? t("收起") : t("展开策略")}
                    data-testid={`route-group-expand-${g.id}`}
                    onClick={() => setExpandedId(open ? null : g.id)}
                  >
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  <code className="setting-code">group:{g.id}</code>
                  {g.label ? <span className="muted">{g.label}</span> : null}
                  <span className="muted">{t(STRATEGY_LABELS[g.strategy ?? "inherit"])}</span>
                  <span className="muted">{g.candidates.join(" → ")}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("删除路由组")}
                  data-testid={`route-group-remove-${g.id}`}
                  onClick={() => saveGroups(groups.filter((x) => x.id !== g.id))}
                >
                  <Trash2 size={12} />
                </button>
                {open ? (
                  <div className="route-group-policy" data-testid={`route-group-policy-${g.id}`}>
                    <label className="route-group-field">
                      <span>{t("路由策略")}</span>
                      <select
                        className="input"
                        value={g.strategy ?? "inherit"}
                        data-testid={`route-group-strategy-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, { strategy: ev.target.value as RouteGroupStrategy })
                        }
                      >
                        {ROUTE_GROUP_STRATEGIES.map((s) => (
                          <option key={s} value={s}>
                            {t(STRATEGY_LABELS[s])}
                          </option>
                        ))}
                      </select>
                      <span className="muted" style={{ fontSize: "var(--fs-xs)" }}>
                        {t("价表档位只作排序输入；显式策略覆盖全局成本偏向")}
                      </span>
                    </label>
                    <label className="route-group-field">
                      <span>{t("被限流时")}</span>
                      <select
                        className="input"
                        value={g.onRateLimit ?? "keep"}
                        data-testid={`route-group-ratelimit-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, { onRateLimit: ev.target.value as OnRateLimitPolicy })
                        }
                      >
                        <option value="keep">{t("保持原位")}</option>
                        <option value="move_to_end">{t("排到最后")}</option>
                      </select>
                    </label>
                    <label className="route-group-field">
                      <span>{t("迟迟不出字")}</span>
                      <select
                        className="input"
                        value={String(g.firstTokenTimeoutMs ?? 0)}
                        data-testid={`route-group-timeout-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, { firstTokenTimeoutMs: Number(ev.target.value) })
                        }
                      >
                        {FIRST_TOKEN_TIMEOUT_PRESETS_MS.map((ms) => (
                          <option key={ms} value={ms}>
                            {ms === 0
                              ? t("一直等")
                              : ms < 60_000
                                ? t("{0} 秒").replace("{0}", String(ms / 1000))
                                : t("{0} 分钟").replace("{0}", String(ms / 60_000))}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="route-group-field">
                      <span>{t("成员全部忙 · 再扫轮数")}</span>
                      <input
                        className="input"
                        type="number"
                        min={1}
                        max={8}
                        value={g.allBusy?.maxAttempts ?? 1}
                        data-testid={`route-group-allbusy-attempts-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, {
                            allBusy: {
                              maxAttempts: Number(ev.target.value) || 1,
                              baseDelayMs: g.allBusy?.baseDelayMs ?? 60_000,
                            },
                          })
                        }
                      />
                    </label>
                    <label className="route-group-field">
                      <span>{t("成员全部忙 · 退避基线（秒）")}</span>
                      <input
                        className="input"
                        type="number"
                        min={1}
                        max={600}
                        value={Math.round((g.allBusy?.baseDelayMs ?? 60_000) / 1000)}
                        data-testid={`route-group-allbusy-delay-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, {
                            allBusy: {
                              maxAttempts: g.allBusy?.maxAttempts ?? 1,
                              baseDelayMs: Math.max(1, Number(ev.target.value) || 60) * 1000,
                            },
                          })
                        }
                      />
                    </label>
                    <label className="route-group-field">
                      <span>{t("上下文窗口")}</span>
                      <select
                        className="input"
                        value={g.contextPolicy ?? "preserve"}
                        data-testid={`route-group-context-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, { contextPolicy: ev.target.value as ContextPolicy })
                        }
                      >
                        <option value="preserve">{t("保持候选人序")}</option>
                        <option value="largest">{t("最大模型")}</option>
                        <option value="smallest">{t("最小模型")}</option>
                        <option value="custom">{t("自定义")}</option>
                      </select>
                    </label>
                    {(g.contextPolicy ?? "preserve") === "custom" ? (
                      <label className="route-group-field">
                        <span>{t("自定义上下文 tokens")}</span>
                        <input
                          className="input"
                          type="number"
                          min={1000}
                          value={g.customContextTokens ?? 128_000}
                          data-testid={`route-group-context-tokens-${g.id}`}
                          onChange={(ev) =>
                            update(g.id, { customContextTokens: Number(ev.target.value) || 128_000 })
                          }
                        />
                      </label>
                    ) : null}
                    <label className="route-group-field">
                      <span>{t("会话保持")}</span>
                      <select
                        className="input"
                        value={g.sessionStickiness ?? "auto"}
                        data-testid={`route-group-stickiness-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, {
                            sessionStickiness: ev.target.value as SessionStickiness,
                          })
                        }
                      >
                        <option value="auto">{t("粘性·自动（同对话）")}</option>
                        <option value="conversation">{t("粘性·整个对话")}</option>
                        <option value="turn">{t("粘性·一轮内")}</option>
                        <option value="off">{t("粘性·关闭")}</option>
                        <option value="strict">{t("粘性·严格（仅粘性成员）")}</option>
                      </select>
                    </label>
                    <label className="route-group-field">
                      <span>{t("组级意图分类模型（预留）")}</span>
                      <input
                        className="input input-mono"
                        placeholder={t("providerId/modelId；当前用档案+启发式")}
                        value={g.classifierModel ?? ""}
                        data-testid={`route-group-classifier-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, {
                            classifierModel: ev.target.value.trim() || undefined,
                          })
                        }
                      />
                    </label>
                    <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                      {t("组内规则生效：全局意图档案 / 关键词启发式；规则优先于策略与粘性。")}
                    </p>
                    <div className="route-group-rules" data-testid={`route-group-rules-${g.id}`}>
                      <div className="muted">{t("组内意图规则（命中后优先该成员）")}</div>
                      {(g.rules ?? []).map((rule, idx) => (
                        <div key={`${rule.when}-${idx}`} className="route-group-rule-row">
                          <select
                            className="input"
                            value={rule.when}
                            aria-label={t("规则条件")}
                            onChange={(ev) => {
                              const rules = [...(g.rules ?? [])];
                              rules[idx] = {
                                ...rule,
                                when: ev.target.value as RouteGroupIntentCondition,
                              };
                              update(g.id, { rules });
                            }}
                          >
                            {INTENT_WHEN_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>
                                {t(o.label)}
                              </option>
                            ))}
                          </select>
                          <select
                            className="input"
                            value={rule.target}
                            aria-label={t("规则目标成员")}
                            onChange={(ev) => {
                              const rules = [...(g.rules ?? [])];
                              rules[idx] = { ...rule, target: ev.target.value };
                              update(g.id, { rules });
                            }}
                          >
                            {g.candidates.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            title={t("删除规则")}
                            onClick={() =>
                              update(g.id, {
                                rules: (g.rules ?? []).filter((_, i) => i !== idx),
                              })
                            }
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        data-testid={`route-group-rule-add-${g.id}`}
                        disabled={g.candidates.length === 0}
                        onClick={() => {
                          const used = new Set((g.rules ?? []).map((r) => r.when));
                          const nextWhen =
                            INTENT_WHEN_OPTIONS.find((o) => !used.has(o.value))?.value ??
                            "intent:easy";
                          update(g.id, {
                            rules: [
                              ...(g.rules ?? []),
                              { when: nextWhen, target: g.candidates[0]! },
                            ],
                          });
                        }}
                      >
                        {t("+ 添加规则")}
                      </button>
                    </div>
                    {(g.strategy ?? "inherit") === "weight" ? (
                      <div className="route-group-weights" data-testid={`route-group-weights-${g.id}`}>
                        <div className="muted">{t("候选权重（越大越优先）")}</div>
                        {g.candidates.map((c) => (
                          <label key={c} className="route-group-field">
                            <span className="setting-code">{c}</span>
                            <input
                              className="input"
                              type="number"
                              min={0.1}
                              step={0.1}
                              value={g.weights?.[c] ?? 1}
                              onChange={(ev) =>
                                update(g.id, {
                                  weights: {
                                    ...(g.weights ?? {}),
                                    [c]: Number(ev.target.value) || 1,
                                  },
                                })
                              }
                            />
                          </label>
                        ))}
                      </div>
                    ) : null}
                    <label className="route-group-field">
                      <span>{t("候选（每行 providerId/modelId）")}</span>
                      <textarea
                        className="input input-mono"
                        rows={3}
                        value={g.candidates.join("\n")}
                        data-testid={`route-group-candidates-${g.id}`}
                        onChange={(ev) =>
                          update(g.id, {
                            candidates: ev.target.value
                              .split("\n")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          })
                        }
                      />
                    </label>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <div className="route-group-add">
        <input
          className="input input-mono"
          placeholder={t("路由组 id（如 cheap-coding）")}
          value={draftId}
          data-testid="route-group-draft-id"
          onChange={(ev) => setDraftId(ev.target.value)}
        />
        <input
          className="input"
          placeholder={t("显示名（可选）")}
          value={draftLabel}
          data-testid="route-group-draft-label"
          onChange={(ev) => setDraftLabel(ev.target.value)}
        />
        <textarea
          className="input input-mono"
          rows={3}
          placeholder={t("候选（每行 providerId/modelId）")}
          value={draftCandidates}
          data-testid="route-group-draft-candidates"
          onChange={(ev) => setDraftCandidates(ev.target.value)}
        />
        <button type="button" className="btn btn-ghost" data-testid="route-group-add" onClick={addGroup}>
          {t("+ 添加路由组")}
        </button>
        {error ? (
          <p className="error" data-testid="route-group-error">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** Magpie 风格模型方案：一键保存/切换默认核、套餐启用集、内核绑定与能力路由草稿；启停=归档。 */

export function ModelProfilesEditor({
  settings,
  updateSettings,
}: {
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const bumpWorkflowSettings = useStore((s) => s.bumpWorkflowSettings);
  const mp = settings.modelProfiles ?? { profiles: [] };
  const profiles = mp.profiles ?? [];
  const [draftLabel, setDraftLabel] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const saveProfiles = (next: ModelSchemeProfile[], activeId?: string | null): void => {
    const modelProfiles = sanitizeModelProfilesSettings({
      profiles: next,
      activeId: activeId === null ? undefined : (activeId ?? mp.activeId),
    });
    void updateSettings({ modelProfiles });
  };

  const loadRouteBindings = async (): Promise<
    import("../../../shared/workflow-settings").WorkflowRouteBinding[] | undefined
  > => {
    if (!bridge?.workflowSettingsGet) return undefined;
    try {
      const wf = normalizeWorkflowSettings(await bridge.workflowSettingsGet());
      return wf.routeBindings;
    } catch {
      return undefined;
    }
  };

  const saveCurrent = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const routeBindings = await loadRouteBindings();
      const existing = new Set(profiles.map((p) => p.id));
      const id = slugifyProfileId(draftLabel || "scheme", existing);
      const captured = captureModelProfile({
        id,
        label: draftLabel.trim() || undefined,
        settings,
        routeBindings,
      });
      if (!captured) {
        setError(t("方案名称无效，请换一个简短英文/数字 id"));
        return;
      }
      setError("");
      setDraftLabel("");
      saveProfiles(upsertModelProfile(profiles, captured), captured.id);
    } finally {
      setBusy(false);
    }
  };

  const updateActive = async (): Promise<void> => {
    if (busy || !mp.activeId) return;
    const prev = profiles.find((p) => p.id === mp.activeId);
    if (!prev || !isModelProfileEnabled(prev)) {
      setError(t("停用方案不可切换"));
      return;
    }
    setBusy(true);
    try {
      const routeBindings = await loadRouteBindings();
      const captured = captureModelProfile({
        id: prev.id,
        label: prev.label,
        enabled: prev.enabled,
        settings,
        routeBindings,
      });
      if (!captured) {
        setError(t("方案名称无效，请换一个简短英文/数字 id"));
        return;
      }
      setError("");
      saveProfiles(upsertModelProfile(profiles, captured), captured.id);
    } finally {
      setBusy(false);
    }
  };

  const notify = useStore((s) => s.notify);
  const toggleEnabled = (profile: ModelSchemeProfile, enabled: boolean): void => {
    const wasActive = mp.activeId === profile.id;
    const next = setModelProfileEnabled(mp, profile.id, enabled);
    void updateSettings({ modelProfiles: sanitizeModelProfilesSettings(next) });
    if (!enabled && wasActive) {
      notify?.("info", t("已停用（仍保留上次应用结果）"));
    }
  };

  const activate = async (profile: ModelSchemeProfile): Promise<void> => {
    if (busy) return;
    if (!isModelProfileEnabled(profile)) {
      setError(t("停用方案不可切换"));
      return;
    }
    setBusy(true);
    try {
      const { settingsPatch, routeBindings, rejected } = applyModelProfile(profile, settings);
      if (rejected === "disabled") {
        setError(t("停用方案不可切换"));
        return;
      }
      await updateSettings(settingsPatch);
      if (routeBindings && bridge?.workflowSettingsGet && bridge?.workflowSettingsSet) {
        try {
          const wf = normalizeWorkflowSettings(await bridge.workflowSettingsGet());
          await bridge.workflowSettingsSet({ ...wf, routeBindings });
          bumpWorkflowSettings?.();
        } catch {
          setError(t("方案已应用套餐/内核；能力绑定草稿写入失败"));
          return;
        }
      }
      setError("");
    } finally {
      setBusy(false);
    }
  };

  const activeProfile = mp.activeId ? profiles.find((p) => p.id === mp.activeId) : undefined;
  const canUpdateActive = !!activeProfile && isModelProfileEnabled(activeProfile);

  return (
    <div className="model-profiles-editor" data-testid="model-profiles-editor">
      <h3 className="settings-group-title">
        <Layers size={14} />
        {t("场景方案")}
      </h3>
      <p className="settings-hint model-profiles-hint">
        {t("保存默认核、启用套餐、内核绑定、成本偏向与节点路由绑定草稿；一键切换。不含路由组。")}
        {" "}
        {t("启停仅归档方案档案，不会回滚已落地的套餐；同时只有一套方案生效。")}
      </p>

      <div className="setting-card model-profiles-card">
        {profiles.length === 0 ? (
          <p className="model-profiles-empty muted" data-testid="model-profiles-empty">
            {t("尚未保存方案")}
          </p>
        ) : (
          <ul className="model-profiles-list">
            {profiles.map((p) => {
              const active = mp.activeId === p.id;
              const on = isModelProfileEnabled(p);
              return (
                <li
                  key={p.id}
                  className={`model-profiles-item${active ? " is-active" : ""}${on ? "" : " is-disabled"}`}
                  data-testid={`model-profile-${p.id}`}
                >
                  <div className="model-profiles-item-main">
                    <div className="model-profiles-item-title">
                      <span className="model-profiles-name">{p.label || p.id}</span>
                      {active && <span className="model-profiles-badge is-current">{t("当前方案")}</span>}
                      {!on && <span className="model-profiles-badge is-off">{t("已停用")}</span>}
                    </div>
                    <div className="model-profiles-meta">
                      <span className="model-profiles-chip">{p.defaultKernel}</span>
                      <span className="model-profiles-chip">
                        {t("{n} 套餐启用").replace("{n}", String(p.enabledProviderIds.length))}
                      </span>
                      {p.routeBindings && p.routeBindings.length > 0 ? (
                        <span className="model-profiles-chip">
                          {t("{n} 条绑定").replace("{n}", String(p.routeBindings.length))}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="model-profiles-item-actions">
                    <label className="model-profiles-enable">
                      <input
                        type="checkbox"
                        className="switch"
                        checked={on}
                        data-testid={`model-profile-enable-${p.id}`}
                        disabled={busy}
                        onChange={(ev) => toggleEnabled(p, ev.target.checked)}
                      />
                      <span>{on ? t("启用") : t("停用")}</span>
                    </label>
                    {!active && on && (
                      <button
                        type="button"
                        className="btn btn-ghost"
                        data-testid={`model-profile-activate-${p.id}`}
                        disabled={busy}
                        onClick={() => void activate(p)}
                      >
                        {t("切换到此方案")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost"
                      data-testid={`model-profile-delete-${p.id}`}
                      disabled={busy}
                      onClick={() => {
                        const next = profiles.filter((x) => x.id !== p.id);
                        saveProfiles(next, active ? null : mp.activeId);
                      }}
                    >
                      {t("删除")}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div className="model-profiles-add">
          <input
            className="input"
            placeholder={t("方案名称（如 工作日廉价）")}
            value={draftLabel}
            data-testid="model-profile-draft-label"
            onChange={(ev) => setDraftLabel(ev.target.value)}
          />
          <div className="model-profiles-add-actions">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="model-profile-save"
              disabled={busy}
              onClick={() => void saveCurrent()}
            >
              {t("保存当前为方案")}
            </button>
            {canUpdateActive ? (
              <button
                type="button"
                className="btn btn-ghost"
                data-testid="model-profile-update-active"
                disabled={busy}
                onClick={() => void updateActive()}
              >
                {t("更新当前方案")}
              </button>
            ) : null}
          </div>
        </div>
        {error ? (
          <p className="error model-profiles-error" data-testid="model-profile-error">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** 工作区设置：存储上限 + 清理操作。 */

