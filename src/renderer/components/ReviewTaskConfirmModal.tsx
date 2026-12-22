import { useEffect, useMemo, useState } from "react";
import { Bot, Cpu, FileSearch } from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import type { KernelId, ModelInfo } from "../../shared/protocol";
import {
  catalogModelsForKernel,
  kernelUsesSettingsModelCatalog,
} from "../../shared/model-catalog";
import {
  detectReviewIntent,
  isReviewTaskKernelCandidate,
} from "../../shared/workflow-review-intent";
import { KernelSelect } from "./KernelSelect";
import { ChipSelect } from "./ChipSelect";

function pickDefaultModel(options: { id: string }[], settingsModel?: string): string {
  const preferred = (settingsModel ?? "").trim();
  if (preferred && options.some((m) => m.id === preferred)) return preferred;
  if (preferred && options.length === 0) return preferred;
  return options[0]?.id ?? preferred;
}

/**
 * NL review 意图确认：选择带工具的聊天内核 + 模型后，
 * 启动无种子动态图并注入首个 task 步（不经 Host-LLM-only）。
 */
export function ReviewTaskConfirmModal() {
  const t = useTranslation();
  const pending = useStore((s) => s.reviewTaskConfirm);
  const close = useStore((s) => s.closeReviewTaskConfirm);
  const confirmAndRun = useStore((s) => s.confirmReviewTaskAndRun);
  const kernels = useStore((s) => s.kernels);
  const settings = useStore((s) => s.settings);
  const sessions = useStore((s) => s.sessions);

  const candidates = useMemo(
    () =>
      kernels.filter(
        (k) =>
          k.available &&
          isReviewTaskKernelCandidate(k.kernel),
      ),
    [kernels],
  );

  const allowKernels = useMemo(
    () => candidates.map((k) => k.kernel as KernelId),
    [candidates],
  );

  const defaultKernel = useMemo((): KernelId => {
    const pref = settings?.defaultKernel;
    if (
      pref &&
      isReviewTaskKernelCandidate(pref) &&
      candidates.some((k) => k.kernel === pref)
    ) {
      return pref;
    }
    return (candidates[0]?.kernel ?? "llm") as KernelId;
  }, [settings?.defaultKernel, candidates]);

  const [kernel, setKernel] = useState<KernelId>(defaultKernel);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);

  /** 运行中内核 via session.config 上报的模型；随会话/内核切换实时刷新。 */
  const liveModelsByKernel = useMemo(() => {
    const map: Partial<Record<KernelId, ModelInfo[]>> = {};
    for (const s of Object.values(sessions)) {
      if (s.closed || s.meta.archived) continue;
      const k = s.meta.kernel as KernelId;
      if (!k) continue;
      const list = map[k] ?? [];
      list.push(...s.models);
      if (s.currentModel) list.push({ id: s.currentModel });
      map[k] = list;
    }
    return map;
  }, [sessions]);

  const modelOptions = useMemo(() => {
    if (!settings) return [];
    // 设置型内核跟 providers；勿把陈旧 session.models 排在目录前面，否则下架模型仍残留
    const live = kernelUsesSettingsModelCatalog(kernel)
      ? undefined
      : liveModelsByKernel[kernel];
    return catalogModelsForKernel(kernel, settings, undefined, live);
  }, [settings, kernel, liveModelsByKernel]);

  const modelChipOptions = useMemo(
    () => [
      { value: "", label: t("空=内核默认模型") },
      ...(!model || modelOptions.some((m) => m.id === model)
        ? []
        : [{ value: model, label: `${model}${t("（未知路由）")}` }]),
      ...modelOptions.map((m) => ({
        value: m.id,
        label: m.name ?? m.id,
        hint: m.contextWindow ? `${(m.contextWindow / 1000).toFixed(0)}k` : undefined,
      })),
    ],
    [modelOptions, model, t],
  );

  useEffect(() => {
    if (!pending) return;
    setKernel(defaultKernel);
    const km = settings?.kernels?.[defaultKernel]?.model;
    const live = kernelUsesSettingsModelCatalog(defaultKernel)
      ? undefined
      : liveModelsByKernel[defaultKernel];
    const opts = settings
      ? catalogModelsForKernel(defaultKernel, settings, undefined, live)
      : [];
    setModel(pickDefaultModel(opts, km));
    setBusy(false);
  }, [pending, defaultKernel, settings, liveModelsByKernel]);

  useEffect(() => {
    if (!pending) return;
    const km = settings?.kernels?.[kernel]?.model;
    const live = kernelUsesSettingsModelCatalog(kernel)
      ? undefined
      : liveModelsByKernel[kernel];
    const opts = settings
      ? catalogModelsForKernel(kernel, settings, undefined, live)
      : [];
    setModel(pickDefaultModel(opts, km));
  }, [kernel, settings, pending, liveModelsByKernel]);

  if (!pending) return null;

  const intent = detectReviewIntent(pending.prompt);
  const kindLabel =
    intent.matched && intent.kind === "explore"
      ? t("探索")
      : intent.matched && intent.kind === "inspect"
        ? t("检查")
        : t("评审");

  const onConfirm = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const ok = await confirmAndRun({
      kernel,
      model: model.trim() || undefined,
    });
    if (!ok) setBusy(false);
  };

  return (
    <div className="modal-mask" data-testid="review-task-confirm-mask">
      <div className="modal gate-modal" data-testid="review-task-confirm-modal">
        <h2>
          <FileSearch size={15} /> {t("确认评审任务")}
        </h2>
        <p className="gate-question">
          {t("检测到需要文件系统工具的")}
          {kindLabel}
          {t("意图。将注入可调用工具的 task 步到无种子动态工作流；请确认执行内核与模型。")}
        </p>
        <ul className="gate-meta">
          <li>
            <code data-testid="review-task-prompt">{pending.prompt}</code>
          </li>
          {intent.matched && intent.target && (
            <li>
              {t("目标")} <code>{intent.target}</code>
            </li>
          )}
        </ul>
        <div className="setting-card" style={{ marginBottom: 12 }}>
          <label className="setting-label" htmlFor="review-task-kernel">
            <Bot size={12} /> {t("执行内核")}
          </label>
          {candidates.length === 0 ? (
            <button
              type="button"
              id="review-task-kernel"
              data-testid="review-task-kernel"
              className="kernel-select"
              disabled
            >
              <span className="kernel-select-name">{t("无可用带工具内核")}</span>
            </button>
          ) : (
            <div className="review-task-chip-field">
              <KernelSelect
                value={kernel}
                onChange={setKernel}
                disabled={busy}
                allowKernels={allowKernels}
                hideUnavailable
                testId="review-task-kernel"
                title={t("默认取自设置中的默认内核（排除工作流 / 直连模型）。")}
              />
            </div>
          )}
          <p className="setting-desc">{t("默认取自设置中的默认内核（排除工作流 / 直连模型）。")}</p>
        </div>
        <div className="setting-card" style={{ marginBottom: 12 }}>
          <label className="setting-label" htmlFor="review-task-model">
            {t("模型")}
          </label>
          {modelOptions.length > 0 ? (
            <div className="review-task-chip-field">
              <ChipSelect
                value={model}
                options={modelChipOptions}
                onChange={setModel}
                disabled={busy}
                icon={<Cpu size={14} />}
                emptyLabel={t("空=内核默认模型")}
                testId="review-task-model"
                title={t("默认取自该内核在设置中的 model；可改。")}
              />
            </div>
          ) : (
            <>
              <input
                id="review-task-model"
                data-testid="review-task-model"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder={t("空=内核默认模型")}
                disabled={busy}
              />
              <p className="setting-desc" data-testid="review-task-model-empty">
                {t("请先在设置中配置模型套餐")}
              </p>
            </>
          )}
          {modelOptions.length > 0 ? (
            <p className="setting-desc">{t("默认取自该内核在设置中的 model；可改。")}</p>
          ) : null}
        </div>
        <div className="permission-actions">
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="review-task-cancel"
            disabled={busy}
            onClick={() => close()}
          >
            {t("取消")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="review-task-confirm"
            disabled={busy || candidates.length === 0}
            onClick={() => void onConfirm()}
          >
            {busy ? t("启动中…") : t("确认并启动")}
          </button>
        </div>
      </div>
    </div>
  );
}
