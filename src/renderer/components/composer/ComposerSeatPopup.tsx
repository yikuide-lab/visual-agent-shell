import {
  MessageSquare,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Workflow as WorkflowIcon,
  X,
} from "lucide-react";
import type { SessionState } from "../../store";
import type { KernelAvailability, KernelId } from "../../../shared/protocol";
import type { Settings } from "../../../shared/settings";
import type { WorkflowDocSlot } from "../../../shared/workflow-attachments";
import type { ScopedWorkflow, WorkflowScope } from "../../../shared/workflow-scope";
import { sortKernelsForUi, kernelDisplayName } from "../../../shared/kernels";
import {
  catalogModelsForKernel,
  kernelUsesSettingsModelCatalog,
} from "../../../shared/model-catalog";
import { useTranslation } from "../../i18n";
import { kernelVisual } from "../KernelChips";
import { WorkflowParamEditor } from "../WorkflowParamEditor";

export type ComposerAttachment = { path: string; content: string };

export function ComposerSeatPopup({
  session,
  sessionId,
  kernels,
  settings,
  creating,
  armed,
  seatTab,
  setSeatTab,
  seatDraftKernel,
  setSeatDraftKernel,
  selectedWorkflow,
  setSelectedWorkflow,
  selectedWorkflowScope,
  setSelectedWorkflowScope,
  workflowEntries,
  workflowParams,
  setWorkflowParams,
  text,
  setText,
  docSlots,
  wfFiles,
  setWfFiles,
  seatBrowse,
  setSeatBrowse,
  browseDir,
  browseEntries,
  loadBrowse,
  attachWorkflowFile,
  designRunning,
  setDesignRunning,
  designAndRunWorkflow,
  restartSession,
  setModel,
  closePopup,
  onRefresh,
  refreshing = false,
}: {
  session: SessionState;
  sessionId: string;
  kernels: KernelAvailability[];
  settings: Settings | null;
  creating: boolean;
  armed: boolean;
  seatTab: "chat" | "workflow";
  setSeatTab: (v: "chat" | "workflow") => void;
  seatDraftKernel: KernelId;
  setSeatDraftKernel: (k: KernelId) => void;
  selectedWorkflow: string | null;
  setSelectedWorkflow: (w: string | null) => void;
  selectedWorkflowScope: WorkflowScope;
  setSelectedWorkflowScope: (s: WorkflowScope) => void;
  workflowEntries: ScopedWorkflow[] | null;
  workflowParams: string;
  setWorkflowParams: (v: string) => void;
  text: string;
  setText: (v: string | ((prev: string) => string)) => void;
  docSlots: WorkflowDocSlot[];
  wfFiles: ComposerAttachment[];
  setWfFiles: (fn: (prev: ComposerAttachment[]) => ComposerAttachment[]) => void;
  seatBrowse: boolean;
  setSeatBrowse: (v: boolean) => void;
  browseDir: string;
  browseEntries: { name: string; type: "file" | "dir" }[] | null;
  loadBrowse: (dir: string) => Promise<void>;
  attachWorkflowFile: (relPath: string) => Promise<void>;
  designRunning: boolean;
  setDesignRunning: (v: boolean) => void;
  designAndRunWorkflow: (args: {
    prompt: string;
    cwd?: string;
    enableSupervisor?: boolean;
  }) => Promise<{ ok: boolean }>;
  restartSession: (sessionId: string, opts: { kernel: KernelId; model?: string }) => Promise<boolean>;
  setModel: (modelId: string) => Promise<void>;
  closePopup: () => void;
  /** 设置变更后手工重拉模型目录、内核与工作流列表 */
  onRefresh?: () => void | Promise<void>;
  refreshing?: boolean;
}) {
  const t = useTranslation();

  return (
    <div className="composer-seat-popup">
      <div className="composer-seat-head">
        <div className="composer-popup-title">{t("启动目标（二选一）")}</div>
        {onRefresh ? (
          <button
            type="button"
            className="btn btn-ghost btn-icon composer-seat-refresh"
            data-testid="composer-seat-refresh"
            title={t("刷新模型与工作流列表")}
            aria-label={t("刷新模型与工作流列表")}
            disabled={refreshing || creating}
            onClick={() => void onRefresh()}
          >
            <RefreshCw size={13} aria-hidden />
          </button>
        ) : null}
      </div>
      <div className="composer-seat-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={seatTab === "chat"}
          className={`composer-seat-tab${seatTab === "chat" ? " active" : ""}`}
          onClick={() => setSeatTab("chat")}
        >
          <MessageSquare size={12} aria-hidden />
          {t("对话内核")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={seatTab === "workflow"}
          className={`composer-seat-tab${seatTab === "workflow" ? " active" : ""}`}
          onClick={() => setSeatTab("workflow")}
        >
          <WorkflowIcon size={12} aria-hidden />
          {t("工作流")}
          {workflowEntries && workflowEntries.length > 0 && (
            <span className="composer-seat-tab-count">{workflowEntries.length}</span>
          )}
        </button>
      </div>

      {seatTab === "chat" ? (
        <div className="composer-seat-scroll">
          <div className="composer-popup-subtitle">{t("本会话内核（切换将重启）")}</div>
          {(() => {
            const available = sortKernelsForUi(
              kernels.filter((k) => k.available),
            );
            const draft = seatDraftKernel;
            const sameKernel = draft === session.meta.kernel;
            // 设置型内核始终跟 settings；pi/ACP 以会话 list-models 为先，再并入当前套餐目录，便于设置变更后刷新可见
            const liveModels =
              sameKernel &&
              session.models.length > 0 &&
              !kernelUsesSettingsModelCatalog(draft)
                ? session.models
                : [];
            const catalog = settings
              ? catalogModelsForKernel(
                  draft,
                  settings,
                  sameKernel ? session.currentModel : undefined,
                  liveModels,
                )
              : liveModels;
            const modelRows = catalog.map((m) => ({
              id: m.id,
              name: m.name,
              contextWindow: m.contextWindow,
            }));
            const currentProvider =
              sameKernel && !armed && session.currentModel?.includes("/")
                ? session.currentModel.split("/")[0] ?? null
                : null;
            const modelGroups = new Map<string, typeof modelRows>();
            for (const model of modelRows) {
              const provider = model.id.includes("/") ? model.id.split("/")[0] ?? "" : "";
              const rows = modelGroups.get(provider) ?? [];
              rows.push(model);
              modelGroups.set(provider, rows);
            }
            const sortedModelGroups = [...modelGroups.entries()].sort(([a], [b]) => {
              if (a === currentProvider) return -1;
              if (b === currentProvider) return 1;
              return a.localeCompare(b);
            });
            const applyKernelModel = (modelId?: string): void => {
              setSelectedWorkflow(null);
              if (!sameKernel) {
                void restartSession(sessionId, {
                  kernel: draft,
                  ...(modelId ? { model: modelId } : {}),
                });
              } else if (modelId) {
                void setModel(modelId);
              }
              closePopup();
            };
            return (
              <>
                {/* 单层内联内核列表（不再叠加第二层弹层），切换不同内核时下方显式确认重启 */}
                <div
                  className="composer-seat-kernel-list"
                  role="listbox"
                  aria-label={t("本会话内核（切换将重启）")}
                  data-testid="composer-seat-kernel"
                >
                  {available.map((k) => {
                    const kv = kernelVisual(k.kernel);
                    const KIcon = kv.icon;
                    const active = k.kernel === draft;
                    const isCurrent = k.kernel === session.meta.kernel;
                    const label = t(kernelDisplayName(k.kernel, kernels));
                    return (
                      <button
                        key={k.kernel}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`composer-select-row${active ? " active" : ""}`}
                        data-testid={`composer-seat-kernel-${k.kernel}`}
                        disabled={creating}
                        title={`${label}${k.hint ? ` · ${k.hint}` : ""}`}
                        onClick={() => {
                          setSeatDraftKernel(k.kernel as KernelId);
                          setSelectedWorkflow(null);
                        }}
                      >
                        <KIcon size={13} style={{ color: kv.color, flexShrink: 0 }} aria-hidden />
                        <span className="composer-seat-kernel-name">{label}</span>
                        {isCurrent && <span className="badge badge-soft">{t("当前")}</span>}
                      </button>
                    );
                  })}
                </div>
                {draft !== session.meta.kernel && (
                  <div className="composer-seat-restart-confirm" data-testid="composer-seat-restart-confirm">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      data-testid="composer-seat-apply-kernel"
                      disabled={creating}
                      onClick={() => applyKernelModel()}
                    >
                      <RotateCcw size={12} aria-hidden />
                      {t("切换到该内核并重启会话")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setSeatDraftKernel(session.meta.kernel as KernelId)}
                    >
                      {t("取消")}
                    </button>
                  </div>
                )}
                <div className="composer-popup-subtitle">{t("模型")}</div>
                {modelRows.length === 0 ? (
                  <div className="composer-popup-note" data-testid="composer-seat-model-empty">
                    {t("请先在设置中配置模型套餐")}
                  </div>
                ) : (
                  sortedModelGroups.map(([provider, rows]) => (
                    <div className="composer-model-group" key={provider || "default"}>
                      <div className="composer-model-group-head">
                        <span className="composer-model-group-name">{provider || t("模型")}</span>
                        {provider === currentProvider ? (
                          <span className="composer-model-group-cur">{t("当前")}</span>
                        ) : null}
                      </div>
                      {rows.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`composer-select-row ${
                            sameKernel && !armed && session.currentModel === m.id ? "selected" : ""
                          }`}
                          title={m.id}
                          disabled={creating}
                          onClick={() => applyKernelModel(m.id)}
                        >
                          {m.name ?? m.id.split("/").pop() ?? m.id}
                          {m.contextWindow ? (
                            <span className="composer-popup-note">
                              {" "}
                              · {(m.contextWindow / 1000).toFixed(0)}k
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ))
                )}
              </>
            );
          })()}
          <div className="composer-popup-note">
            {t("选择内核或模型将取消工作流选用，恢复普通对话。")}
          </div>
        </div>
      ) : (
        <>
          <div className="composer-seat-scroll">
            <button
              className={`composer-select-row ${selectedWorkflow === null ? "selected" : ""}`}
              onClick={() => {
                setSelectedWorkflow(null);
                setSelectedWorkflowScope("project");
                setSeatTab("chat");
                closePopup();
              }}
            >
              <MessageSquare size={12} aria-hidden />
              {t("取消选用 · 普通对话")}
            </button>
            {workflowEntries === null && <div className="composer-empty">{t("加载中…")}</div>}
            {workflowEntries?.length === 0 && (
              <div className="composer-empty">{t("暂无项目或全局工作流")}</div>
            )}
            {(() => {
              if (!workflowEntries?.length) return null;
              const project = workflowEntries.filter((w) => w.scope === "project");
              const global = workflowEntries.filter((w) => w.scope === "global");
              const renderRow = (w: ScopedWorkflow) => {
                const selected =
                  selectedWorkflow === w.name && selectedWorkflowScope === w.scope;
                const title =
                  w.scope === "global"
                    ? t("全局工作流：定义在本机，可在任意项目运行")
                    : `.vca/workflows/${w.name}.yaml`;
                return (
                  <button
                    key={`${w.scope}:${w.name}`}
                    type="button"
                    className={`composer-select-row ${selected ? "selected" : ""}`}
                    title={title}
                    data-testid={`composer-wf-${w.scope}-${w.name}`}
                    onClick={() => {
                      setSelectedWorkflow(w.name);
                      setSelectedWorkflowScope(w.scope);
                    }}
                  >
                    <WorkflowIcon size={12} /> {w.name}
                    {w.scope === "global" ? (
                      <span className="composer-popup-note"> · {t("全局")}</span>
                    ) : w.shadowed ? (
                      <span className="composer-popup-note"> · {t("项目优先")}</span>
                    ) : null}
                  </button>
                );
              };
              return (
                <>
                  {project.length > 0 && (
                    <>
                      <div className="composer-popup-title">{t("本项目工作流")}</div>
                      {project.map(renderRow)}
                    </>
                  )}
                  {global.length > 0 && (
                    <>
                      <div className="composer-popup-title">{t("全局工作流")}</div>
                      {global.map(renderRow)}
                    </>
                  )}
                </>
              );
            })()}
          </div>
          <div className="composer-seat-foot">
            <div className="composer-params" data-testid="wf-seat-task-desc">
              <div className="composer-popup-title">{t("任务描述")}</div>
              <textarea
                className="input"
                rows={3}
                placeholder={t("请描述要完成的任务…")}
                value={text}
                data-testid="wf-seat-task-input"
                onChange={(e) => setText(e.target.value)}
              />
              <div className="composer-popup-note">
                {t("与下方输入框同步。选用工作流后点「启动」；或直接生成带监督者的动态工作流。")}
              </div>
            </div>
            {selectedWorkflow !== null && (
              <div className="composer-params">
                <WorkflowParamEditor value={workflowParams} onChange={setWorkflowParams} />
                <div className="composer-popup-note">
                  {t("选用后点「启动」运行工作流；会取消内核/模型选择。")}
                </div>
              </div>
            )}
            {docSlots.length > 0 && (
              <div className="composer-params" data-testid="wf-seat-attachments">
                <div className="composer-popup-title">
                  {t("将随运行传入：{0}").replace(
                    "{0}",
                    docSlots.map((slot) => `${slot.stepId} (${slot.params.join(", ")})`).join(" · "),
                  )}
                </div>
                {wfFiles.map((file) => (
                  <div key={file.path} className="wf-attach-chip">
                    <span>{file.path.split("/").pop()}</span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setWfFiles((prev) => prev.filter((item) => item.path !== file.path))}
                    >
                      <X size={11} aria-hidden />
                      {t("移除附件")}
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn btn-ghost"
                  data-testid="wf-seat-attach-toggle"
                  onClick={() => {
                    const next = !seatBrowse;
                    setSeatBrowse(next);
                    if (next) void loadBrowse("");
                  }}
                >
                  <Paperclip size={12} aria-hidden />
                  {seatBrowse ? t("收起文件列表") : t("添加附件文档")}
                </button>
                {seatBrowse && (
                  <div className="wf-attach-list">
                    <div className="composer-breadcrumb">
                      <button type="button" onClick={() => void loadBrowse("")}>{t("项目根")}</button>
                      {browseDir.split("/").filter(Boolean).map((seg, i, arr) => (
                        <span key={i}>
                          {" / "}
                          <button type="button" onClick={() => void loadBrowse(arr.slice(0, i + 1).join("/"))}>{seg}</button>
                        </span>
                      ))}
                    </div>
                    {browseEntries === null && <div className="composer-empty">{t("加载中…")}</div>}
                    {browseEntries?.length === 0 && <div className="composer-empty">{t("空目录")}</div>}
                    {browseEntries?.map((entry) => (
                      <button
                        key={entry.name}
                        type="button"
                        className="composer-file-row"
                        onClick={() => {
                          const rel = browseDir ? `${browseDir}/${entry.name}` : entry.name;
                          if (entry.type === "dir") void loadBrowse(rel);
                          else void attachWorkflowFile(rel);
                        }}
                      >
                        {entry.type === "dir" ? "📁" : "📄"} {entry.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="composer-params">
              <button
                type="button"
                className="btn btn-primary"
                data-testid="wf-design-and-run"
                disabled={designRunning || !text.trim()}
                onClick={() => {
                  const draft = text.trim();
                  if (!draft) return;
                  setDesignRunning(true);
                  setText("");
                  void designAndRunWorkflow({
                    prompt: draft,
                    cwd: session.meta.cwd,
                    enableSupervisor: true,
                  }).then((r) => {
                    if (!r.ok) setText((prev) => (prev ? prev : draft));
                    closePopup();
                  }).finally(() => setDesignRunning(false));
                }}
              >
                <Sparkles size={12} aria-hidden />
                {designRunning ? t("生成并运行中…") : t("从任务生成并运行")}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
